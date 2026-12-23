import { readUpdateReasonCode, UPDATE_REASON_EVENT_TYPES } from '../../domain/applicationUpdateReason.js';

/** The update and its audit event are written together, but some events get the database clock, in whole seconds. */
const MATCH_WINDOW_SECONDS = 10;

/**
 * Reads why each application was last updated, from the audit event written together with that update.
 * An update without a matching event gets no reason; nothing is guessed. Applications untouched since submission
 * need no read, one query covers the rest of the page, and the date bounds keep it on the (application_id, created_at) index although created_at has two text formats.
 * @param {D1Database} database Cloudflare D1 binding.
 * @param {Array<{id: string, status?: string, submitted_at?: string|null, updated_at?: string|null}>} applications Application rows.
 * @returns {Promise<Map<string, string>>} Reason code by application id.
 */
export async function readApplicationUpdateReasons(database, applications) {
    const reasons = new Map();
    const candidates = [];
    for (const { id, status, submitted_at: submittedAt, updated_at: updatedAt } of applications) {
        if (!updatedAt || status === 'draft') continue;
        // Submitting writes the same instant to both columns.
        if (updatedAt === submittedAt) reasons.set(id, 'submitted');
        else candidates.push({ id, at: updatedAt });
    }
    if (candidates.length === 0) return reasons;
    const result = await database.prepare(`
        SELECT events.application_id, events.event_type,
               json_extract(events.safe_metadata_json, '$.applicationStatus') AS application_status,
               json_extract(events.safe_metadata_json, '$.targetState') AS target_state,
               ABS(julianday(events.created_at) - julianday(json_extract(candidate.value, '$.at'))) * 86400 AS distance
        FROM json_each(?) AS candidate
        CROSS JOIN audit_events AS events
        WHERE events.application_id = json_extract(candidate.value, '$.id')
          AND events.created_at >= date(json_extract(candidate.value, '$.at'), '-${MATCH_WINDOW_SECONDS} seconds')
          AND events.created_at < date(json_extract(candidate.value, '$.at'), '+${MATCH_WINDOW_SECONDS} seconds', '+1 day')
          AND events.event_type IN (${UPDATE_REASON_EVENT_TYPES.map((type) => `'${type}'`).join(', ')})
          AND distance <= ${MATCH_WINDOW_SECONDS}
        ORDER BY distance ASC, events.rowid DESC
    `).bind(JSON.stringify(candidates)).all();
    for (const event of result.results ?? []) {
        if (!reasons.has(event.application_id)) reasons.set(event.application_id, readUpdateReasonCode(event));
    }
    return reasons;
}
