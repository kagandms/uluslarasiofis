import { getReminderDueCutoffsUtc } from '../../../shared/missingDocumentReminders.js';
import { readCachedSchemaReadiness } from '../../config/schemaReadinessCache.js';
import {
    isStatusVisibleForStudentMissingDocuments,
    toStudentVisibleMissingDocuments
} from '../../domain/missingDocumentsPolicy.js';

/**
 * Checks (with per-binding positive caching) whether `missing_document_cases` exists in D1.
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @returns {Promise<boolean>}
 */
export async function hasMissingDocumentCasesTable(database) {
    if (!database || typeof database.prepare !== 'function') return false;
    return readCachedSchemaReadiness(database, 'missing-document-cases', async () => {
        const row = await database.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='missing_document_cases'"
        ).first();
        return Boolean(row);
    });
}

/**
 * Checks (with per-binding positive caching) whether `missing_document_messages` exists in D1.
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @returns {Promise<boolean>}
 */
export async function hasMissingDocumentMessagesTable(database) {
    if (!database || typeof database.prepare !== 'function') return false;
    return readCachedSchemaReadiness(database, 'missing-document-messages', async () => {
        const row = await database.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='missing_document_messages'"
        ).first();
        return Boolean(row);
    });
}

/**
 * Checks whether both missing-document tables (`missing_document_cases` and `missing_document_messages`) exist.
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @returns {Promise<boolean>}
 */
export async function hasMissingDocumentSchema(database) {
    const [hasCases, hasMessages] = await Promise.all([
        hasMissingDocumentCasesTable(database),
        hasMissingDocumentMessagesTable(database)
    ]);
    return hasCases && hasMessages;
}

/**
 * Builds the index-friendly SQL predicate matching open `missing_document_cases` rows whose reminder is due
 * as of `now` under Europe/Istanbul calendar days counted from `opened_at` (marks: 1, 3, 7, 14, 30).
 * Keeps sargable range predicates on `opened_at` and `last_message_at` before evaluating the mark CASE.
 *
 * @param {string} [alias='mdc'] Table alias for `missing_document_cases`.
 * @param {Date|number|string} [now=Date.now()] Reference instant.
 * @returns {{ sql: string, bindings: string[] }} SQL predicate and ordered bound cutoff values.
 */
export function buildReminderDueSqlPredicate(alias = 'mdc', now = Date.now()) {
    const cutoffs = getReminderDueCutoffsUtc(now);
    return {
        sql: `${alias}.opened_at < ?
              AND ${alias}.last_message_at < ?
              AND date(${alias}.last_message_at, '+3 hours') < CASE
                  WHEN ${alias}.opened_at < ? THEN date(${alias}.opened_at, '+3 hours', '+30 days')
                  WHEN ${alias}.opened_at < ? THEN date(${alias}.opened_at, '+3 hours', '+14 days')
                  WHEN ${alias}.opened_at < ? THEN date(${alias}.opened_at, '+3 hours', '+7 days')
                  WHEN ${alias}.opened_at < ? THEN date(${alias}.opened_at, '+3 hours', '+3 days')
                  ELSE date(${alias}.opened_at, '+3 hours', '+1 day')
              END`,
        bindings: [
            cutoffs[1],
            cutoffs[1],
            cutoffs[30],
            cutoffs[14],
            cutoffs[7],
            cutoffs[3]
        ]
    };
}

/**
 * Reads only the student-safe open missing-document list and optional ISO deadline for a record.
 * Never selects or returns staff IDs, staff names, internal notes, phone numbers, or message history.
 * Returns `null` when the table does not exist, the record status is draft/terminal/closed, or no open case exists.
 *
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @param {{ recordKind: 'online'|'physical', recordId: string, status: string }} target Record identity and status.
 * @returns {Promise<{ documents: Array<{ label: string, code?: string }>, deadline: string|null }|null>}
 */
export async function readPublicMissingDocuments(database, { recordKind, recordId, status }) {
    if (!recordId || (recordKind !== 'online' && recordKind !== 'physical')) {
        return null;
    }
    if (!isStatusVisibleForStudentMissingDocuments(status)) {
        return null;
    }
    if (!await hasMissingDocumentCasesTable(database)) {
        return null;
    }
    try {
        const row = await database.prepare(`
            SELECT documents_json, deadline
            FROM missing_document_cases
            WHERE record_kind = ? AND record_id = ? AND closed_at IS NULL
            LIMIT 1
        `).bind(recordKind, recordId).first();
        return toStudentVisibleMissingDocuments(row);
    } catch (error) {
        if (String(error?.message || '').includes('no such table')) return null;
        throw error;
    }
}
