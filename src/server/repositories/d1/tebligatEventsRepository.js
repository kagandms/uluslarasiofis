import { readCachedSchemaReadiness } from '../../config/schemaReadinessCache.js';

/**
 * Checks (with per-binding positive caching) whether `tebligat_events` exists in D1.
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @returns {Promise<boolean>}
 */
export async function hasTebligatEventsTable(database) {
    if (!database || typeof database.prepare !== 'function') return false;
    return readCachedSchemaReadiness(database, 'tebligat-events', async () => Boolean(await database.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='tebligat_events'"
    ).first()));
}

/**
 * Lists the print and delivery events of one record, newest first.
 * @param {D1Database} database Cloudflare D1 binding.
 * @param {'online'|'physical'} recordKind Record kind.
 * @param {string} recordId Record ID.
 * @returns {Promise<Array<{ type: string, at: string, staffName: string|null }>>}
 */
export async function listTebligatEvents(database, recordKind, recordId) {
    const { results } = await database.prepare(`
        SELECT e.event_type AS type, e.created_at AS at, s.display_name AS staffName
        FROM tebligat_events AS e
        LEFT JOIN staff_users AS s ON s.id = e.staff_id
        WHERE e.record_kind = ? AND e.record_id = ?
        ORDER BY e.created_at DESC, e.id
        LIMIT 100
    `).bind(recordKind, recordId).all();
    return results.map(({ type, at, staffName }) => ({ type, at, staffName: staffName ?? null }));
}

/**
 * Stores one event. A repeated event ID or a second delivery is ignored, so retries are safe.
 * @param {D1Database} database Cloudflare D1 binding.
 * @param {{ id: string, recordKind: string, recordId: string, type: string, staffId: string, now: string }} event
 * @returns {Promise<void>}
 */
export async function insertTebligatEvent(database, { id, recordKind, recordId, type, staffId, now }) {
    await database.prepare(`
        INSERT INTO tebligat_events (id, record_kind, record_id, event_type, staff_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT DO NOTHING
    `).bind(id, recordKind, recordId, type, staffId, now).run();
}
