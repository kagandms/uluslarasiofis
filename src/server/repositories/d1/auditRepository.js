const SAFE_AUDIT_KEYS = new Set([
    'role', 'targetRole', 'active', 'changedFields', 'applicationStatus',
    'documentStatus', 'documentCode', 'revisionNumber', 'outboxId', 'channel', 'result', 'retentionDays',
    'officePc', 'service', 'action'
]);

function sanitizeAuditMetadata(metadata = {}) {
    return Object.fromEntries(Object.entries(metadata)
        .filter(([key, value]) => SAFE_AUDIT_KEYS.has(key)
            && ['string', 'number', 'boolean'].includes(typeof value)
            && String(value).length <= 120));
}

/**
 * Creates the append-only audit repository for one D1 binding.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {{writeEvent(event: object): Promise<void>}} Audit event persistence.
 */
export function createAuditRepository(database) {
    return Object.freeze({
        async writeEvent({ id, eventType, actorType, actorStaffId = null, applicationId = null, documentRecordId = null, requestId, metadata = {} }) {
            const safeMetadata = JSON.stringify(sanitizeAuditMetadata(metadata));
            await database.prepare(`
                INSERT INTO audit_events (
                    id, event_type, actor_type, actor_staff_id, application_id,
                    document_record_id, request_id, safe_metadata_json
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, eventType, actorType, actorStaffId, applicationId, documentRecordId, requestId, safeMetadata).run();
        },
        /**
         * Reports whether the same application already has an event of this type inside a recent window.
         * Read-only; used to coalesce high-frequency draft autosave audit rows.
         */
        async hasRecentEvent({ applicationId, eventType, withinSeconds }) {
            const row = await database.prepare(`
                SELECT 1 AS found FROM audit_events
                WHERE application_id = ? AND event_type = ? AND created_at >= datetime('now', ?)
                LIMIT 1
            `).bind(applicationId, eventType, `-${Number(withinSeconds)} seconds`).first();
            return Boolean(row);
        }
    });
}
