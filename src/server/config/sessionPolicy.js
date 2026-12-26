export const STAFF_IDLE_TIMEOUT_SECONDS = 60 * 60;
/** Idle limit of a session opened with "Beni Hatırla". */
export const REMEMBERED_STAFF_IDLE_TIMEOUT_SECONDS = 24 * 60 * 60;
export const STAFF_SESSION_SECONDS = 12 * 60 * 60;
export const REMEMBERED_STAFF_SESSION_SECONDS = 30 * 24 * 60 * 60;
export const STAFF_SESSION_TOUCH_INTERVAL_SECONDS = 5 * 60;

/**
 * SQL predicate for "this staff session was used recently enough". A remembered session is recognised by its total
 * lifetime, which only "Beni Hatırla" makes longer than STAFF_SESSION_SECONDS.
 * @param {string} table Name or alias of staff_sessions in the query.
 * @param {string} now SQL expression for the current instant: a bound `?` or `'now'`.
 * @returns {string} Predicate built from constants only.
 */
export function staffSessionNotIdleSql(table, now) {
    return `(julianday(${now}) - julianday(${table}.last_seen_at)) * 86400.0 < CASE
        WHEN (julianday(${table}.expires_at) - julianday(${table}.created_at)) * 86400.0 > ${STAFF_SESSION_SECONDS + 60}
        THEN ${REMEMBERED_STAFF_IDLE_TIMEOUT_SECONDS} ELSE ${STAFF_IDLE_TIMEOUT_SECONDS} END`;
}
