/** Reads the chosen residence form and decides which of its values go into step 1. No DOM. */

import { checkResidenceFormAge, RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import { readPdfPagesWithPositions } from './bulkDocumentText.js';
import { findCountryCodeByName, getCountryName, supportedCountryLocales } from './countryData.js';
import { PREFILL_FIELD_NAMES } from './residenceFormPrefill.js';

const SOURCES = ['pdf', 'photo', 'unreadable'];
/** Also read from the form, but asked in step 2. */
const LATER_FIELD_NAMES = ['fingerprint_code', 'residence_application_date'];
const VALUE_NAMES = [...PREFILL_FIELD_NAMES, 'nationality_code', ...LATER_FIELD_NAMES];
const MAX_STORED_LENGTH = 255;
const READ_LIMIT_MS = 45_000;
/** Values a photo easily gives wrong by one letter, digit or Turkish mark. */
const COMPARED_FIELD_NAMES = ['student_number', 'first_name', 'last_name', 'passport_number', 'student_email', 'fingerprint_code'];
const DOT_CERTAIN_FIELD_NAMES = ['first_name', 'last_name'];

/**
 * Reads the chosen PDF once on the student's device. Only a PDF without usable text goes on to the office PCs, like a photo.
 * @param {File} file
 * @param {{ signal?: AbortSignal, onProgress?: (stage: string, details?: object) => void, loadPdfJs?: () => Promise<object>, document?: Document }} [options]
 *   Stages: 'opening', 'reading', 'writing', and for a scan those of `readResidenceFormPhotos`.
 * @returns {Promise<{ status: 'filled'|'unreadable'|'not-form'|'encrypted'|'corrupt', fields?: Record<string, string|null>, source?: 'photo' }>}
 *   `fields` (see `readResidenceFormFields`) come with 'filled'.
 */
export async function readResidenceForm(file, { signal, onProgress = () => {}, loadPdfJs, document } = {}) {
    const startedAt = Date.now();
    onProgress('opening');
    const [{ status, pageCount, pages }, { readResidenceFormFields }, { describeResidenceFormPage, summarizeResidenceFormPages }, { detectDocumentKind }] = await Promise.all([
        readPdfPagesWithPositions(file, { loadPdfJs, signal, onOpen: () => onProgress('reading') }),
        import('../shared/residenceFormFields.js'),
        import('../shared/residenceFormPages.js'),
        import('../shared/documentKindDetector.js')
    ]);
    if (status === 'encrypted' || status === 'corrupt') return { status };
    if (status !== 'ok') return { status: 'unreadable' };

    const { fields } = readResidenceFormFields(pages, { findCountryCode: findCountryCodeByName });
    const hasFields = Object.values(fields).some(Boolean);
    const descriptors = pages.map(describeResidenceFormPage);
    if (descriptors.some(({ isForm }) => isForm)) {
        if (!hasFields) return { status: 'unreadable' };
        onProgress('writing');
        return { status: 'filled', fields };
    }
    if (hasFields) return { status: 'unreadable' };

    const { kind } = detectDocumentKind({ text: pages.map(({ text }) => text).join('\n'), pageCount });
    if (kind === RESIDENCE_FORM_CODE) return { status: 'unreadable' };
    // No page counts only when some page certainly is another document.
    if (kind !== null || summarizeResidenceFormPages(descriptors).count === 0) return { status: 'not-form' };
    const { readResidenceFormPhotos } = await import('./residenceFormPhotoReader.js');
    const outcome = await readResidenceFormPhotos([file], {
        document, signal, onProgress, loadPdfJs, limitMs: READ_LIMIT_MS - (Date.now() - startedAt)
    });
    return outcome.status === 'filled' ? outcome : { status: 'unreadable' };
}

function formatDate(iso) {
    return /^\d{4}-\d{2}-\d{2}$/u.test(iso || '') ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : '';
}

/** The value as the student sees it; a half-typed birth date exists only as text. */
function readCurrent(name, values) {
    const value = name === 'date_of_birth' ? values.date_of_birth_input ?? formatDate(values.date_of_birth) : values[name];
    return String(value ?? '').trim();
}

function readShown(name, formValues, locale) {
    if (name === 'date_of_birth') return formatDate(formValues.date_of_birth);
    if (name === 'nationality' && formValues.nationality_code && locale) {
        return getCountryName(formValues.nationality_code, locale) || formValues.nationality || '';
    }
    return formValues[name] || '';
}

function isSameValue(name, values, formValues) {
    const current = readCurrent(name, values);
    if (current === readShown(name, formValues)) return true;
    if (name !== 'nationality' || !current || !formValues.nationality_code) return false;
    // "Kazakhstan" typed next to "Kazakistan" on the form is the same answer.
    return supportedCountryLocales()
        .some((locale) => getCountryName(formValues.nationality_code, locale).toLocaleLowerCase(locale) === current.toLocaleLowerCase(locale));
}

function writeValue(name, values, value) {
    values[name] = value;
    if (name === 'date_of_birth') values.date_of_birth_input = formatDate(value);
    // The phone field then finds the country from the number itself.
    if (name === 'student_phone') values.phone_country = '';
    // An unread code never means "not registered", so the answer is only set together with a code.
    if (name === 'fingerprint_code') values.fingerprint_status = value ? 'registered' : null;
}

function toFormValues(fields, locale) {
    const values = Object.fromEntries(VALUE_NAMES.map((name) => [name, fields?.[name] || '']));
    values.nationality = values.nationality_code ? getCountryName(values.nationality_code, locale) : '';
    return values;
}

function groupFields(values) {
    const isFilled = (name) => readCurrent(name, values) !== '';
    return {
        missing: PREFILL_FIELD_NAMES.filter((name) => !isFilled(name)),
        filled: PREFILL_FIELD_NAMES.filter(isFilled)
    };
}

/**
 * Puts what was read into the step values. Nothing the student typed is overwritten; what came from the previous form
 * and was not changed is replaced, and emptied when the new form does not have it.
 * @param {{ previous?: object|null, values?: object, source: 'pdf'|'photo'|'unreadable', fields?: object|null, dotCertainFields?: string[], locale: string }} input
 * @returns {{ prefill: { source: string, values: Record<string, string>, applied: string[], dotCertain: string[], order: { missing: string[], filled: string[] } }, values: object }}
 *   `applied` names the fields whose value was taken from the form.
 */
export function mergeResidenceForm({ previous = null, values = {}, source, fields = null, dotCertainFields = [], locale }) {
    const formValues = toFormValues(fields, locale);
    const next = { ...values };
    const applied = [];
    for (const name of [...PREFILL_FIELD_NAMES, ...LATER_FIELD_NAMES]) {
        const isFromPrevious = Boolean(previous?.applied.includes(name)) && isSameValue(name, next, previous.values);
        // The registration date is a fact of the form itself, not an answer of the student.
        const isFree = isFromPrevious || readCurrent(name, next) === '' || name === 'residence_application_date';
        if (formValues[name] && (isFree || isSameValue(name, next, formValues))) {
            if (isFree) writeValue(name, next, formValues[name]);
            applied.push(name);
        } else if (isFromPrevious) {
            writeValue(name, next, '');
        }
    }
    const dotCertain = source === 'photo' && Array.isArray(dotCertainFields)
        ? DOT_CERTAIN_FIELD_NAMES.filter((name) => dotCertainFields.includes(name) && Boolean(formValues[name]))
        : [];
    // The student confirmed other details; this confirmation is never given for them.
    next.contact_acknowledgement_accepted = false;
    return { prefill: { source, values: formValues, applied, dotCertain, order: groupFields(next) }, values: next };
}

/**
 * Puts another form over the details of a saved draft. Every value of the form wins, a value it does not have stays as
 * saved; nothing is sent from here.
 * @param {{ saved: object, previous?: object|null, values?: object, source: string, fields?: object|null, dotCertainFields?: string[], locale: string }} input
 *   `saved` is the application on the server; `previous` belongs to a form that was chosen but never saved.
 * @returns {{ prefill: object, values: object }} As `mergeResidenceForm`; `applied` are the changed fields, `unchanged` the others the form has.
 */
export function mergeReplacementForm({ saved, previous = null, values = {}, source, fields = null, dotCertainFields = [], locale }) {
    const names = [...PREFILL_FIELD_NAMES, ...LATER_FIELD_NAMES];
    const base = { ...values };
    for (const name of names) {
        if (!previous?.applied.includes(name) || !isSameValue(name, base, previous.values)) continue;
        writeValue(name, base, saved[name] ?? '');
        if (name === 'fingerprint_code') base.fingerprint_status = saved.fingerprint_status ?? null;
    }
    const empty = Object.fromEntries(names.map((name) => [name, '']));
    const { prefill } = mergeResidenceForm({ values: empty, source, fields, dotCertainFields, locale });
    const unchanged = prefill.applied.filter((name) => isSameValue(name, saved, prefill.values));
    prefill.applied.filter((name) => !isSameValue(name, base, prefill.values))
        .forEach((name) => writeValue(name, base, prefill.values[name]));
    return {
        prefill: { ...prefill, applied: prefill.applied.filter((name) => !unchanged.includes(name)), unchanged, order: groupFields(base) },
        values: { ...base, contact_acknowledgement_accepted: false }
    };
}

const normalizeIdentity = (value) => String(value ?? '').replace(/[\s-]/gu, '').toLocaleUpperCase('en');

/**
 * Whether a form belongs to somebody else than the saved application.
 * @returns {{ name: 'student_number'|'passport_number', saved: string, form: string }[]} The numbers that differ.
 */
export function listIdentityDifferences(saved, fields) {
    return ['student_number', 'passport_number']
        .map((name) => ({ name, saved: String(saved[name] ?? '').trim(), form: String(fields?.[name] ?? '').trim() }))
        .filter((entry) => entry.saved && entry.form && normalizeIdentity(entry.saved) !== normalizeIdentity(entry.form));
}

/**
 * @param {object} prefill See `mergeResidenceForm`.
 * @param {string} name
 * @param {object} values Current step values.
 * @returns {'form'|'edited'|'empty'|'typed'}
 */
export function readPrefillState(prefill, name, values) {
    if (readCurrent(name, values) === '') return 'empty';
    if (!prefill.values[name]) return 'typed';
    // What the form only repeats was already saved, so it needs no mark.
    if (isSameValue(name, values, prefill.values)) return prefill.unchanged?.includes(name) ? 'typed' : 'form';
    return prefill.applied.includes(name) ? 'edited' : 'typed';
}

/** Remembers a value that the student typed exactly as the form has it: from then on it counts as taken from the form. */
export function notePrefillMatches(prefill, values) {
    for (const name of PREFILL_FIELD_NAMES) {
        if (!prefill.applied.includes(name) && readPrefillState(prefill, name, values) === 'form') prefill.applied.push(name);
    }
}

/** Takes the value of the form for one field, after "Use this". */
export function useFormValue(prefill, name, values) {
    if (!PREFILL_FIELD_NAMES.includes(name) || !prefill.values[name]) return;
    writeValue(name, values, prefill.values[name]);
    notePrefillMatches(prefill, values);
}

/**
 * What the student should look at: a picture is read less surely than the text of a PDF, and "İ" often loses its dot
 * unless the original cell measurement confirmed all I/İ dots.
 * @returns {'dotted-i'|'value'|null}
 */
export function readComparison(prefill, name) {
    if (prefill.source !== 'photo' || !COMPARED_FIELD_NAMES.includes(name)) return null;
    const hasUncertainDots = DOT_CERTAIN_FIELD_NAMES.includes(name)
        && /[Iİ]/u.test(prefill.values[name])
        && !prefill.dotCertain?.includes(name);
    return hasUncertainDots ? 'dotted-i' : 'value';
}

/**
 * What step 1 shows, for `applyPrefillToContactForm`.
 * @param {object} prefill
 * @param {object} values Current step values.
 * @param {{ applicationTypeLabel: string, hasFile: boolean, now?: Date }} options `applicationTypeLabel` names the type read from the form.
 */
export function describePrefill(prefill, values, { applicationTypeLabel, hasFile, now }) {
    const fields = Object.fromEntries(PREFILL_FIELD_NAMES.map((name) => {
        const state = readPrefillState(prefill, name, values);
        const comparison = readComparison(prefill, name);
        if (state !== 'typed' || !prefill.values[name] || isSameValue(name, values, prefill.values)) return [name, { state, comparison }];
        return [name, { state, comparison, suggestion: name === 'application_type' ? applicationTypeLabel : readShown(name, prefill.values) }];
    }));
    const ageKeys = checkResidenceFormAge(prefill.values.residence_application_date || null, now);
    return {
        source: prefill.source,
        isRead: Object.values(prefill.values).some(Boolean),
        fields,
        order: prefill.order,
        fullName: `${prefill.values.first_name} ${prefill.values.last_name}`.trim(),
        hasFile,
        changedCount: prefill.unchanged ? PREFILL_FIELD_NAMES.filter((name) => prefill.applied.includes(name)).length : null,
        isExpired: ageKeys.includes('residenceFormExpired'),
        isNearDeadline: ageKeys.includes('residenceFormNearDeadline')
    };
}

/** @returns {object} The part of `prefill` that the local contact draft keeps. */
export function serializePrefill({ source, values, applied, dotCertain = [] }) {
    return { source, values, applied, ...(dotCertain.length ? { dotCertain } : {}) };
}

/**
 * Restores the stored part after a reload. The storage can hold anything, so nothing is taken over unchecked.
 * @param {unknown} stored
 * @param {object} values Restored step values.
 * @returns {object|null} null when no form was received before.
 */
export function restorePrefill(stored, values) {
    if (!stored || typeof stored !== 'object' || !SOURCES.includes(stored.source)) return null;
    const readText = (name) => {
        const value = stored.values?.[name];
        return typeof value === 'string' && value.length <= MAX_STORED_LENGTH ? value : '';
    };
    const restoredValues = Object.fromEntries(VALUE_NAMES.map((name) => [name, readText(name)]));
    const dotCertain = stored.source === 'photo' && Array.isArray(stored.dotCertain)
        ? DOT_CERTAIN_FIELD_NAMES.filter((name) => stored.dotCertain.includes(name) && Boolean(restoredValues[name]))
        : [];
    return {
        source: stored.source,
        values: restoredValues,
        applied: Array.isArray(stored.applied) ? VALUE_NAMES.filter((name) => stored.applied.includes(name)) : [],
        dotCertain,
        order: groupFields(values)
    };
}

const PREFILL_LOG_FIELD_NAMES = Object.freeze([...PREFILL_FIELD_NAMES, 'fingerprint_code']);

/**
 * Summarizes which allowlisted fields came from the residence form unchanged, which the form left empty,
 * and which prefilled fields were edited by the student.
 * @param {object|null|undefined} prefill Prefill state from `mergeResidenceForm`, `mergeReplacementForm`, or `restorePrefill`.
 * @param {object} [values] Current step or application field values.
 * @param {string} [locale] Active UI locale used for formatting country names when changed.
 * @returns {{ source: 'pdf'|'photo'|'unreadable'|'manual', filled_fields: string[], empty_fields: string[], changed_fields: Record<string, { from: string, to: string }> }}
 */
export function buildPrefillLogSummary(prefill, values = {}, locale) {
    if (!prefill || typeof prefill !== 'object' || !SOURCES.includes(prefill.source)) {
        return {
            source: 'manual',
            filled_fields: [],
            empty_fields: [],
            changed_fields: {}
        };
    }
    const formValues = prefill.values || {};
    const currentValues = values && typeof values === 'object' ? values : {};
    const filledFields = [];
    const emptyFields = [];
    const changedFields = {};
    for (const name of PREFILL_LOG_FIELD_NAMES) {
        const fromValue = String(readShown(name, formValues, locale) ?? '').trim();
        if (!fromValue) {
            emptyFields.push(name);
            continue;
        }
        if (isSameValue(name, currentValues, formValues)) {
            filledFields.push(name);
            continue;
        }
        changedFields[name] = {
            from: fromValue,
            to: readCurrent(name, currentValues)
        };
    }
    return {
        source: prefill.source,
        filled_fields: filledFields,
        empty_fields: emptyFields,
        changed_fields: changedFields
    };
}
