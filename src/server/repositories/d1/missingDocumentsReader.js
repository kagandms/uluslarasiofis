import { getReminderDueCutoffsUtc } from '../../../shared/missingDocumentReminders.js';
import { readCachedSchemaReadiness } from '../../config/schemaReadinessCache.js';
import { listApplicationDocumentPolicies } from '../../domain/documentPolicy.js';
import {
    isStatusVisibleForStudentMissingDocuments,
    parseStoredDocumentsJson,
    toStudentVisibleMissingDocuments
} from '../../domain/missingDocumentsPolicy.js';
import { isValidIsoCalendarDate } from '../../domain/yoksisAuditPolicy.js';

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

function parseUtcTimestampMs(value) {
    if (typeof value !== 'string' || !value.trim()) return NaN;
    const raw = value.trim();
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(raw)
        ? `${raw.replace(' ', 'T')}Z`
        : raw;
    return Date.parse(normalized);
}

/**
 * Lists current finalized student-submitted document revisions uploaded during an open online missing-document case.
 * Attributes an upload to the case when a matching `student.missing_document_uploaded` audit event exists for `caseId`
 * or when the current finalized revision's completion timestamp is strictly after `openedAt`.
 *
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @param {string} applicationId Online application ID.
 * @param {{ caseId: string, openedAt: string }} openCase Open missing-document case metadata.
 * @returns {Promise<Map<string, { uploadedAt: string, scanStatus: string, revisionNumber: number|null }>>}
 */
export async function listOnlineStudentUploadsForCase(database, applicationId, { caseId, openedAt }) {
    const uploads = new Map();
    if (!database || !applicationId || !caseId) return uploads;
    const result = await database.prepare(`
        SELECT requirements.code,
               COALESCE(intents.completed_at, revisions.uploaded_at) AS uploaded_at,
               revisions.revision_number,
               files.scan_status,
               (
                   SELECT MAX(audit.created_at)
                   FROM audit_events AS audit
                   WHERE audit.application_id = records.application_id
                     AND audit.event_type = 'student.missing_document_uploaded'
                     AND json_extract(audit.safe_metadata_json, '$.caseId') = ?
                     AND json_extract(audit.safe_metadata_json, '$.documentCode') = requirements.code
               ) AS case_audit_uploaded_at
        FROM document_records AS records
        JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
        JOIN document_revisions AS revisions
          ON revisions.document_record_id = records.id
         AND revisions.is_current = 1
        JOIN document_revision_files AS files
          ON files.revision_id = revisions.id
         AND files.page_order = 0
        JOIN upload_intents AS intents
          ON intents.revision_file_id = files.id
        WHERE records.application_id = ?
          AND revisions.submitted_by_type = 'student'
          AND files.upload_status = 'finalized'
          AND COALESCE(files.cleanup_status, 'none') = 'none'
          AND intents.status = 'completed'
    `).bind(caseId, applicationId).all();

    const openedMs = parseUtcTimestampMs(openedAt);
    for (const row of result.results ?? []) {
        const uploadedAt = row.uploaded_at || row.case_audit_uploaded_at || null;
        const uploadedMs = parseUtcTimestampMs(uploadedAt);
        const uploadedInCase = Boolean(row.case_audit_uploaded_at)
            || (Number.isFinite(openedMs) && Number.isFinite(uploadedMs) && uploadedMs > openedMs);
        if (!uploadedInCase || !uploadedAt) continue;
        uploads.set(row.code, {
            uploadedAt,
            scanStatus: row.scan_status ?? 'pending',
            revisionNumber: row.revision_number ?? null
        });
    }
    return uploads;
}

/**
 * Reads the student-safe open missing-document payload for an authenticated online application owner,
 * enriching requirement items that exist for this application with `uploadable`, `uploadStatus`, and `uploadedAt`,
 * plus `uploadableCodes` without exposing staff data or internal identifiers.
 * Degrades safely to `null` when migration 0051 tables are absent, the application is deleted, or no open case exists.
 *
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @param {{ application: object, storedRequirements?: Array<object> }} input Owner application and active requirements.
 * @returns {Promise<{ documents: Array<object>, deadline: string|null, uploadableCodes?: string[] }|null>}
 */
export async function readOwnerMissingDocuments(database, { application, storedRequirements = [] }) {
    if (!database || !application?.id) return null;
    if (!isStatusVisibleForStudentMissingDocuments(application.status)) return null;
    if (!await hasMissingDocumentCasesTable(database)) return null;

    const deleted = await database.prepare(
        'SELECT 1 AS found FROM application_deletions WHERE application_id = ? LIMIT 1'
    ).bind(application.id).first();
    if (deleted) return null;

    let row;
    try {
        row = await database.prepare(`
            SELECT id, opened_at, documents_json, deadline
            FROM missing_document_cases
            WHERE record_kind = 'online' AND record_id = ? AND closed_at IS NULL
            LIMIT 1
        `).bind(application.id).first();
    } catch (error) {
        if (String(error?.message || '').includes('no such table')) return null;
        throw error;
    }
    if (!row) return null;

    const parsedDocs = parseStoredDocumentsJson(row.documents_json);
    if (parsedDocs.length === 0) return null;

    const policyCodes = new Set(listApplicationDocumentPolicies(application).map((policy) => policy.code));
    const activeRequirementCodes = new Set(
        storedRequirements.map((requirement) => requirement?.code).filter((code) => typeof code === 'string' && code)
    );
    const uploadsByCode = await listOnlineStudentUploadsForCase(database, application.id, {
        caseId: row.id,
        openedAt: row.opened_at
    });

    const uploadableCodes = [];
    const documents = parsedDocs.map((entry) => {
        const isUploadable = entry.source === 'requirement'
            && typeof entry.code === 'string'
            && policyCodes.has(entry.code)
            && activeRequirementCodes.has(entry.code);
        if (!isUploadable) {
            return {
                label: entry.label,
                ...(entry.code ? { code: entry.code } : {})
            };
        }
        uploadableCodes.push(entry.code);
        const upload = uploadsByCode.get(entry.code) ?? null;
        let uploadStatus = 'not_uploaded';
        if (upload?.scanStatus === 'clean') uploadStatus = 'uploaded';
        else if (upload?.scanStatus === 'pending') uploadStatus = 'pending_scan';
        return {
            label: entry.label,
            code: entry.code,
            uploadable: true,
            uploadStatus,
            ...(upload && ['pending', 'clean'].includes(upload.scanStatus) ? { uploadedAt: upload.uploadedAt } : {})
        };
    });

    const deadline = typeof row.deadline === 'string' && isValidIsoCalendarDate(row.deadline.trim())
        ? row.deadline.trim()
        : null;
    return {
        documents,
        deadline,
        ...(uploadableCodes.length > 0 ? { uploadableCodes: [...new Set(uploadableCodes)] } : {})
    };
}
