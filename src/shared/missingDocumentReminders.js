/** Reminder day milestones counted in Europe/Istanbul calendar days from the case's opened_at. */
export const REMINDER_MARKS = Object.freeze([1, 3, 7, 14, 30]);

const ISTANBUL_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

let istanbulDateFormatter;

function getIstanbulDateFormatter() {
    if (istanbulDateFormatter === undefined) {
        try {
            istanbulDateFormatter = new Intl.DateTimeFormat('en-US', {
                timeZone: 'Europe/Istanbul',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit'
            });
        } catch {
            istanbulDateFormatter = null;
        }
    }
    return istanbulDateFormatter;
}

function isValidIsoDate(value) {
    if (typeof value !== 'string') return false;
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

function formatIstanbulDate(date) {
    const formatter = getIstanbulDateFormatter();
    if (formatter) {
        try {
            const parts = formatter.formatToParts(date);
            const get = (type) => parts.find((part) => part.type === type)?.value || '';
            const year = get('year');
            const month = get('month');
            const day = get('day');
            if (year && month && day) return `${year}-${month}-${day}`;
        } catch {
            // Fall through to permanent UTC+3 calculation (Turkey has no DST since 2016).
        }
    }
    const shifted = new Date(date.getTime() + ISTANBUL_OFFSET_MS);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

/**
 * Converts a Date, timestamp (ms), ISO timestamp string, or YYYY-MM-DD calendar date
 * into a Europe/Istanbul ISO calendar date (`YYYY-MM-DD`).
 * @param {Date|number|string|null|undefined} value Input instant or calendar date.
 * @returns {string|null} ISO calendar date in Europe/Istanbul, or null when invalid.
 */
export function toIstanbulCalendarDate(value) {
    if (value === null || value === undefined) return null;
    if (value instanceof Date) {
        return Number.isFinite(value.getTime()) ? formatIstanbulDate(value) : null;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
        return formatIstanbulDate(new Date(value));
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return null;
        if (isValidIsoDate(trimmed)) return trimmed;
        const parsed = new Date(trimmed);
        return Number.isFinite(parsed.getTime()) ? formatIstanbulDate(parsed) : null;
    }
    return null;
}

/**
 * Computes signed calendar day difference `toIso - fromIso` between two `YYYY-MM-DD` dates.
 * @param {string} fromIso Start ISO calendar date.
 * @param {string} toIso End ISO calendar date.
 * @returns {number|null} Whole day difference, or null if either date is invalid.
 */
export function diffIstanbulCalendarDays(fromIso, toIso) {
    if (!isValidIsoDate(fromIso) || !isValidIsoDate(toIso)) return null;
    const [fy, fm, fd] = fromIso.split('-').map(Number);
    const [ty, tm, td] = toIso.split('-').map(Number);
    return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS);
}

function shiftIsoCalendarDate(isoDate, deltaDays) {
    const [year, month, day] = isoDate.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + deltaDays)).toISOString().slice(0, 10);
}

/**
 * Returns UTC ISO-8601 cutoffs corresponding to 00:00:00 Europe/Istanbul for each reminder mark.
 * A case with UTC ISO-8601 `opened_at < cutoffs[mark]` has reached at least `mark` Istanbul calendar days
 * since `opened_at` as of `now` (`daysSinceOpened >= mark`).
 * @param {Date|number|string} [now=Date.now()] Reference instant.
 * @returns {{ 1: string, 3: string, 7: string, 14: string, 30: string }} UTC ISO-8601 cutoffs keyed by mark.
 */
export function getReminderDueCutoffsUtc(now = Date.now()) {
    const todayIso = toIstanbulCalendarDate(now);
    if (!todayIso) {
        throw new TypeError('Reference time must be a valid date or timestamp.');
    }
    const cutoffs = {};
    for (const mark of REMINDER_MARKS) {
        const boundaryDay = shiftIsoCalendarDate(todayIso, -(mark - 1));
        cutoffs[mark] = new Date(`${boundaryDay}T00:00:00+03:00`).toISOString();
    }
    return cutoffs;
}

/**
 * Returns the UTC ISO-8601 timestamp corresponding to 00:00:00 Europe/Istanbul of `now`'s calendar day.
 * Any UTC ISO-8601 timestamp strictly less than this cutoff is at least 1 Istanbul calendar day before `now`.
 * @param {Date|number|string} [now=Date.now()] Reference instant.
 * @returns {string} UTC ISO-8601 cutoff timestamp.
 */
export function getReminderDueCutoffUtc(now = Date.now()) {
    return getReminderDueCutoffsUtc(now)[REMINDER_MARKS[0]];
}

/**
 * Evaluates reminder status for a missing-document case using Europe/Istanbul calendar days
 * counted from `openedAt`.
 *
 * Let `m*` be the highest mark in `REMINDER_MARKS` with `m* <= daysSinceOpened`.
 * A reminder is due iff `m*` exists and no message was sent on/after the Istanbul calendar day
 * `openedAt + m* days` (i.e. `lastMessageAt` is on an earlier Istanbul calendar day than `openedAt + m* days`).
 * Sending a message on/after a mark handles that mark; the next mark arrives on schedule from `openedAt`.
 * After the day-30 mark is handled, no further reminders become due. Closed cases never remind.
 *
 * @param {{
 *   isOpen?: boolean,
 *   closedAt?: string|null,
 *   openedAt?: Date|number|string|null,
 *   lastMessageAt?: Date|number|string|null,
 *   now?: Date|number|string
 * }} [input] Case state and injectable current time.
 * @returns {{ dueMark: 1|3|7|14|30|null, nextMark: 1|3|7|14|30|null, daysSince: number|null }}
 */
export function computeMissingDocumentReminder({
    isOpen,
    closedAt = null,
    openedAt = null,
    lastMessageAt = null,
    now = Date.now()
} = {}) {
    const open = isOpen !== undefined ? Boolean(isOpen) && !closedAt : !closedAt;
    if (!open || !openedAt) {
        return { dueMark: null, nextMark: null, daysSince: null };
    }
    const openedDay = toIstanbulCalendarDate(openedAt);
    const todayDay = toIstanbulCalendarDate(now);
    if (!openedDay || !todayDay) {
        return { dueMark: null, nextMark: null, daysSince: null };
    }
    const rawDaysSinceOpened = diffIstanbulCalendarDays(openedDay, todayDay);
    if (rawDaysSinceOpened === null) {
        return { dueMark: null, nextMark: null, daysSince: null };
    }
    const daysSince = Math.max(0, rawDaysSinceOpened);
    let highestReachedMark = null;
    let nextMark = null;
    for (const mark of REMINDER_MARKS) {
        if (daysSince >= mark) {
            highestReachedMark = mark;
        } else if (nextMark === null) {
            nextMark = mark;
        }
    }
    if (highestReachedMark === null) {
        return { dueMark: null, nextMark, daysSince };
    }
    if (lastMessageAt === null || lastMessageAt === undefined) {
        return { dueMark: highestReachedMark, nextMark, daysSince };
    }
    const lastMessageDay = toIstanbulCalendarDate(lastMessageAt);
    if (!lastMessageDay) {
        return { dueMark: null, nextMark: null, daysSince: null };
    }
    const daysSinceOpenedAtLastMessage = diffIstanbulCalendarDays(openedDay, lastMessageDay);
    if (daysSinceOpenedAtLastMessage === null) {
        return { dueMark: null, nextMark: null, daysSince: null };
    }
    const dueMark = daysSinceOpenedAtLastMessage < highestReachedMark ? highestReachedMark : null;
    return { dueMark, nextMark, daysSince };
}
