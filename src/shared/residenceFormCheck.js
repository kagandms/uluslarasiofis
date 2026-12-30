/** e-İkamet application form facts that can be read from the PDF's own text; scans have no text and give no date. */

export const RESIDENCE_FORM_CODE = 'residence_application_form';
export const RESIDENCE_FORM_PAGE_COUNT = 4;
export const HEALTH_INSURANCE_CODE = 'health_insurance';
export const HEALTH_INSURANCE_MIN_PAGES = 4;
export const RESIDENCE_FORM_VALID_DAYS = 30;
const NEAR_DEADLINE_DAYS = 25;
const DAY_MS = 86_400_000;
// The form's text layer puts the "Kayıt Tarihi" value right after this label; other dates on the page (passport, stay) are not it.
const REGISTRATION_DATE_PATTERN = /Granting Country\s*\/\s*Authority\s+(\d{2})\.(\d{2})\.(\d{4})(?!\d)/u;

/**
 * Reads the registration date of an e-İkamet form.
 * @param {unknown} text Text of the form.
 * @returns {string|null} ISO date, or null when it cannot be read with certainty.
 */
export function readResidenceFormDate(text) {
    const match = typeof text === 'string' ? REGISTRATION_DATE_PATTERN.exec(text) : null;
    if (!match) return null;
    const [, day, month, year] = match;
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    const iso = `${year}-${month}-${day}`;
    return date.toISOString().startsWith(iso) ? iso : null;
}

/**
 * Tells whether the form is too old, or nearly.
 * @param {string|null} formDate ISO registration date; null is never reported.
 * @param {Date} [now] Current instant.
 * @returns {string[]} Message keys.
 */
export function checkResidenceFormAge(formDate, now = new Date()) {
    if (!formDate) return [];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(now);
    const elapsedDays = Math.round((Date.parse(today) - Date.parse(formDate)) / DAY_MS);
    if (elapsedDays > RESIDENCE_FORM_VALID_DAYS) return ['residenceFormExpired'];
    return elapsedDays >= NEAR_DEADLINE_DAYS ? ['residenceFormNearDeadline'] : [];
}

/**
 * Lists what the student should fix on the form before sending the application. Unreadable facts are never reported.
 * @param {{ pageCount?: number, text?: string }} facts Facts read from the PDF.
 * @param {Date} [now] Current instant.
 * @returns {string[]} Message keys.
 */
export function checkResidenceForm({ pageCount, text } = {}, now = new Date()) {
    const notices = [];
    if (Number.isInteger(pageCount) && pageCount > 0 && pageCount < RESIDENCE_FORM_PAGE_COUNT) notices.push('residenceFormPagesMissing');
    return [...notices, ...checkResidenceFormAge(readResidenceFormDate(text), now)];
}

/**
 * Lists what the student should fix on the health insurance policy. An unreadable page count is never reported.
 * @param {{ pageCount?: number }} facts Facts read from the PDF.
 * @returns {string[]} Message keys.
 */
export function checkHealthInsurancePages({ pageCount } = {}) {
    return Number.isInteger(pageCount) && pageCount > 0 && pageCount < HEALTH_INSURANCE_MIN_PAGES
        ? ['healthInsurancePagesMissing']
        : [];
}
