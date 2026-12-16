const ACADEMIC_TERM_MIN_START_YEAR = 2020;
const ACADEMIC_TERM_MAX_START_YEAR = 2099;
const SELECTABLE_TERM_RADIUS = 2;
// Europe/Istanbul has been permanently UTC+3 since September 2016 (no DST), so a fixed offset is exact
// for every instant that can map to a supported academic term.
const ISTANBUL_UTC_OFFSET_MS = 3 * 60 * 60 * 1000;

export const ACADEMIC_TERM_PATTERN = /^\d{4}-\d{4}-(?:fall|spring)$/;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const TERM_LABELS = {
    tr: { fall: 'Güz', spring: 'Bahar' },
    en: { fall: 'Fall', spring: 'Spring' },
    ru: { fall: 'Осень', spring: 'Весна' },
    tk: { fall: 'Güýz', spring: 'Ýaz' },
    ar: { fall: 'الخريف', spring: 'الربيع' }
};

function isLeapYear(year) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Parses and validates a YYYY-MM-DD calendar date without any timezone conversion.
 * @param {unknown} value Candidate date text.
 * @returns {{year: number, month: number, day: number}|null} Parts, or null when invalid.
 */
function parseCalendarDate(value) {
    if (typeof value !== 'string') return null;
    const match = CALENDAR_DATE_PATTERN.exec(value);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12) return null;
    const daysInMonth = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
    if (day < 1 || day > daysInMonth) return null;
    return { year, month, day };
}

/**
 * Converts an instant to its Europe/Istanbul calendar date.
 * @param {Date} instant A valid Date.
 * @returns {{year: number, month: number, day: number}} Istanbul calendar parts.
 */
function readIstanbulCalendarDate(instant) {
    const shifted = new Date(instant.getTime() + ISTANBUL_UTC_OFFSET_MS);
    return {
        year: shifted.getUTCFullYear(),
        month: shifted.getUTCMonth() + 1,
        day: shifted.getUTCDate()
    };
}

/**
 * Reads the Istanbul calendar date from a Date, a YYYY-MM-DD string, or an ISO timestamp with an explicit zone.
 * @param {unknown} input Candidate input.
 * @returns {{year: number, month: number, day: number}|null} Calendar parts, or null when invalid.
 */
function readCalendarDateInput(input) {
    if (input instanceof Date) {
        return Number.isNaN(input.getTime()) ? null : readIstanbulCalendarDate(input);
    }
    if (typeof input !== 'string') return null;
    const calendarDate = parseCalendarDate(input);
    if (calendarDate) return calendarDate;
    const timestamp = ISO_TIMESTAMP_PATTERN.exec(input);
    if (!timestamp || !parseCalendarDate(timestamp[1])) return null;
    const instant = Date.parse(input);
    return Number.isNaN(instant) ? null : readIstanbulCalendarDate(new Date(instant));
}

/**
 * Maps an Istanbul calendar date to its academic term: spring runs Jan 11 – Jun 30, fall runs Jul 1 – Jan 10.
 * @param {{year: number, month: number, day: number}} date Istanbul calendar parts.
 * @returns {{startYear: number, season: 'fall'|'spring'}} Term start year and season.
 */
function termForCalendarDate({ year, month, day }) {
    if (month >= 7) return { startYear: year, season: 'fall' };
    if (month === 1 && day <= 10) return { startYear: year - 1, season: 'fall' };
    return { startYear: year - 1, season: 'spring' };
}

/**
 * Checks that a value is a canonical academic term code within the supported range.
 * @param {unknown} value Candidate term code, e.g. '2026-2027-fall'.
 * @returns {boolean} True when the value is a valid academic term.
 */
export function isValidAcademicTerm(value) {
    return parseAcademicTerm(value) !== null;
}

/**
 * Parses a canonical academic term code.
 * @param {unknown} value Candidate term code.
 * @returns {{startYear: number, endYear: number, season: 'fall'|'spring', code: string}|null} Parsed term, or null when invalid.
 */
export function parseAcademicTerm(value) {
    if (typeof value !== 'string' || !ACADEMIC_TERM_PATTERN.test(value)) return null;
    const [startText, endText, season] = value.split('-');
    const startYear = Number(startText);
    const endYear = Number(endText);
    if (endYear !== startYear + 1) return null;
    if (startYear < ACADEMIC_TERM_MIN_START_YEAR || startYear > ACADEMIC_TERM_MAX_START_YEAR) return null;
    return { startYear, endYear, season, code: value };
}

/**
 * Derives the academic term that contains a calendar date, using the Istanbul calendar day.
 * Date instants are converted to Europe/Istanbul; date-only strings are used as-is; timestamps must carry an explicit zone.
 * @param {Date|string} [input=new Date()] Date, 'YYYY-MM-DD', or ISO timestamp with zone.
 * @returns {string|null} Canonical term code, or null when the input is invalid or the derived term is outside the supported range.
 */
export function deriveAcademicTermFromDate(input = new Date()) {
    const calendarDate = readCalendarDateInput(input);
    if (!calendarDate) return null;
    const { startYear, season } = termForCalendarDate(calendarDate);
    const code = `${startYear}-${startYear + 1}-${season}`;
    return isValidAcademicTerm(code) ? code : null;
}

/**
 * Formats a term as a localized label, e.g. '2026-2027 Güz'. Unknown locales fall back to Turkish.
 * @param {string} term Canonical academic term code.
 * @param {string} [locale='tr'] Locale; only the primary language subtag is used (tr, en, ru, tk, ar).
 * @returns {string} Localized label, or '' when the term is invalid.
 */
export function formatAcademicTermLabel(term, locale = 'tr') {
    const parsed = parseAcademicTerm(term);
    if (!parsed) return '';
    const language = typeof locale === 'string' ? locale.trim().toLowerCase().split('-')[0] : '';
    const labels = Object.prototype.hasOwnProperty.call(TERM_LABELS, language) ? TERM_LABELS[language] : TERM_LABELS.tr;
    return `${parsed.startYear}-${parsed.endYear} ${labels[parsed.season]}`;
}

/**
 * Chronological ordinal: each start year has a fall (even) and a spring (odd) term, in time order.
 * @param {{startYear: number, season: 'fall'|'spring'}} parsed Parsed term.
 * @returns {number} Chronological ordinal.
 */
function termOrdinal(parsed) {
    return parsed.startYear * 2 + (parsed.season === 'spring' ? 1 : 0);
}

/**
 * Builds the canonical code for a chronological ordinal (inverse of termOrdinal).
 * @param {number} ordinal Chronological ordinal.
 * @returns {string} Term code; validity is checked by the caller.
 */
function termFromOrdinal(ordinal) {
    const startYear = Math.floor(ordinal / 2);
    const season = ordinal % 2 === 1 ? 'spring' : 'fall';
    return `${startYear}-${startYear + 1}-${season}`;
}

/**
 * Comparator for Array.prototype.sort that puts newer terms first. Invalid terms sort last.
 * @param {unknown} a First term.
 * @param {unknown} b Second term.
 * @returns {number} Negative, zero, or positive per the sort contract.
 */
export function compareAcademicTermsDesc(a, b) {
    const parsedA = parseAcademicTerm(a);
    const parsedB = parseAcademicTerm(b);
    if (!parsedA || !parsedB) return (parsedA ? 0 : 1) - (parsedB ? 0 : 1);
    return termOrdinal(parsedB) - termOrdinal(parsedA);
}

/**
 * Comparator for Array.prototype.sort that puts older terms first. Invalid terms sort last.
 * @param {unknown} a First term.
 * @param {unknown} b Second term.
 * @returns {number} Negative, zero, or positive per the sort contract.
 */
export function compareAcademicTermsAsc(a, b) {
    const parsedA = parseAcademicTerm(a);
    const parsedB = parseAcademicTerm(b);
    if (!parsedA || !parsedB) return (parsedA ? 0 : 1) - (parsedB ? 0 : 1);
    return termOrdinal(parsedA) - termOrdinal(parsedB);
}

/**
 * Lists selectable terms: the two terms before and after the reference term, plus valid existing terms.
 * @param {Date|string} [referenceDate=new Date()] Reference date, as accepted by deriveAcademicTermFromDate.
 * @param {string[]} [existingTerms=[]] Terms already in use; invalid entries are ignored.
 * @param {{pastCount?: number, futureCount?: number}} [options] Window size; each side defaults to 2.
 * @returns {string[]} Unique valid term codes, newest first. If the reference date is invalid, only valid existing terms are returned.
 */
export function listSelectableAcademicTerms(referenceDate = new Date(), existingTerms = [], options = {}) {
    const { pastCount = SELECTABLE_TERM_RADIUS, futureCount = SELECTABLE_TERM_RADIUS } = options && typeof options === 'object' ? options : {};
    const normalize = (value) => (Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : SELECTABLE_TERM_RADIUS);
    const past = normalize(pastCount);
    const future = normalize(futureCount);
    const terms = new Set();
    const current = parseAcademicTerm(deriveAcademicTermFromDate(referenceDate));
    if (current) {
        const currentOrdinal = termOrdinal(current);
        for (let offset = -past; offset <= future; offset += 1) {
            const code = termFromOrdinal(currentOrdinal + offset);
            if (isValidAcademicTerm(code)) terms.add(code);
        }
    }
    if (Array.isArray(existingTerms)) {
        for (const term of existingTerms) {
            if (isValidAcademicTerm(term)) terms.add(term);
        }
    }
    return [...terms].sort(compareAcademicTermsDesc);
}
