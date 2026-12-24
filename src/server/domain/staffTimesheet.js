/**
 * Validation and date rules for staff timesheets. No database access here.
 */

import { ApiError } from './errors.js';
import { normalizeTurkishText } from './staffAssistantIntent.js';

const MAX_MONTH_DAYS = 31;
const MAX_KEY_LENGTH = 40;
const MAX_NAME_LENGTH = 40;
const MAX_DETAIL_LENGTH = 120;
const DEFAULT_UNIT = 'Uluslararası Ofis';
const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
// Control characters, line/paragraph separators, and text direction overrides.
const UNSAFE_TEXT_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u;

function validationError(message) {
    return new ApiError(400, 'VALIDATION_ERROR', message);
}

/**
 * Returns the current calendar day in Istanbul.
 * @returns {string} `YYYY-MM-DD`.
 */
export function todayInIstanbul() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit'
    }).format(new Date());
}

/**
 * Checks that a value is a real calendar day.
 * @param {unknown} value Candidate `YYYY-MM-DD`.
 * @returns {boolean} True for a real date.
 */
export function isCalendarDate(value) {
    return typeof value === 'string' && DATE_PATTERN.test(value)
        && new Date(`${value}T12:00:00+03:00`).toISOString().slice(0, 10) === value;
}

/**
 * Tells whether a calendar day is a Saturday or Sunday, independent of the server time zone.
 * @param {string} date Valid `YYYY-MM-DD`.
 * @returns {boolean} True for a weekend day.
 */
export function isWeekend(date) {
    return [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

/**
 * Refuses hours on a Saturday or Sunday.
 * @param {string} date Valid `YYYY-MM-DD`.
 * @returns {void} Nothing for a weekday.
 * @throws {ApiError} When the day is a weekend day.
 */
export function requireWeekday(date) {
    if (isWeekend(date)) throw new ApiError(400, 'WEEKEND_NOT_ALLOWED', 'Hafta sonuna çalışma saati girilemez.');
}

/**
 * Checks a daily duration: whole half hours between 0 and 24 hours.
 * @param {unknown} value Candidate minutes.
 * @returns {boolean} True for a valid duration.
 */
export function isWorkMinutes(value) {
    return Number.isInteger(value) && value >= 0 && value <= 1440 && value % 30 === 0;
}

function nextMonth(month) {
    const [year, monthNumber] = month.split('-').map(Number);
    return monthNumber === 12
        ? `${String(year + 1).padStart(4, '0')}-01`
        : `${month.slice(0, 5)}${String(monthNumber + 1).padStart(2, '0')}`;
}

function sourceForDay(date, today) {
    if (date === today) return 'recorded';
    return date < today ? 'corrected' : 'planned';
}

/**
 * Validates a month edit and assigns each day its record source.
 * @param {Record<string, unknown>} body Request body.
 * @param {string} today Current Istanbul day.
 * @returns {{month: string, days: Array<{date: string, minutes: number|null, source: string}>, hasPastDay: boolean}} Normalized edit.
 * @throws {ApiError} When the month or any day is invalid.
 */
export function readMonthEdit(body, today) {
    const { month, days } = body;
    if (typeof month !== 'string' || !MONTH_PATTERN.test(month)) throw validationError('Ay seçimini kontrol edin.');
    if (month > nextMonth(today.slice(0, 7))) {
        throw validationError('En fazla bir sonraki ayın saatleri önceden girilebilir.');
    }
    if (!Array.isArray(days) || days.length > MAX_MONTH_DAYS) throw validationError('Gün listesini kontrol edin.');

    const seenDates = new Set();
    const normalizedDays = days.map((day) => {
        const date = day?.date;
        if (!isCalendarDate(date) || !date.startsWith(`${month}-`) || seenDates.has(date)) {
            throw validationError('Gün listesini kontrol edin.');
        }
        seenDates.add(date);
        if (day.minutes !== null && !isWorkMinutes(day.minutes)) {
            throw validationError('Çalışma süreleri 0 ile 24 saat arasında ve yarım saatlik adımlarla olmalı.');
        }
        // Removing an old weekend record stays possible.
        if (day.minutes !== null) requireWeekday(date);
        return { date, minutes: day.minutes, source: sourceForDay(date, today) };
    });
    return { month, days: normalizedDays, hasPastDay: normalizedDays.some(({ date }) => date < today) };
}

function readText(value, field, { minLength = 0, maxLength = MAX_DETAIL_LENGTH } = {}) {
    const text = typeof value === 'string' ? value.trim().normalize('NFC') : null;
    if (text === null || text.length < minLength || text.length > maxLength || UNSAFE_TEXT_PATTERN.test(text)) {
        throw validationError(`${field} alanını kontrol edip tekrar deneyin.`);
    }
    return text;
}

/**
 * Validates the personal details printed on the form. All four fields must be sent.
 * @param {Record<string, unknown>} body Request body.
 * @returns {{fullName: string, unit: string, department: string, classYear: string}} Trimmed details.
 */
export function readPersonDetails(body) {
    return {
        fullName: readText(body.fullName, 'Ad soyad'),
        unit: readText(body.unit, 'Birim'),
        department: readText(body.department, 'Bölüm'),
        classYear: readText(body.classYear, 'Sınıf')
    };
}

/**
 * Validates a new person and derives the stable key from the short name. Omitted details get their defaults.
 * @param {Record<string, unknown>} body Request body.
 * @returns {{key: string, name: string, fullName: string, unit: string, department: string, classYear: string}} New person.
 */
export function readNewPerson(body) {
    const name = readText(body.name, 'Ad', { minLength: 1, maxLength: MAX_NAME_LENGTH });
    const key = normalizeTurkishText(name).replace(/[^a-z0-9]+/g, '_').replace(/^_+/, '')
        .slice(0, MAX_KEY_LENGTH).replace(/_+$/, '');
    if (!key) throw validationError('Ad alanında en az bir Latin harfi veya rakam olmalı.');
    const details = readPersonDetails({
        fullName: body.fullName ?? '',
        unit: body.unit ?? DEFAULT_UNIT,
        department: body.department ?? '',
        classYear: body.classYear ?? ''
    });
    return { key, name, ...details };
}

/**
 * Validates the two signatory names; empty names are allowed.
 * @param {Record<string, unknown>} body Request body.
 * @returns {{headName: string, secretaryName: string}} Trimmed names.
 */
export function readSignatoryNames(body) {
    return {
        headName: readText(body.headName, 'Daire Başkanı'),
        secretaryName: readText(body.secretaryName, 'Genel Sekreter')
    };
}
