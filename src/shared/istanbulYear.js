/**
 * Calendar year in Europe/Istanbul, so the year turns at Turkish midnight on 1 January rather than UTC midnight.
 * @param {Date} [now] Current time (tests inject a fixed date).
 * @returns {number} Four-digit year.
 */
export function currentIstanbulYear(now = new Date()) {
    const year = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Istanbul', year: 'numeric' }).format(now));
    return Number.isInteger(year) ? year : now.getUTCFullYear();
}

/** First e-İkamet registration year the office handles in this portal. */
export const FIRST_REGISTRATION_YEAR = 2026;

/**
 * e-İkamet registration years accepted today: from FIRST_REGISTRATION_YEAR up to the current Istanbul year.
 * In 2026 only 2026 is accepted; from 1 January 2027 both 2026 (late-December applications) and 2027 are.
 * @param {Date} [now] Current time.
 * @returns {number[]} Accepted years, oldest first.
 */
export function acceptedRegistrationYears(now = new Date()) {
    const last = Math.max(FIRST_REGISTRATION_YEAR, currentIstanbulYear(now));
    return Array.from({ length: last - FIRST_REGISTRATION_YEAR + 1 }, (_, index) => FIRST_REGISTRATION_YEAR + index);
}
