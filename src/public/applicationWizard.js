import { ACCOMMODATION_TYPES, DOCUMENT_ANSWER_FIELDS, DOCUMENT_ANSWER_OPTIONS, listRequiredDocumentAnswers, listMissingDocumentAnswers } from '../shared/document-conditions.js';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES, SUPPORTED_LOCALES } from './i18n/messages.js';
import { createDraftAutosave } from './draftAutosave.js';
import { showReferenceNumberNotice, createSubmissionSuccessCard, showSubmissionSuccessNotice } from './referenceNumberNotice.js';
import { acknowledgePrivacyNotice, hasAcknowledgedPrivacyNotice } from './privacyNoticeModal.js';
import { createPhoneField } from './phoneField.js';
import { createNationalityField } from './nationalityField.js';
import { PILOT_UX_MESSAGES } from './i18n/pilotUxMessages.js';
import { isValidPhoneNumber } from '../shared/phoneNumber.js';
import { calculateGssRegistrationDeadline, calculateUnder18, readIstanbulDate, requiresResidenceApplicationDate } from '../shared/age.js';
import { CURRENT_ACADEMIC_YEAR_START_DATE } from '../shared/academic-calendar.js';
import { createMultiPageDocumentPdf } from './multiFileDocument.js';
import { attachUploadNotice } from './residenceFormNotice.js';
import { createDocumentCard, createDocumentPreviewLink, getDocumentStatusKey, openRequirementDocumentComposer, updateDocumentUploadProgress } from './documentUploadCard.js';
import { createApplicationPdfDownloadControl } from '../ui/applicationPdfDownloadControl.js';
import { createApplicationRatingSection } from './applicationRating.js';
import { mountBulkDocumentDrop } from './bulkDocumentDrop.js';
import { createHealthInsurancePages } from './healthInsurancePages.js';
import { softenDetails } from './softMotion.js';
import { HOME_TRANSITION_MESSAGES, scheduleStepWaitOverlay, showStepWaitOverlay } from './stepWaitOverlay.js';
import {
    createBulkDocumentPreviewOpener,
    createBulkDocumentTextReader,
    createBulkDocumentThumbnailReader
} from './bulkDocumentText.js';
import { checkHealthInsurancePages, HEALTH_INSURANCE_CODE, RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import {
    addReplaceFormAction,
    applyPrefillToContactForm,
    createFingerprintCodeHelp,
    createFormPreviewDialog,
    createResidenceFormIntakeSession,
    focusFirstPrefillField,
    mountResidenceFormIntake,
    PREFILL_FIELD_NAMES,
    showMissingFields,
    updateFingerprintCodeBadge,
    updateMissingFields,
    updatePrefillBadge
} from './residenceFormPrefill.js';
import {
    buildPrefillLogSummary,
    describePrefill,
    listIdentityDifferences,
    mergeReplacementForm,
    mergeResidenceForm,
    notePrefillMatches,
    readComparison,
    readPrefillState,
    readResidenceForm,
    restorePrefill,
    serializePrefill,
    useFormValue
} from './residenceFormReader.js';
import { createResidenceFormUpload } from './residenceFormUpload.js';

export { createDocumentPreviewLink };

const STEP_KEYS = Object.freeze(['stepContact', 'stepResidence', 'stepDocuments', 'stepReview']);
const RESIDENCE_FIELDS = Object.freeze(['first_name', 'last_name', 'passport_number', 'nationality', 'date_of_birth']);
const CONTACT_DRAFT_KEY = 'portal_draft_contact_fields';
const WIZARD_STEP_STORAGE_PREFIX = 'itu-wizard-step:';
const PRIVACY_NOTICE_LOCALES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);

/**
 * Maps a persisted step index from the legacy 5-step wizard onto the 4-step layout.
 * @param {number|string|null|undefined} step Persisted step index.
 * @returns {number|null} Validated 4-step index or null when absent/invalid.
 */
export function mapLegacyStepIndex(step) {
    if (step === null || step === undefined || step === '') return null;
    const parsed = Number(step);
    if (!Number.isInteger(parsed) || parsed < 0) return null;
    if (parsed >= 4) return STEP_KEYS.length - 1;
    return parsed;
}

function getDraftStorage(view) {
    try {
        if (view?.localStorage) return view.localStorage;
        if (typeof localStorage !== 'undefined') return localStorage;
    } catch {
        return null;
    }
    return null;
}

const CONTACT_DRAFT_TEXT_FIELDS = Object.freeze([
    'student_number', 'first_name', 'last_name', 'passport_number', 'nationality', 'date_of_birth', 'date_of_birth_input',
    'student_email', 'student_phone', 'phone_country', 'application_type',
    'fingerprint_status', 'fingerprint_code', 'residence_application_date'
]);

/** `prefill` marks that the residence form was received; the file itself is never stored. */
function saveContactDraftFields(view, fields, prefill = null) {
    const storage = getDraftStorage(view);
    if (!storage || !fields) return;
    try {
        const payload = {
            ...Object.fromEntries(CONTACT_DRAFT_TEXT_FIELDS.map((name) => [name, fields[name] || ''])),
            contact_acknowledgement_accepted: Boolean(fields.contact_acknowledgement_accepted),
            ...(prefill ? { residence_form: serializePrefill(prefill) } : {})
        };
        storage.setItem(CONTACT_DRAFT_KEY, JSON.stringify(payload));
    } catch {
        // Storage might be unavailable or restricted
    }
}

function loadContactDraftFields(view) {
    const storage = getDraftStorage(view);
    if (!storage) return null;
    try {
        const raw = storage.getItem(CONTACT_DRAFT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
        const values = Object.fromEntries(CONTACT_DRAFT_TEXT_FIELDS
            .filter((name) => typeof parsed[name] === 'string' && parsed[name] !== '')
            .map((name) => [name, parsed[name]]));
        values.contact_acknowledgement_accepted = parsed.contact_acknowledgement_accepted === true;
        return { values, prefill: restorePrefill(parsed.residence_form, values) };
    } catch {
        return null;
    }
}

function restoreContactDraft(view, state) {
    const draft = loadContactDraftFields(view);
    if (!draft) return;
    state.formValues = draft.values;
    state.formValues.is_under_18 = deriveUnder18(draft.values.date_of_birth, draft.values.residence_application_date);
    if (draft.prefill) state.residenceForm = { prefill: draft.prefill, files: null };
}

function isPageReload(view) {
    return view?.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
}

/** With the draft on the server a reload must open that draft, not one more blank application. */
function removeNewApplicationParameter(view) {
    try {
        const url = new URL(view.location.href);
        if (!url.searchParams.has('new')) return;
        url.searchParams.delete('new');
        view.history.replaceState(view.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    } catch {
        // The address stays as it is where the browser does not allow changing it.
    }
}

function clearContactDraftFields(view) {
    const storage = getDraftStorage(view);
    if (!storage) return;
    try {
        storage.removeItem(CONTACT_DRAFT_KEY);
    } catch {
        // Ignore
    }
}

function getWizardStepStorage(view) {
    try {
        return view?.sessionStorage || null;
    } catch {
        return null;
    }
}

function getWizardStepStorageKey(application) {
    const id = application?.id ?? application?.reference_number ?? null;
    if (id === null || id === undefined) return null;
    const normalized = String(id).trim();
    return normalized ? `${WIZARD_STEP_STORAGE_PREFIX}${normalized}` : null;
}

function readStoredWizardStep(view, application) {
    const storage = getWizardStepStorage(view);
    const key = getWizardStepStorageKey(application);
    if (!storage || !key) return null;
    try {
        const raw = storage.getItem(key);
        if (raw === null || raw === undefined || raw === '') return null;
        const parsed = Number(raw);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed >= STEP_KEYS.length) return null;
        return parsed;
    } catch {
        return null;
    }
}

function rememberWizardStep(view, application, step) {
    const storage = getWizardStepStorage(view);
    const key = getWizardStepStorageKey(application);
    if (!storage || !key) return;
    if (!Number.isInteger(step) || step < 0 || step >= STEP_KEYS.length) return;
    try {
        const previous = readStoredWizardStep(view, application);
        const furthest = previous === null ? step : Math.max(previous, step);
        storage.setItem(key, String(furthest));
    } catch {
        // Storage might be unavailable or restricted
    }
}

function clearStoredWizardStep(view, application) {
    const storage = getWizardStepStorage(view);
    const key = getWizardStepStorageKey(application);
    if (!storage || !key) return;
    try {
        storage.removeItem(key);
    } catch {
        // Ignore
    }
}

const UPLOAD_ERROR_KEYS = Object.freeze({
    FILE_TOO_LARGE: 'fileTooLarge', INVALID_FILE: 'invalidFileType', STORAGE_UNAVAILABLE: 'uploadIntentFailed',
    TOO_MANY_FILES: 'tooManyFiles', MULTI_FILE_PROCESSING_FAILED: 'multiFileProcessingFailed',
    UPLOAD_CAPABILITY_EXPIRED: 'uploadCapabilityExpired', UPLOAD_NETWORK_ERROR: 'uploadNetworkFailed',
    UPLOAD_TIMEOUT: 'uploadNetworkFailed', R2_UPLOAD_FAILED: 'r2UploadFailed', UPLOAD_OBJECT_MISMATCH: 'finalizeFailed',
    UPLOAD_OBJECT_MISSING: 'uploadObjectMissing', UPLOAD_INTENT_EXPIRED: 'uploadIntentExpired',
    UPLOAD_INTENT_UNAVAILABLE: 'uploadIntentExpired',
    APPLICATION_SESSION_REQUIRED: 'sessionExpired', APPLICATION_NOT_EDITABLE: 'applicationNoLongerEditable',
    DOCUMENT_NOT_EDITABLE: 'applicationNoLongerEditable', DECLARATION_VERSION_CONFLICT: 'declarationVersionChanged',
    APPLICATION_TYPE_CHANGE_BLOCKED: 'applicationTypeChangeBlocked',
    APPLICATION_UPDATE_CONFLICT: 'applicationUpdateConflict',
    APPLICATION_ALREADY_ACTIVE: 'applicationAlreadyActive',
    PASSPORT_IDENTITY_ALREADY_ACTIVE: 'passportIdentityAlreadyActive',
    RATE_LIMITED: 'applicationRateLimited',
    APPLICATION_PRIVACY_NOTICE_VERSION_CONFLICT: 'applicationPrivacyNoticeVersionChanged',
    APPLICATION_PRIVACY_NOTICE_UNAVAILABLE: 'applicationPrivacyNoticeUnavailable',
    CONTACT_ACKNOWLEDGEMENT_REQUIRED: 'contactAcknowledgementRequired',
    CONTACT_ACKNOWLEDGEMENT_VERSION_CONFLICT: 'contactAcknowledgementVersionChanged',
    CONTACT_INFORMATION_INCOMPLETE: 'contactInformationIncomplete',
    SUBMISSION_NOT_READY: 'submissionNotReady',
    APPLICATION_NOT_SUBMITTABLE: 'applicationSubmitFailed'
});

function readMessages(document) {
    const locale = document.documentElement.lang;
    const closeoutMessages = SESSION3_MESSAGES[locale] || SESSION3_MESSAGES.tr;
    const publicMessages = PUBLIC_MESSAGES[locale] || PUBLIC_MESSAGES.tr;
    return { ...closeoutMessages, ...publicMessages, ...PILOT_UX_MESSAGES[locale] };
}

function isUsableApplicationPrivacyNotice(notice) {
    if (notice?.available !== true || typeof notice.version !== 'string'
        || !/^[A-Za-z0-9._-]{1,80}$/.test(notice.version)) return false;
    const contentByLocale = notice.content_by_locale;
    return Boolean(contentByLocale && PRIVACY_NOTICE_LOCALES.every((locale) => {
        const content = contentByLocale[locale];
        return typeof content === 'string' && content.trim().length > 0 && content.length <= 20000;
    }));
}

async function prepareNewApplicationIntake(root, state, api) {
    state.isNewApplicationIntake = true;
    state.privacyNotice = null;
    state.privacyNoticeAvailable = false;
    try {
        const notice = await api.readApplicationPrivacyNotice();
        if (isUsableApplicationPrivacyNotice(notice)) {
            state.privacyNotice = notice;
            state.privacyNoticeAvailable = true;
        }
    } catch {
        state.privacyNoticeAvailable = false;
    }
    renderWizard(root, state);
}

function createTranslatedElement(document, tag, key, text) {
    const element = document.createElement(tag);
    element.dataset.i18n = key;
    element.textContent = text;
    return element;
}

function createButton(document, messages, key, action, className = 'application-button application-button-secondary') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.action = action;
    button.dataset.i18n = key;
    button.textContent = messages[key];
    return button;
}

function createTextField(document, { key, name, value, type = 'text', required = false, maxLength = 255 }) {
    const messages = readMessages(document);
    const label = document.createElement('label');
    const input = document.createElement('input');
    label.className = 'application-form-field';
    const span = createTranslatedElement(document, 'span', key, messages[key]);
    label.append(span);
    if (required) {
        const mark = document.createElement('span');
        mark.className = 'field-required-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = ' *';
        label.append(mark);
        input.setAttribute('aria-required', 'true');
    }
    input.type = type;
    input.name = name;
    input.id = `field-${name}`;
    label.htmlFor = input.id;
    input.value = value ?? '';
    input.required = required;
    if (type !== 'date') input.maxLength = maxLength;
    label.append(input);
    return label;
}

function parseDateOfBirthInput(value) {
    if (typeof value !== 'string') return null;
    const normalized = value.trim();
    const dayFirst = /^(\d{2})[./](\d{2})[./](\d{4})$/.exec(normalized)
        || /^(\d{2})(\d{2})(\d{4})$/.exec(normalized);
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
    if (!dayFirst && !iso) return null;
    const year = Number(iso ? iso[1] : dayFirst[3]);
    const month = Number(iso ? iso[2] : dayFirst[2]);
    const day = Number(iso ? iso[3] : dayFirst[1]);
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatDateOfBirthInput(value) {
    const iso = parseDateOfBirthInput(value);
    if (!iso) return value || '';
    return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

function formatPartialDateInput(value) {
    const normalized = String(value || '').trim();
    const isoDate = /^\d{4}-\d{2}-\d{2}$/u.test(normalized) ? parseDateOfBirthInput(normalized) : null;
    if (isoDate) return formatDateOfBirthInput(isoDate);
    const digits = normalized.replace(/\D/gu, '').slice(0, 8);
    if (digits.length <= 2) return digits;
    if (digits.length <= 4) return `${digits.slice(0, 2)}.${digits.slice(2)}`;
    return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4)}`;
}

function applyDateInputMask(input) {
    const oldValue = input.value;
    const oldCaret = input.selectionStart ?? oldValue.length;
    const digitsBeforeCaret = oldValue.slice(0, oldCaret).replace(/\D/gu, '').length;
    const newValue = formatPartialDateInput(oldValue);
    if (newValue === oldValue) return;
    input.value = newValue;
    const caret = digitsBeforeCaret <= 2 ? digitsBeforeCaret
        : digitsBeforeCaret <= 4 ? digitsBeforeCaret + 1 : Math.min(newValue.length, digitsBeforeCaret + 2);
    input.setSelectionRange(Math.min(caret, newValue.length), Math.min(caret, newValue.length));
}

function createDateOfBirthField(document, value, rawValue, messages) {
    const label = createTextField(document, { key: 'dateOfBirth', name: 'date_of_birth', value: '', required: true, maxLength: 10 });
    const input = document.createElement('input');
    const help = createTranslatedElement(document, 'small', 'dateOfBirthFormatHelp', messages.dateOfBirthFormatHelp);
    input.type = 'text';
    input.name = 'date_of_birth';
    input.id = 'field-date_of_birth';
    input.required = true;
    input.setAttribute('aria-required', 'true');
    input.maxLength = 10;
    input.inputMode = 'numeric';
    input.autocomplete = 'bday';
    input.placeholder = messages.dateOfBirthFormat;
    input.value = typeof rawValue === 'string' ? rawValue : formatDateOfBirthInput(value);
    help.id = 'date-of-birth-format-help';
    const existingInput = label.querySelector('input');
    existingInput.replaceWith(input);
    updateDateOfBirthValidity(input, messages);
    return label;
}

function updateDateOfBirthValidity(input, messages) {
    if (!input) return null;
    const birthDate = parseDateOfBirthInput(input.value);
    const isFutureOrInvalid = input.value.trim() !== ''
        && (!birthDate || calculateUnder18(birthDate, readIstanbulDate()) === null);
    input.setCustomValidity(isFutureOrInvalid ? messages.dateOfBirthInvalid : '');
    return birthDate;
}

function readUnder18Value(fields) {
    const derivedUnder18 = deriveUnder18(fields.date_of_birth, fields.residence_application_date);
    if (derivedUnder18 !== null) return derivedUnder18;
    if (fields.is_under_18 === true || fields.is_under_18 === 1) return true;
    if (fields.is_under_18 === false || fields.is_under_18 === 0) return false;
    return null;
}

/** Read-only "18 yaşından küçük müsünüz?" answer derived from the birth date, shown under it on step 1. */
function createUnder18Field(document, fields) {
    const under18Value = readUnder18Value(fields);
    const field = createSelectField(document, {
        key: 'under18Question', name: 'is_under_18', value: under18Value === null ? '' : String(under18Value), required: false,
        options: [
            { value: '', key: 'under18AutoPlaceholder', disabled: true },
            { value: 'true', key: 'yes' },
            { value: 'false', key: 'no' }
        ]
    });
    field.querySelector('select').disabled = true;
    return field;
}

function syncUnder18Field(root, fields) {
    const select = root.querySelector('select[name="is_under_18"]');
    if (!select) return;
    const under18Value = readUnder18Value(fields);
    select.value = under18Value === null ? '' : String(under18Value);
}

function deriveUnder18(dateOfBirth, residenceApplicationDate) {
    const normalizedBirthDate = parseDateOfBirthInput(dateOfBirth);
    if (!normalizedBirthDate) return null;
    const normalizedResidenceDate = parseDateOfBirthInput(residenceApplicationDate);
    if (requiresResidenceApplicationDate(normalizedBirthDate)) {
        if (!normalizedResidenceDate || normalizedResidenceDate > readIstanbulDate()) return null;
        return calculateUnder18(normalizedBirthDate, normalizedResidenceDate);
    }
    return calculateUnder18(normalizedBirthDate, normalizedResidenceDate || readIstanbulDate());
}

function createChoiceCardGroup(document, { key, name, value, options, required = true, disabled = false, extraClass = '', idPrefix = `field-${name}` }) {
    const messages = readMessages(document);
    const fieldset = document.createElement('fieldset');
    fieldset.className = ['application-fieldset', 'application-choice-cards', extraClass].filter(Boolean).join(' ');
    fieldset.dataset.questionName = name;
    const legend = document.createElement('legend');
    legend.append(createTranslatedElement(document, 'span', key, messages[key]));
    if (required) {
        const mark = document.createElement('span');
        mark.className = 'field-required-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = ' *';
        legend.append(mark);
    }
    fieldset.append(legend);
    const grid = document.createElement('div');
    grid.className = 'choice-card-grid';
    options.forEach(({ value: optionValue, key: optionKey }) => {
        const label = document.createElement('label');
        const input = document.createElement('input');
        const text = createTranslatedElement(document, 'span', optionKey, messages[optionKey]);
        label.className = 'choice-card';
        text.className = 'choice-card-label';
        input.type = 'radio';
        input.name = name;
        input.id = `${idPrefix}-${optionValue}`;
        label.htmlFor = input.id;
        input.value = optionValue;
        input.required = required;
        if (required) input.setAttribute('aria-required', 'true');
        input.disabled = disabled;
        input.checked = value === optionValue;
        label.append(input, text);
        grid.append(label);
    });
    fieldset.append(grid);
    return fieldset;
}

function createPolicyDateField(document, { name, key, helpKey, value, messages, required = true }) {
    const label = document.createElement('label');
    const title = createTranslatedElement(document, 'span', key, messages[key]);
    const input = document.createElement('input');
    const help = createTranslatedElement(document, 'small', helpKey, messages[helpKey]);
    input.type = 'text';
    input.name = name;
    input.id = `field-${name}`;
    input.required = required;
    input.maxLength = 10;
    input.inputMode = 'numeric';
    input.autocomplete = 'off';
    input.placeholder = messages.dateOfBirthFormat;
    input.value = formatDateOfBirthInput(value);
    updatePolicyDateValidity(input, messages);
    help.id = `${name}-help`;
    input.setAttribute('aria-describedby', help.id);
    label.htmlFor = input.id;
    label.className = 'application-policy-date-field';
    label.append(title, input, help);
    return label;
}

function isTransitionCardInfoAnswered(fields) {
    return isReviewFieldValid('transition_foreign_id', fields)
        && isReviewFieldValid('transition_card_serial', fields)
        && isReviewFieldValid('transition_card_number', fields);
}

function createTransitionFields(document, fields, messages) {
    const section = document.createElement('section');
    section.className = 'application-transition-fields';
    const heading = createTranslatedElement(document, 'h3', 'transitionApplication', messages.transitionApplication);
    const description = createTranslatedElement(document, 'p', 'transitionApplicationHelp', messages.transitionApplicationHelp);
    section.append(heading, description);
    const foreignId = createTextField(document, {
        key: 'transitionForeignId', name: 'transition_foreign_id', value: fields.transition_foreign_id,
        required: true, maxLength: 11
    });
    const foreignIdInput = foreignId.querySelector('input');
    foreignIdInput.inputMode = 'numeric';
    foreignIdInput.pattern = '\\d{11}';
    foreignIdInput.autocomplete = 'off';
    section.append(foreignId);
    section.append(createTextField(document, {
        key: 'transitionCardSerial', name: 'transition_card_serial', value: fields.transition_card_serial,
        required: true, maxLength: 20
    }));
    section.append(createTextField(document, {
        key: 'transitionCardNumber', name: 'transition_card_number', value: fields.transition_card_number,
        required: true, maxLength: 20
    }));
    if (isTransitionCardInfoAnswered(fields)) {
        section.append(createChoiceCardGroup(document, {
            key: 'transitionChangeProvince', name: 'transition_change_province',
            value: fields.transition_change_province, required: true,
            options: [
                { value: 'yes', key: 'yes' },
                { value: 'no', key: 'no' }
            ]
        }));
        if (['yes', 'no'].includes(fields.transition_change_province)) {
            section.append(createChoiceCardGroup(document, {
                key: 'transitionContactPreference', name: 'transition_contact_preference',
                value: fields.transition_contact_preference, required: true,
                options: [
                    { value: 'email', key: 'email' },
                    { value: 'phone', key: 'phone' }
                ]
            }));
        }
    }
    return section;
}

function updatePolicyDateValidity(input, messages) {
    const parsedDate = parseDateOfBirthInput(input.value);
    const isInvalid = input.value.trim() !== '' && (!parsedDate || parsedDate > readIstanbulDate());
    input.setCustomValidity(isInvalid ? messages.applicationDateInvalid : '');
    return parsedDate;
}

function createSelectField(document, { key, name, value, options, required = false }) {
    const messages = readMessages(document);
    const label = document.createElement('label');
    const select = document.createElement('select');
    label.className = 'application-form-field';
    const span = createTranslatedElement(document, 'span', key, messages[key]);
    label.append(span);
    if (required) {
        const mark = document.createElement('span');
        mark.className = 'field-required-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = ' *';
        label.append(mark);
        select.setAttribute('aria-required', 'true');
    }
    select.name = name;
    select.id = `field-${name}`;
    label.htmlFor = select.id;
    select.required = required;
    options.forEach(({ value: optionValue, key: optionKey, disabled = false }) => {
        const option = document.createElement('option');
        option.value = optionValue;
        option.textContent = messages[optionKey];
        option.dataset.i18n = optionKey;
        option.disabled = disabled;
        select.append(option);
    });
    select.value = value ?? '';
    label.append(select);
    return label;
}

function createWizardForm(document) {
    const form = document.createElement('form');
    form.id = 'application-step-form';
    form.className = 'application-step-grid';
    return form;
}

function createContinueButton(document, messages) {
    const button = document.createElement('button');
    button.type = 'submit';
    button.className = 'application-button application-button-primary';
    button.dataset.i18n = 'continue';
    button.textContent = messages.continue;
    return button;
}

function createContactAcknowledgement(document, messages, isAccepted) {
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'contact_acknowledgement_accepted';
    checkbox.id = 'field-contact-acknowledgement';
    checkbox.required = true;
    checkbox.setAttribute('aria-required', 'true');
    checkbox.checked = isAccepted;
    label.htmlFor = checkbox.id;
    label.className = 'contact-acknowledgement';
    label.append(checkbox, createTranslatedElement(document, 'span', 'contactResponsibilityAcknowledgement', messages.contactResponsibilityAcknowledgement));
    return label;
}

function canContinueContactStep(form) {
    setContactPhoneValidity(form);
    const dateInput = form?.querySelector('[name="date_of_birth"]');
    if (dateInput) updateDateOfBirthValidity(dateInput, readMessages(form.ownerDocument));
    return Boolean(form?.checkValidity()
        && form.querySelector('[name="contact_acknowledgement_accepted"]')?.checked === true);
}

function setContactPhoneValidity(form) {
    const phone = form?.querySelector('[data-phone-visible]');
    const canonical = form?.querySelector('[name="student_phone"]');
    if (!phone) return;
    const messages = readMessages(form.ownerDocument);
    const isInvalid = !phone.value.trim() || canonical?.dataset.phonePossible !== 'true';
    phone.setCustomValidity(isInvalid ? messages.contactPhoneInvalid : '');
    phone.setAttribute('aria-invalid', isInvalid ? 'true' : 'false');
}

function updateContactContinueButton(root) {
    const form = root.querySelector('#application-step-form');
    const button = form?.querySelector('button[type="submit"]');
    if (!form || !button) return;
    // After the form upload the button always works: it says what is still missing.
    button.disabled = !form.noValidate && !canContinueContactStep(form);
}

/** Step 1 after the form upload. Once the draft exists on the server, the step works as it always did. */
function isPrefillStep(state) {
    return Boolean(state.residenceForm && state.step === 0 && (!state.application || isReplacementPending(state)));
}

/** A saved draft whose student chose another form: its values are only on the screen until "Continue". */
function isReplacementPending(state) {
    return Boolean(state.application && state.residenceForm?.isReplacement && !state.residenceForm.isSaved);
}

function canReplaceForm(state) {
    return state.application?.status === 'draft' && state.step === 0;
}

const REPLACEMENT_KEY_PREFIX = 'residence_form_replacement:';

/**
 * Remembers that the details of a new form are saved while the old file is still among the documents. The file itself is
 * never stored, so after a reload the student has to choose it again instead of sending the old one unnoticed.
 */
function markFormReplacement(view, application, isOpen) {
    try {
        const key = `${REPLACEMENT_KEY_PREFIX}${application.id}`;
        if (isOpen) getDraftStorage(view)?.setItem(key, '1');
        else getDraftStorage(view)?.removeItem(key);
    } catch {
        // Without a storage the mark lasts as long as the page.
    }
}

function restoreFormReplacement(view, state) {
    try {
        state.isFormFileOutdated = getDraftStorage(view)?.getItem(`${REPLACEMENT_KEY_PREFIX}${state.application.id}`) === '1';
    } catch {
        state.isFormFileOutdated = false;
    }
    if (!state.isFormFileOutdated) return;
    state.uploads[RESIDENCE_FORM_CODE] = {
        state: 'failed_upload', progress: 0, file: null, intentId: null, abortController: null, errorKey: 'reselectFile'
    };
}

function isResidenceFormIntakeOpen(state) {
    if (canReplaceForm(state)) return state.isIntakeReopened;
    return state.isNewApplicationIntake && !state.application && state.step === 0 && !state.skipResidenceFormIntake
        && (!state.residenceForm || state.isIntakeReopened);
}

function createPrefilledContactStep(document, state) {
    const form = createContactStep(document, state.application, state.formValues);
    form.noValidate = true;
    form.querySelector('button[type="submit"]').disabled = false;
    applyPrefillToContactForm(form, {
        locale: readActiveLocale(document),
        prefill: describePrefill(state.residenceForm.prefill, state.formValues, {
            applicationTypeLabel: readMessages(document)[`${state.residenceForm.prefill.values.application_type}Application`] || '',
            hasFile: Boolean(state.residenceForm.files)
        })
    });
    return form;
}

function listInvalidContactFields(form) {
    canContinueContactStep(form);
    const isInvalid = (selector) => form.querySelector(selector)?.checkValidity() === false;
    return [...PREFILL_FIELD_NAMES, 'contact_acknowledgement_accepted']
        .filter((name) => isInvalid(name === 'student_phone' ? '[data-phone-visible]' : `[name="${name}"]`));
}

/** Follows the student's typing: where each value comes from now, and what is no longer missing. */
function syncPrefillUi(root, state) {
    const form = root.querySelector('#application-step-form');
    if (!form || !isPrefillStep(state)) return;
    const { prefill } = state.residenceForm;
    const locale = readActiveLocale(root.ownerDocument);
    notePrefillMatches(prefill, state.formValues);
    PREFILL_FIELD_NAMES.forEach((name) => updatePrefillBadge(form, name, readPrefillState(prefill, name, state.formValues), locale));
    updateMissingFields(form, listInvalidContactFields(form));
}

function mountIntake(root, state, mountPoint) {
    const document = root.ownerDocument;
    state.intakeSession ??= createResidenceFormIntakeSession(state.intakeOptions);
    state.intakeView = mountResidenceFormIntake(mountPoint, {
        locale: readActiveLocale(document),
        session: state.intakeSession,
        readForm: (file, options) => readResidenceForm(file, { ...options, document, loadPdfJs: readPdfJsLoader(state) }),
        readPhotos: async (files, options) => {
            const { readResidenceFormPhotos } = await import('./residenceFormPhotoReader.js');
            return readResidenceFormPhotos(files, { ...options, document });
        },
        listDifferences: ({ outcome }) => (state.application ? listIdentityDifferences(state.application, outcome?.fields) : [])
            .map(({ name, saved, form }) => ({
                label: readMessages(document)[name === 'student_number' ? 'studentNumber' : 'passportNumber'], saved, form
            })),
        onBack: state.residenceForm || state.application ? () => {
            state.isIntakeReopened = false;
            state._animateNextRender = true;
            renderWizard(root, state);
            root.querySelector('[data-action="residence-form-restart"]')?.focus({ preventScroll: true });
        } : null,
        onComplete: ({ source, files, outcome }) => {
            if (state.application) {
                void takeReplacementForm(root, state, { source, files, outcome });
                return;
            }
            const { prefill, values } = mergeResidenceForm({
                previous: state.residenceForm?.prefill,
                values: state.formValues || {},
                source: readPrefillSource(source, outcome),
                fields: outcome?.fields,
                dotCertainFields: outcome?.dotCertainFields,
                locale: readActiveLocale(document)
            });
            values.is_under_18 = deriveUnder18(values.date_of_birth, values.residence_application_date);
            state.formValues = values;
            state.residenceForm = {
                prefill,
                files
            };
            state.isIntakeReopened = false;
            state.errorKey = null;
            state.errorRequestId = null;
            saveContactDraftFields(document.defaultView, values, prefill);
            state._focusPrefill = true;
            state._animateNextRender = true;
            renderWizard(root, state);
        }
    });
}

function readPrefillSource(source, outcome) {
    return outcome?.status === 'filled' ? outcome.source ?? source : (source === 'pdf' ? 'unreadable' : source);
}

/** Shows the values of another form over a saved draft. Nothing is sent before the student continues. */
async function takeReplacementForm(root, state, { source, files, outcome }) {
    const document = root.ownerDocument;
    // What was typed before the form was chosen; when it cannot be saved it stays on the screen like the new values.
    if (!await state.autosave.flush()) resetAutosave(root, state);
    if (!state.isIntakeReopened) return;
    const { prefill, values } = mergeReplacementForm({
        saved: state.application,
        previous: isReplacementPending(state) ? state.residenceForm.prefill : null,
        values: { ...state.application, ...(state.formValues || {}) },
        source: readPrefillSource(source, outcome),
        fields: outcome?.fields,
        dotCertainFields: outcome?.dotCertainFields,
        locale: readActiveLocale(document)
    });
    values.is_under_18 = deriveUnder18(values.date_of_birth, values.residence_application_date) ?? values.is_under_18;
    state.formValues = values;
    state.residenceForm = { prefill, files, isReplacement: true, isSaved: false };
    state.isIntakeReopened = false;
    state.errorKey = null;
    state.errorRequestId = null;
    state.saveStatus = 'unsaved';
    state._focusPrefill = true;
    state._animateNextRender = true;
    renderWizard(root, state);
}

/** Forgets values that could not be sent, so they never go out later without the student. */
function resetAutosave(root, state) {
    state.autosave.dispose();
    state.autosave = createAutosave(state, state.api, root);
    state.autosaveDuplicate = false;
}

function focusPrefilledStep(root, state, stage) {
    scrollToStart(stage);
    const { missing } = state.residenceForm.prefill.order;
    if (missing.length) focusFirstPrefillField(root.querySelector('#application-step-form'), missing, { preventScroll: true });
    else root.querySelector('.residence-prefill-summary')?.focus({ preventScroll: true });
}

function readPdfJsLoader(state) {
    if (!state.cachedPdfJsLoader && typeof state.loadPdfJs === 'function') {
        let cachedPromise = null;
        state.cachedPdfJsLoader = () => {
            cachedPromise ??= Promise.resolve().then(() => state.loadPdfJs()).catch((error) => {
                cachedPromise = null;
                throw error;
            });
            return cachedPromise;
        };
    }
    return state.cachedPdfJsLoader;
}

function readPreviewOpener(state) {
    state.openBulkPreview ??= createBulkDocumentPreviewOpener({ loadPdfJs: readPdfJsLoader(state) });
    return state.openBulkPreview;
}

function openResidenceFormPreview(root, state) {
    if (!state.residenceForm?.files) return;
    const document = root.ownerDocument;
    state.formPreview?.destroy();
    state.formPreview = createFormPreviewDialog(document, {
        locale: readActiveLocale(document), files: state.residenceForm.files, openPreview: readPreviewOpener(state)
    });
    void state.formPreview.open();
}

function closeResidenceFormViews(state) {
    state.intakeView?.destroy();
    state.intakeView = null;
    state.formPreview?.destroy();
    state.formPreview = null;
}

function createContactStep(document, application, formValues) {
    const messages = readMessages(document);
    const fields = { ...application, ...formValues };
    const form = createWizardForm(document);
    const isLocked = Boolean(application && application.status !== 'draft');
    form.append(createTextField(document, { key: 'studentNumber', name: 'student_number', value: fields.student_number, required: true, maxLength: 64 }));
    form.append(createTextField(document, { key: 'firstName', name: 'first_name', value: fields.first_name, required: true }));
    form.append(createTextField(document, { key: 'lastName', name: 'last_name', value: fields.last_name, required: true }));
    form.append(createTextField(document, { key: 'passportNumber', name: 'passport_number', value: fields.passport_number, required: true }));
    form.append(createNationalityField(document, {
        value: fields.nationality, locale: document.documentElement.lang, messages
    }));
    form.append(createDateOfBirthField(document, fields.date_of_birth, fields.date_of_birth_input, messages));
    form.append(createUnder18Field(document, fields));
    form.append(createTextField(document, { key: 'email', name: 'student_email', type: 'email', value: fields.student_email, required: true, maxLength: 254 }));
    const phoneField = createPhoneField(document, {
        value: fields.student_phone || '', locale: document.documentElement.lang, messages, country: fields.phone_country || ''
    });
    form.append(phoneField);
    form.append(createSelectField(document, {
        key: 'applicationType', name: 'application_type', value: fields.application_type, required: true,
        options: [{ value: '', key: 'applicationType' }, { value: 'initial', key: 'initialApplication' },
            { value: 'renewal', key: 'renewalApplication' }, { value: 'transition', key: 'transitionApplication' }]
    }));
    form.querySelector('[name="student_number"]').disabled = isLocked;
    form.querySelector('[name="application_type"]').disabled = isLocked;
    const isContactAcknowledgementAccepted = application?.contact_acknowledgement?.accepted_current === true
        || fields.contact_acknowledgement_accepted === true;
    form.append(createContactAcknowledgement(document, messages, isContactAcknowledgementAccepted));
    const continueButton = createContinueButton(document, messages);
    form.append(continueButton);
    setContactPhoneValidity(form);
    continueButton.disabled = !canContinueContactStep(form);
    return form;
}

/**
 * Renders separate fingerprint registration and code fields.
 * @param {HTMLElement} root Student wizard content container.
 * @param {object} application Student-safe application values.
 * @returns {HTMLElement} Rendered fingerprint fieldset.
 */
export function renderFingerprintSection(root, application) {
    const document = root.ownerDocument;
    const messages = readMessages(document);
    const fieldset = createChoiceCardGroup(document, {
        key: 'fingerprintQuestion',
        name: 'fingerprint_status',
        value: application.fingerprint_status,
        required: true,
        extraClass: 'fingerprint-fields',
        idPrefix: 'fingerprint-status',
        options: [
            { value: 'registered', key: 'yes' },
            { value: 'not_registered', key: 'no' }
        ]
    });
    if (application.fingerprint_status === 'registered') appendFingerprintCode(document, fieldset, application, messages);
    if (application.fingerprint_status === 'not_registered') {
        fieldset.append(createTranslatedElement(document, 'p', 'fingerprintNotRegisteredNotice', messages.fingerprintNotRegisteredNotice));
        const error = createTranslatedElement(document, 'p', 'fingerprintProgressBlocked', messages.fingerprintProgressBlocked);
        error.setAttribute('role', 'alert');
        fieldset.append(error);
    }
    root.append(fieldset);
    return fieldset;
}

function appendFingerprintCode(document, fieldset, application, messages) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'text';
    input.name = 'fingerprint_code';
    input.id = 'field-fingerprint-code';
    label.htmlFor = input.id;
    input.maxLength = 128;
    input.required = true;
    input.autocomplete = 'off';
    input.value = application.fingerprint_code || '';
    label.append(createTranslatedElement(document, 'span', 'fingerprintCodeLabel', messages.fingerprintCodeLabel), input);
    fieldset.append(label);
    fieldset.append(createTranslatedElement(document, 'small', 'fingerprintCodeHelp', messages.fingerprintCodeHelp));
    fieldset.append(createFingerprintCodeHelp(document, readActiveLocale(document)));
    const missing = createTranslatedElement(document, 'p', 'fingerprintCodeMissing', messages.fingerprintCodeMissing);
    missing.hidden = Boolean(input.value.trim());
    input.addEventListener('input', () => { missing.hidden = Boolean(input.value.trim()); });
    fieldset.append(missing);
}

/** Marks a code that was read from the form; a code the student wrote alone needs no mark. */
function syncFingerprintCodeBadge(root, state) {
    const input = root.querySelector('#field-fingerprint-code');
    const prefill = state.residenceForm?.prefill;
    if (!input || !prefill?.values.fingerprint_code) return;
    const codeState = readPrefillState(prefill, 'fingerprint_code', { fingerprint_code: input.value });
    updateFingerprintCodeBadge(input, codeState === 'empty' ? 'typed' : codeState, readActiveLocale(root.ownerDocument), {
        comparison: readComparison(prefill, 'fingerprint_code')
    });
}

function createResidenceStep(document, application, formValues) {
    const messages = readMessages(document);
    const fields = { ...application, ...formValues };
    const form = createWizardForm(document);
    const isLocked = Boolean(application && application.status !== 'draft');
    const normalizedBirthDate = parseDateOfBirthInput(fields.date_of_birth);
    const ageDateIsRequired = Boolean(normalizedBirthDate && requiresResidenceApplicationDate(normalizedBirthDate));
    const parsedResidenceDate = parseDateOfBirthInput(fields.residence_application_date);
    const isResidenceDateValid = !ageDateIsRequired
        || Boolean(parsedResidenceDate && parsedResidenceDate <= readIstanbulDate());

    // Only shown when the birth date is near the 18 boundary; otherwise no empty box is rendered.
    if (ageDateIsRequired) {
        const policyDateFields = document.createElement('div');
        policyDateFields.className = 'application-policy-date-fields';
        policyDateFields.append(createPolicyDateField(document, {
            name: 'residence_application_date', key: 'residenceApplicationDate',
            helpKey: 'residenceApplicationDateHelp', value: fields.residence_application_date, messages
        }));
        form.append(policyDateFields);
        // Near the 18 boundary the answer depends on this date, so its read-only result is shown next to it here.
        form.append(createUnder18Field(document, fields));
    }

    const under18Value = readUnder18Value(fields);

    // Fingerprint registration does not depend on where the student lives, so it is asked up front instead of
    // appearing only after the accommodation questions (owner feedback 2026-12-09).
    if (isResidenceDateValid) {
        renderFingerprintSection(form, fields);
    }

    let canRevealNext = isResidenceDateValid;
    if (canRevealNext && fields.application_type === 'transition') {
        form.append(createTransitionFields(document, fields, messages));
        canRevealNext = isTransitionCardInfoAnswered(fields)
            && ['yes', 'no'].includes(fields.transition_change_province)
            && ['email', 'phone'].includes(fields.transition_contact_preference);
    }

    if (canRevealNext) {
        form.append(createAddressEvidenceChoices(document, fields, messages, isLocked));
        canRevealNext = ACCOMMODATION_TYPES.includes(fields.address_evidence_type);
    }

    if (canRevealNext) {
        const effectiveFields = { ...fields, is_under_18: under18Value };
        canRevealNext = appendDocumentQuestions(form, effectiveFields);
    }

    const continueButton = createContinueButton(document, messages);
    form.append(continueButton);
    continueButton.disabled = !canContinueResidenceStep(form, { ...fields, is_under_18: under18Value });
    return form;
}

const DOCUMENT_QUESTION_KEYS = Object.freeze({
    host_is_married: 'hostIsMarriedQuestion',
    host_is_turkish: 'hostIsTurkishQuestion',
    minor_parents_identified: 'minorParentsIdentifiedQuestion',
    minor_family_status: 'minorFamilyQuestion',
    insurance_basis: 'insuranceBasisQuestion'
});
const DOCUMENT_ANSWER_KEYS = Object.freeze({
    yes: 'yes', no: 'no', system_verified: 'insuranceSystemVerified',
    bilateral_agreement: 'insuranceBilateralAgreement', gss_pending: 'insuranceGssPending',
    both_parents: 'minorBothParents', divorced: 'minorDivorced', deceased: 'minorDeceased',
    single_parent: 'minorSingleParent', absent: 'minorAbsent'
});

function appendDocumentQuestions(form, fields) {
    const document = form.ownerDocument;
    const messages = readMessages(document);
    for (const name of listRequiredDocumentAnswers(fields)) {
        form.append(createChoiceCardGroup(document, {
            key: DOCUMENT_QUESTION_KEYS[name],
            name,
            value: fields[name] || '',
            required: true,
            options: DOCUMENT_ANSWER_OPTIONS[name].map((value) => ({ value, key: DOCUMENT_ANSWER_KEYS[value] }))
        }));
        if (name === 'insurance_basis' && fields.insurance_basis === 'gss_pending') {
            const deadline = calculateGssRegistrationDeadline(CURRENT_ACADEMIC_YEAR_START_DATE);
            if (deadline) {
                const notice = createTranslatedElement(document, 'p', 'gssDeadlineNotice',
                    messages.gssDeadlineNotice.replace('{date}', formatDateOfBirthInput(deadline)));
                notice.className = 'application-policy-notice';
                form.append(notice);
            }
        }
        if (!DOCUMENT_ANSWER_OPTIONS[name].includes(fields[name])) {
            return false;
        }
    }
    return true;
}

function createAddressEvidenceChoices(document, fields, messages, isDisabled) {
    return createChoiceCardGroup(document, {
        key: 'addressEvidenceQuestion',
        name: 'address_evidence_type',
        value: fields.address_evidence_type,
        required: true,
        disabled: isDisabled,
        extraClass: 'address-evidence-fields',
        idPrefix: 'address-evidence',
        options: [
            { value: 'rental_contract', key: 'addressEvidenceRentalContract' },
            { value: 'own_home', key: 'addressEvidenceOwnHome' },
            { value: 'dormitory', key: 'addressEvidenceDormitory' },
            { value: 'hotel', key: 'addressEvidenceHotel' },
            { value: 'undertaking', key: 'addressEvidenceUndertaking' },
            { value: 'residence_certificate', key: 'addressEvidenceResidenceCertificate' }
        ]
    });
}

function isFingerprintUploadEligible(application) {
    if (application?.fingerprint_status !== 'registered' || typeof application.fingerprint_code !== 'string') return false;
    const code = application.fingerprint_code.trim();
    return code.length > 0 && code.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(code);
}

function hasCompleteTransitionFields(fields) {
    if (fields?.application_type !== 'transition') return true;
    return isTransitionCardInfoAnswered(fields)
        && isReviewFieldValid('transition_change_province', fields)
        && isReviewFieldValid('transition_contact_preference', fields);
}

function hasCompleteResidenceStepData(fields, residenceDateOverride) {
    const birthDate = parseDateOfBirthInput(fields?.date_of_birth);
    const residenceDate = parseDateOfBirthInput(
        residenceDateOverride !== undefined ? residenceDateOverride : fields?.residence_application_date
    );
    const ageDateIsRequired = requiresResidenceApplicationDate(birthDate);
    const derivedUnder18 = deriveUnder18(birthDate, residenceDate);
    const effectiveFields = { ...fields, is_under_18: derivedUnder18 ?? fields?.is_under_18 };
    return Boolean((!ageDateIsRequired || (residenceDate && residenceDate <= readIstanbulDate()))
        && derivedUnder18 !== null
        && ACCOMMODATION_TYPES.includes(effectiveFields.address_evidence_type)
        && isFingerprintUploadEligible(effectiveFields)
        && listMissingDocumentAnswers(effectiveFields).length === 0);
}

function canContinueResidenceStep(form, fields) {
    const residenceDateInput = form?.querySelector('[name="residence_application_date"]');
    return Boolean(form?.checkValidity()
        && hasCompleteResidenceStepData(fields, residenceDateInput ? residenceDateInput.value : undefined));
}

function getAddressEvidenceMessageKey(value) {
    if (value === 'own_home') return 'addressEvidenceOwnHome';
    if (value === 'dormitory') return 'addressEvidenceDormitory';
    if (value === 'hotel') return 'addressEvidenceHotel';
    if (value === 'rental_contract') return 'addressEvidenceRentalContract';
    if (value === 'residence_certificate') return 'addressEvidenceResidenceCertificate';
    if (value === 'undertaking') return 'addressEvidenceUndertaking';
    return null;
}

function updateResidenceContinueButton(root, fields) {
    const form = root.querySelector('#application-step-form');
    const button = form?.querySelector('button[type="submit"]');
    if (form && button) button.disabled = !canContinueResidenceStep(form, fields);
}

function createDocumentList(document, requirements, state, { allowUpload }) {
    const list = document.createElement('div');
    list.className = 'application-document-list';
    requirements.forEach((requirement) => list.append(createWizardDocumentCard(document, requirement, state, { allowUpload })));
    return list;
}

function createWizardDocumentCard(document, requirement, state, { allowUpload }) {
    const card = createDocumentCard(document, requirement, state, { allowUpload });
    if (requirement.code !== RESIDENCE_FORM_CODE || !allowUpload) return card;
    const notice = state.formUpload?.createNotice(readActiveLocale(document), state.uploads[requirement.code]);
    const status = card.querySelector('.document-upload-status');
    if (notice) status.after(notice);
    const received = state.formUpload?.describeReceived(readActiveLocale(document));
    if (received && status.dataset.status === 'success') {
        // "Uploaded, the office will review it" would send the student away from an unfinished form.
        delete status.dataset.i18n;
        status.textContent = received;
        status.dataset.status = 'pending';
        status.classList.remove('is-success');
    }
    // What is missing comes first; choosing the whole form again is the second way.
    if (notice?.querySelector('[data-action^="form-add-"]')) {
        card.querySelector('[data-action="document-compose"]')?.classList.replace('application-button-primary', 'application-button-secondary');
    }
    return card;
}

function isRequiredRequirement(requirement) {
    return requirement.required === true || requirement.required === 1
        || requirement.is_required === true || requirement.is_required === 1;
}

function isUploadInFlight(task) {
    return ['selected', 'preparing', 'uploading', 'verifying', 'failed_upload', 'failed_finalize', 'unknown_finalize_result'].includes(task?.state);
}

function isFinalizedRequirementReady(requirement) {
    return requirement.upload_status === 'finalized'
        && Number.isInteger(requirement.revision_number)
        && ['submitted', 'approved'].includes(requirement.revision_status)
        && ['pending', 'clean'].includes(requirement.scan_status)
        && requirement.scan_status !== 'unsafe'
        && requirement.scan_status !== 'failed'
        && requirement.cleanup_status !== 'pending';
}

/** @param {Array<object>} requirements Current server document policy rows. @param {object} uploads Local upload tasks. @param {object} deleting Local delete operations. @param {object} blocked Codes of uploaded documents that are not complete yet. @returns {{requiredCount: number, uploadedCount: number, pending: Array<object>, canContinue: boolean}} */
export function calculateDocumentReadiness(requirements, uploads = {}, deleting = {}, blocked = {}) {
    const required = requirements.filter(isRequiredRequirement);
    const pending = required.filter((requirement) => !isFinalizedRequirementReady(requirement)
        || isUploadInFlight(uploads[requirement.code]) || deleting[requirement.code] === true || blocked[requirement.code] === true);
    return {
        requiredCount: required.length,
        uploadedCount: required.length - pending.length,
        pending,
        canContinue: pending.length === 0
    };
}

/** An uploaded residence form with missing or unknown pages does not count as uploaded. */
function readBlockedDocuments(state) {
    return { [RESIDENCE_FORM_CODE]: state.isFormFileOutdated || state.formUpload?.describe('tr').isBlocking === true };
}

function readPendingDetail(document, state, code) {
    return code === RESIDENCE_FORM_CODE ? state.formUpload?.describe(readActiveLocale(document)).text || '' : '';
}

/** What a required document that is not ready still needs, in a few words. */
function describePendingDocument(document, state, code) {
    const messages = readMessages(document);
    const requirement = state.requirements.find((entry) => entry.code === code);
    const task = state.uploads[code];
    if (state.deleting[code] || ['selected', 'preparing', 'uploading', 'verifying'].includes(task?.state)) return messages.documentIssueProcessing;
    if (isUploadInFlight(task) || (code === RESIDENCE_FORM_CODE && state.isFormFileOutdated)) return messages.documentIssueFailed;
    if (requirement?.upload_status !== 'finalized' && requirement?.cleanup_status !== 'pending') return messages.documentIssueMissing;
    return readPendingDetail(document, state, code) || messages[getDocumentStatusKey(requirement, null)];
}

function renderDocumentReadiness(document, state) {
    const messages = readMessages(document);
    const readiness = calculateDocumentReadiness(state.requirements, state.uploads, state.deleting, readBlockedDocuments(state));
    const section = document.createElement('section');
    const summary = document.createElement('p');
    section.className = 'document-readiness-summary';
    section.dataset.documentReadiness = 'true';
    summary.textContent = messages.requiredDocumentProgress
        .replace('{required}', String(readiness.requiredCount))
        .replace('{uploaded}', String(readiness.uploadedCount));
    section.append(summary);
    if (readiness.pending.length) {
        section.append(createTranslatedElement(document, 'p', 'documentContinueBlocked', messages.documentContinueBlocked));
        const missing = document.createElement('ul');
        missing.setAttribute('aria-label', messages.missingRequiredDocuments);
        readiness.pending.forEach((requirement) => {
            const item = document.createElement('li');
            const link = document.createElement('a');
            link.href = `#document-${requirement.code}`;
            link.dataset.action = 'focus-document';
            link.dataset.targetDocument = requirement.code;
            link.textContent = `${messages[requirement.label_key] || requirement.code} — ${describePendingDocument(document, state, requirement.code)}`;
            item.append(link);
            missing.append(item);
        });
        section.append(missing);
    }
    return { section, readiness };
}

/**
 * Renders server-provided safe requirement policy without a client policy map.
 * @param {HTMLElement} root Requirement list mount element.
 * @param {Array<object>} requirements Student-safe server policy rows.
 * @returns {void} Replaces the mount contents.
 */
export function renderStudentDocumentRequirements(root, requirements) {
    root.replaceChildren(createDocumentList(root.ownerDocument, requirements, { uploads: {}, deleting: {} }, { allowUpload: false }));
}

function createFingerprintReview(document, application) {
    const messages = readMessages(document);
    const section = document.createElement('section');
    const statusKey = application.fingerprint_status === 'registered'
        ? 'fingerprintRegistered' : (application.fingerprint_status === 'not_registered' ? 'fingerprintNotRegistered' : 'fingerprintUnanswered');
    section.className = 'application-review-section';
    section.append(createTranslatedElement(document, 'h3', 'reviewFingerprintHeading', messages.reviewFingerprintHeading));
    section.append(createTranslatedElement(document, 'p', statusKey, messages[statusKey]));
    if (application.fingerprint_status === 'registered' && application.fingerprint_code) {
        const code = document.createElement('code');
        code.textContent = application.fingerprint_code;
        section.append(code);
    }
    if (application.fingerprint_status === 'not_registered') {
        section.append(createTranslatedElement(document, 'p', 'fingerprintNotRegisteredNotice', messages.fingerprintNotRegisteredNotice));
    }
    return section;
}

function createDeclarationField(document, application, formValues, messages) {
    const declaration = application.declaration || {};
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    label.className = 'declaration-label';
    checkbox.className = 'declaration-checkbox';
    checkbox.type = 'checkbox';
    checkbox.name = 'declaration_accepted';
    checkbox.id = 'field-declaration-accepted';
    label.htmlFor = checkbox.id;
    checkbox.required = true;
    checkbox.setAttribute('aria-required', 'true');
    checkbox.checked = Boolean(declaration.accepted_current === true || formValues?.declaration_accepted === true);
    label.append(checkbox, createTranslatedElement(document, 'span', declaration.content_key || 'studentInformationAcknowledgement', messages[declaration.content_key] || messages.studentInformationAcknowledgement));
    return label;
}

function createApplicantReview(document, application) {
    const messages = readMessages(document);
    const values = [
        ['studentNumber', application.student_number], ['email', application.student_email], ['phone', application.student_phone],
        ['applicationType', messages[`${application.application_type}Application`] || messages.initialApplication],
        ['addressEvidenceTypeLabel', messages[getAddressEvidenceMessageKey(application.address_evidence_type)] || ''],
        ...listRequiredDocumentAnswers(application).map((field) => [DOCUMENT_QUESTION_KEYS[field], messages[DOCUMENT_ANSWER_KEYS[application[field]]] || '']),
        ['firstName', application.first_name], ['lastName', application.last_name], ['passportNumber', application.passport_number],
        ['nationality', application.nationality], ['dateOfBirth', application.date_of_birth],
        ['residenceApplicationDate', application.residence_application_date],
        ...(application.application_type === 'transition' ? [
            ['transitionForeignId', application.transition_foreign_id],
            ['transitionCardSerial', application.transition_card_serial],
            ['transitionCardNumber', application.transition_card_number],
            ['transitionChangeProvince', messages[application.transition_change_province] || ''],
            ['transitionContactPreference', messages[application.transition_contact_preference] || '']
        ] : []),
        ['under18Question', application.is_under_18 === true || application.is_under_18 === 1 ? messages.yes
            : (application.is_under_18 === false || application.is_under_18 === 0 ? messages.no : '')]
    ];
    const section = document.createElement('section');
    const list = document.createElement('dl');
    section.className = 'application-review-section';
    section.append(createTranslatedElement(document, 'h3', 'reviewApplicantHeading', messages.reviewApplicantHeading));
    values.forEach(([key, value]) => {
        const term = createTranslatedElement(document, 'dt', key, messages[key]);
        const detail = document.createElement('dd');
        detail.textContent = value ?? '';
        list.append(term, detail);
    });
    section.append(list);
    return section;
}

export function createSubmissionConfirmation(document, application, messages, options = {}) {
    const confirmation = document.createElement('section');
    confirmation.className = 'application-submission-confirmation';
    confirmation.tabIndex = -1;
    confirmation.setAttribute('role', 'status');
    confirmation.setAttribute('aria-live', 'polite');
    confirmation.append(createTranslatedElement(document, 'h3', 'submissionSuccessHeading', messages.submissionSuccessHeading));
    confirmation.append(createTranslatedElement(document, 'p', 'submissionStatusSubmitted', messages.submissionStatusSubmitted));
    confirmation.append(createApplicationPdfDownloadControl(document, application, messages));
    if (application.reference_number) {
        const refElement = document.createElement('p');
        refElement.className = 'submission-reference-number';
        refElement.append(
            createTranslatedElement(document, 'strong', 'accessReferenceNumberLabel', messages.accessReferenceNumberLabel),
            document.createTextNode(`: ${application.reference_number}`)
        );
        confirmation.append(refElement);
        confirmation.append(createTranslatedElement(document, 'p', 'applicationReferencePurpose', messages.applicationReferencePurpose));
    }
    const studentNumber = document.createElement('p');
    studentNumber.append(
        createTranslatedElement(document, 'span', 'submissionStudentNumber', messages.submissionStudentNumber),
        document.createTextNode(` ${application.student_number || ''}`)
    );
    confirmation.append(studentNumber);
    const reminder = createTranslatedElement(document, 'p', 'submissionCredentialsReminder', messages.submissionCredentialsReminder);
    reminder.className = 'submission-credentials-reminder';
    confirmation.append(reminder);
    confirmation.append(createTranslatedElement(document, 'p', 'submissionTracking', messages.submissionTracking));
    confirmation.append(createTranslatedElement(document, 'p', 'submissionNextSteps', messages.submissionNextSteps));
    if (options.ratingSection) confirmation.append(options.ratingSection);
    const newApplicationLink = document.createElement('a');
    newApplicationLink.href = '/basvuru/?new=1';
    newApplicationLink.className = 'application-button application-button-secondary';
    newApplicationLink.dataset.i18n = 'submissionNewStudentApplicationAction';
    newApplicationLink.textContent = messages.submissionNewStudentApplicationAction;
    confirmation.append(newApplicationLink);
    if (application.submitted_at) confirmation.append(createSubmissionTime(document, application.submitted_at, messages));
    const notificationCallout = createTranslatedElement(
        document,
        'p',
        'submissionNotificationCallout',
        messages.submissionNotificationCallout
    );
    notificationCallout.className = 'submission-notification-callout';
    confirmation.append(notificationCallout);
    const trackingLink = document.createElement('a');
    trackingLink.href = '/basvurum/';
    trackingLink.className = 'application-button application-button-primary';
    trackingLink.dataset.i18n = 'trackingViewAction';
    trackingLink.textContent = messages.trackingViewAction;
    confirmation.append(trackingLink);
    return confirmation;
}

function createCredentialCopyStatus(document) {
    const status = document.createElement('p');
    status.className = 'credential-copy-status';
    status.dataset.copyStatus = 'true';
    status.hidden = true;
    status.setAttribute('role', 'status');
    return status;
}

async function copyCredentialValue(document, valueElement, button, value, messages) {
    const status = button.parentElement.querySelector('[data-copy-status]');
    try {
        await document.defaultView.navigator.clipboard.writeText(value);
        status.textContent = messages.copySuccess;
        button.textContent = messages.copySuccess;
    } catch {
        const selection = document.defaultView.getSelection();
        valueElement.focus();
        selection?.selectAllChildren(valueElement);
        status.textContent = messages.clipboardCopyFailed;
    }
    status.hidden = false;
}

function createReferenceBanner(document, state, messages) {
    const banner = document.createElement('aside');
    banner.className = 'application-credentials-banner';
    banner.setAttribute('role', 'region');
    banner.setAttribute('aria-label', messages.accessCredentialsHeading);

    const reference = state.application.reference_number;
    const refText = document.createElement('p');
    refText.className = 'credentials-banner-text';
    const refValue = document.createElement('code');
    refValue.className = 'credential-value credential-reference';
    refValue.tabIndex = 0;
    refValue.textContent = reference;
    refText.append(
        createTranslatedElement(document, 'strong', 'accessReferenceNumberLabel', messages.accessReferenceNumberLabel),
        document.createTextNode(': '), refValue
    );
    const copyButton = createButton(document, messages, 'copyAction', 'copy-reference', 'application-button application-button-secondary');
    copyButton.addEventListener('click', async () => {
        await copyCredentialValue(document, refValue, copyButton, reference, messages);
    });
    const important = createTranslatedElement(document, 'p', 'applicationReferenceImportant', messages.applicationReferenceImportant);
    important.className = 'credentials-banner-important';
    const spamWarning = createTranslatedElement(document, 'p', 'recoverySpamWarning', messages.recoverySpamWarning);
    spamWarning.className = 'credentials-spam-warning';
    banner.append(refText, copyButton, createCredentialCopyStatus(document), important, spamWarning);
    return banner;
}

function createSubmissionTime(document, submittedAt, messages) {
    const time = document.createElement('p');
    time.append(
        createTranslatedElement(document, 'span', 'submissionSubmittedAt', messages.submissionSubmittedAt),
        document.createTextNode(` ${formatSubmissionTime(submittedAt, document.documentElement.lang || 'tr')}`)
    );
    return time;
}

function formatSubmissionTime(submittedAt, locale) {
    const instant = new Date(submittedAt);
    if (!Number.isFinite(instant.getTime())) return submittedAt;
    return new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Europe/Istanbul'
    }).format(instant);
}

function createReviewStep(document, state) {
    const messages = readMessages(document);
    const review = document.createElement('div');
    const application = state.application;
    const accepted = application.declaration?.accepted_current === true;
    const isSubmitted = ['submitted', 'under_review'].includes(application.status);
    review.className = 'application-review';
    review.append(createTranslatedElement(document, 'p', 'reviewHeading', messages.reviewHeading));
    review.append(createApplicantReview(document, application));
    review.append(createFingerprintReview(document, application));
    review.append(createDocumentList(document, state.requirements, state, { allowUpload: false }));
    if (isSubmitted) {
        review.append(createTranslatedElement(document, 'p', accepted ? 'declarationAccepted' : 'declarationRequired', messages[accepted ? 'declarationAccepted' : 'declarationRequired']));
        if (accepted && application.declaration.accepted_at) {
            const time = document.createElement('p');
            time.append(createTranslatedElement(document, 'span', 'declarationAcceptedAt', messages.declarationAcceptedAt),
                document.createTextNode(` ${formatSubmissionTime(application.declaration.accepted_at, document.documentElement.lang || 'tr')}`));
            review.append(time);
        }
        review.append(createSubmissionConfirmation(document, application, messages, {
            ratingSection: createApplicationRatingSection(document, state.api)
        }));
        return review;
    }
    const declarationField = createDeclarationField(document, application, state.formValues, messages);
    const declarationChecked = declarationField.querySelector('input')?.checked === true;
    review.append(declarationField);
    if (accepted) {
        review.append(createTranslatedElement(document, 'p', 'declarationAccepted', messages.declarationAccepted));
        if (application.declaration.accepted_at) {
            const time = document.createElement('p');
            time.append(createTranslatedElement(document, 'span', 'declarationAcceptedAt', messages.declarationAcceptedAt),
                document.createTextNode(` ${formatSubmissionTime(application.declaration.accepted_at, document.documentElement.lang || 'tr')}`));
            review.append(time);
        }
    }
    const readiness = renderReviewReadiness(document, state, { declarationChecked });
    if (readiness.section) {
        review.append(readiness.section);
    }
    const submitButton = createButton(
        document,
        messages,
        state.isSubmitting ? 'submissionInProgress' : 'submitApplication',
        'submit-application',
        'application-button application-button-primary'
    );
    submitButton.disabled = state.isSubmitting || !readiness.canSubmit;
    review.append(submitButton);
    return review;
}

function isReviewFieldValid(field, application) {
    const value = application[field];
    if (field === 'application_type') return ['initial', 'renewal', 'transition'].includes(value);
    if (field === 'student_email') return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim());
    if (field === 'student_phone') return isValidPhoneNumber(value) && value.trim().length <= 40;
    if (field === 'address_evidence_type') return ACCOMMODATION_TYPES.includes(value);
    if (field === 'date_of_birth') {
        return calculateUnder18(value, application.residence_application_date || readIstanbulDate()) !== null;
    }
    if (field === 'residence_application_date') {
        return !requiresResidenceApplicationDate(application.date_of_birth)
            || (typeof value === 'string' && parseDateOfBirthInput(value) !== null && value <= readIstanbulDate());
    }
    if (field === 'student_number') return typeof value === 'string' && value.trim().length > 0 && value.length <= 64;
    if (field === 'transition_foreign_id') return /^\d{11}$/u.test(value || '');
    if (['transition_card_serial', 'transition_card_number'].includes(field)) {
        return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 20;
    }
    if (field === 'transition_change_province') return ['yes', 'no'].includes(value);
    if (field === 'transition_contact_preference') return ['email', 'phone'].includes(value);
    return typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 255;
}

/** @param {object} application Current owner application. @param {Array<object>} requirements Current server document requirements. @param {object} uploads Local upload tasks. @param {object} deleting Local delete operations. @param {object} blocked Codes of uploaded documents that are not complete yet. @returns {{canSubmit: boolean, issues: Array<{kind: string, step: number, code: string|null, messageKey: string|null, field?: string}>}} */
export function getReviewReadiness(application, requirements, uploads = {}, deleting = {}, blocked = {}) {
    const fields = [
        ['student_number', 'studentNumber', 0],
        ['first_name', 'firstName', 0], ['last_name', 'lastName', 0], ['passport_number', 'passportNumber', 0],
        ['nationality', 'nationality', 0], ['date_of_birth', 'dateOfBirth', 0],
        ['student_email', 'email', 0], ['student_phone', 'phone', 0],
        ['application_type', 'applicationType', 0],
        ['residence_application_date', 'residenceApplicationDate', 1],
        ['address_evidence_type', 'addressEvidenceQuestion', 1]
    ];
    const issues = fields.filter(([field]) => !isReviewFieldValid(field, application))
        .map(([field, messageKey, step]) => ({ kind: 'field', step, code: null, messageKey, field }));
    if (application.application_type === 'transition') {
        [
            ['transition_foreign_id', 'transitionForeignId'],
            ['transition_card_serial', 'transitionCardSerial'],
            ['transition_card_number', 'transitionCardNumber'],
            ['transition_change_province', 'transitionChangeProvince'],
            ['transition_contact_preference', 'transitionContactPreference']
        ].filter(([field]) => !isReviewFieldValid(field, application))
            .forEach(([field, messageKey]) => issues.push({ kind: 'field', step: 1, code: null, messageKey, field }));
    }
    listMissingDocumentAnswers(application).forEach((field) => {
        issues.push({ kind: 'field', step: 1, code: null, messageKey: DOCUMENT_QUESTION_KEYS[field], field });
    });
    const gssDeadline = calculateGssRegistrationDeadline(CURRENT_ACADEMIC_YEAR_START_DATE);
    if ((application.final_document_policy === 0 || application.document_policy_version === 1)
        && application.insurance_basis === 'gss_pending' && gssDeadline && readIstanbulDate() > gssDeadline) {
        issues.push({ kind: 'field', step: 1, code: null, messageKey: 'gssDeadlineExpired', field: 'insurance_basis' });
    }
    if (!isFingerprintUploadEligible(application)) {
        issues.push({ kind: 'field', step: 1, code: null, messageKey: 'fingerprintQuestion',
            field: application.fingerprint_status === 'registered' ? 'fingerprint_code' : 'fingerprint_status' });
    }
    if (![0, 1, true, false].includes(application.is_under_18)) {
        const under18Step = isReviewFieldValid('date_of_birth', application) ? 1 : 0;
        issues.push({ kind: 'field', step: under18Step, code: null, messageKey: 'under18Question',
            field: under18Step === 1 ? 'residence_application_date' : 'date_of_birth' });
    }
    if (application.contact_acknowledgement?.accepted_current !== true) {
        issues.push({ kind: 'field', step: 0, code: null, messageKey: 'contactResponsibilityAcknowledgement', field: 'contact_acknowledgement_accepted' });
    }
    if (!application.declaration?.accepted_current) issues.push({ kind: 'declaration', step: 3, code: null, messageKey: null });
    const documents = calculateDocumentReadiness(requirements, uploads, deleting, blocked);
    documents.pending.forEach((requirement) => issues.push({ kind: 'document', step: 2, code: requirement.code, messageKey: requirement.label_key }));
    return { canSubmit: issues.length === 0, issues };
}

function renderReviewReadiness(document, state, { declarationChecked = false } = {}) {
    const messages = readMessages(document);
    const readiness = getReviewReadiness(state.application, state.requirements, state.uploads, state.deleting, readBlockedDocuments(state));
    const visibleIssues = declarationChecked
        ? readiness.issues.filter((issue) => issue.kind !== 'declaration')
        : readiness.issues;
    const insuranceWarning = createInsurancePagesWarning(document, state, messages);
    if (!visibleIssues.length && !insuranceWarning) {
        return { section: null, canSubmit: true };
    }
    const section = document.createElement('section');
    section.className = 'review-readiness-summary';
    if (!visibleIssues.length) {
        section.classList.add('is-warning-only');
        section.append(insuranceWarning);
        return { section, canSubmit: true };
    }
    section.append(createTranslatedElement(document, 'h3', 'reviewReadinessHeading', messages.reviewReadinessHeading));
    const list = document.createElement('ul');
    visibleIssues.forEach((issue) => {
        const item = document.createElement('li');
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'review-readiness-link';
        link.dataset.action = 'go-step';
        link.dataset.step = String(issue.step);
        link.dataset.issueKind = issue.kind;
        if (issue.field) link.dataset.targetField = issue.field;
        if (issue.code) link.dataset.targetDocument = issue.code;
        link.textContent = issue.kind === 'declaration' ? messages.reviewMissingDeclaration
            : issue.kind === 'document' ? `${messages[issue.messageKey] || issue.code} — ${describePendingDocument(document, state, issue.code)}`
                : messages.reviewMissingField.replace('{field}', messages[issue.messageKey] || issue.messageKey);
        item.append(link);
        list.append(item);
    });
    section.append(list);
    if (insuranceWarning) section.append(insuranceWarning);
    return { section, canSubmit: false };
}

/** A short policy only gets a hint: the office decides, so it does not stop the student. */
function createInsurancePagesWarning(document, state, messages) {
    const count = state.insurancePages?.readCount() ?? null;
    if (checkHealthInsurancePages({ pageCount: count }).length === 0) return null;
    const warning = document.createElement('p');
    warning.className = 'review-readiness-warning';
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'review-readiness-link';
    link.dataset.action = 'go-step';
    link.dataset.step = '2';
    link.dataset.issueKind = 'warning';
    link.dataset.targetDocument = HEALTH_INSURANCE_CODE;
    link.textContent = messages.reviewInsurancePages.replace('{count}', String(count));
    warning.append(link);
    return warning;
}

const ATTENTION_MS = 2500;

/** Brings what the student has to complete into view, puts the cursor on it and marks it for a moment. */
function showIssueTarget(root, { field, code }) {
    const control = code
        ? [...root.querySelectorAll('.application-document-card')].find((card) => card.dataset.documentCode === code)?.querySelector('h3')
        : [...root.querySelectorAll(field === 'student_phone' ? '[data-phone-visible]' : `[name="${field}"]`)].find((input) => input.type !== 'hidden');
    if (!control) return false;
    const box = control.closest(code ? '.application-document-card' : 'fieldset, .application-form-field, .contact-acknowledgement, .declaration-label, label') || control;
    control.focus({ preventScroll: true });
    scrollToStart(box);
    box.classList.add('needs-attention');
    root.ownerDocument.defaultView.setTimeout(() => box.classList.remove('needs-attention'), ATTENTION_MS);
    return true;
}

function updateReviewReadinessUi(root, state) {
    const review = root.querySelector('.application-review');
    const submitButton = review?.querySelector('[data-action="submit-application"]');
    if (!review || !submitButton) return;
    const declarationChecked = review.querySelector('[name="declaration_accepted"]')?.checked === true;
    const readiness = renderReviewReadiness(root.ownerDocument, state, { declarationChecked });
    const existing = review.querySelector('.review-readiness-summary');
    if (readiness.section) {
        if (existing) existing.replaceWith(readiness.section);
        else submitButton.before(readiness.section);
    } else {
        existing?.remove();
    }
    submitButton.disabled = state.isSubmitting || !readiness.canSubmit;
}

function createSaveStatus(document, state) {
    const messages = readMessages(document);
    const key = state.saveStatus === 'session_expired' ? 'sessionExpired'
        : (state.saveStatus === 'failed' ? (state.application ? 'autosaveFailed' : 'draftSaveFailed')
            : `autosave_${state.saveStatus}`);
    const status = createTranslatedElement(document, 'p', key, messages[key] || messages.autosave_saved);
    status.dataset.saveStatus = 'true';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.hidden = state.saveStatus === 'idle' || (state.saveStatus === 'failed' && state.autosaveDuplicate === true);
    if (state.saveStatus === 'failed' && state.application && !state.autosaveDuplicate) {
        status.append(createButton(document, messages, 'retrySave', 'autosave-retry'));
    }
    return status;
}

function updateSaveStatus(root, state) {
    const status = root.querySelector('[data-save-status]');
    if (!status) return;
    const messages = readMessages(root.ownerDocument);
    const key = state.saveStatus === 'failed' ? (state.application ? 'autosaveFailed' : 'draftSaveFailed')
        : `autosave_${state.saveStatus}`;
    status.dataset.i18n = key;
    status.textContent = messages[key] || '';
    status.hidden = state.saveStatus === 'idle' || (state.saveStatus === 'failed' && state.autosaveDuplicate === true);
    if (state.saveStatus === 'failed' && state.application && !state.autosaveDuplicate && !status.querySelector('[data-action="autosave-retry"]')) {
        status.append(createButton(root.ownerDocument, messages, 'retrySave', 'autosave-retry'));
    }
    if (state.saveStatus !== 'failed' || !state.application) status.querySelector('[data-action="autosave-retry"]')?.remove();
}

/** The heading of the step with the way back beside it, so nobody has to go to the end of the page for it. */
function createStepHeading(document, state, messages) {
    const row = document.createElement('div');
    row.className = 'application-step-heading';
    if (state.step > 0) {
        row.append(createButton(document, messages, 'previous', 'previous', 'application-button application-button-secondary application-step-back'));
    }
    const heading = createTranslatedElement(document, 'h2', STEP_KEYS[state.step], messages[STEP_KEYS[state.step]]);
    heading.tabIndex = -1;
    row.append(heading);
    return { row, heading };
}

function createProgress(document, step) {
    const container = document.createElement('div');
    container.className = 'application-step-bar';
    const list = document.createElement('ol');
    list.className = 'application-progress';
    const messages = readMessages(document);
    list.setAttribute('aria-label', messages.stepperAriaLabel || 'Başvuru Adımları');
    STEP_KEYS.forEach((key, index) => {
        const item = document.createElement('li');
        item.className = index === step ? 'is-current' : (index < step ? 'is-complete' : '');
        if (index === step) {
            item.setAttribute('aria-current', 'step');
        }
        item.append(createTranslatedElement(document, 'span', key, messages[key]));
        list.append(item);
    });
    container.append(list);
    return container;
}

function renderPrivacyNoticeUnavailable(root) {
    const document = root.ownerDocument;
    const messages = readMessages(document);
    const section = document.createElement('section');
    section.className = 'application-privacy-notice-gate';
    section.append(createTranslatedElement(document, 'h2', 'applicationPrivacyNoticeHeading', messages.applicationPrivacyNoticeHeading));
    section.append(createTranslatedElement(document, 'p', 'applicationPrivacyNoticeUnavailable', messages.applicationPrivacyNoticeUnavailable));
    root.replaceChildren(section);
}

function createPrivacyNoticeDisclosure(document, state) {
    const messages = readMessages(document);
    // Collapsed by default so the form is the first thing the applicant sees; the full notice stays one click away.
    const section = document.createElement('details');
    section.className = 'application-privacy-notice';
    const summary = document.createElement('summary');
    summary.className = 'application-privacy-notice-summary';
    summary.append(createTranslatedElement(document, 'span', 'applicationPrivacyNoticeHeading', messages.applicationPrivacyNoticeHeading));
    section.append(summary);
    const locale = PRIVACY_NOTICE_LOCALES.includes(document.documentElement.lang)
        ? document.documentElement.lang : 'tr';
    const noticeText = state.privacyNotice.content_by_locale[locale];
    const article = document.createElement('article');
    article.dataset.privacyNotice = 'true';
    article.className = 'application-privacy-notice-content';
    article.lang = locale;
    article.dir = locale === 'ar' ? 'rtl' : 'auto';
    article.textContent = noticeText;
    section.append(article);
    return softenDetails(section);
}

/** Marks filled, valid, unfocused fields so CSS can show them in green once the applicant moves on. */
function markCompleteFields(root) {
    const active = root.ownerDocument.activeElement;
    root.querySelectorAll('input, select, textarea').forEach((field) => {
        if (['checkbox', 'radio', 'file', 'hidden', 'submit'].includes(field.type) || field.disabled) {
            field.classList.remove('is-complete');
            return;
        }
        const isComplete = field !== active && String(field.value || '').trim() !== '' && field.checkValidity();
        field.classList.toggle('is-complete', isComplete);
    });
}

function bindCompleteFieldMarking(root) {
    if (root.dataset.completeMarking === 'true') return;
    root.dataset.completeMarking = 'true';
    // Deferred so field validity set by the step's own input handlers (for example the phone number) is already updated.
    ['focusout', 'focusin', 'input', 'change'].forEach((type) => root.addEventListener(type, () => setTimeout(() => markCompleteFields(root), 0)));
}

function captureActiveControl(root) {
    const active = root.ownerDocument?.activeElement;
    if (!active || !root.contains(active)) return null;
    const tag = active.tagName?.toLowerCase();
    if (!['input', 'select', 'textarea', 'button'].includes(tag)) return null;
    return {
        name: active.name || null,
        type: active.type || null,
        value: active.value ?? null,
        id: active.id || null,
        selectionStart: Number.isInteger(active.selectionStart) ? active.selectionStart : null,
        selectionEnd: Number.isInteger(active.selectionEnd) ? active.selectionEnd : null
    };
}

function restoreActiveControl(root, captured) {
    if (!captured) return;
    let target = null;
    if (captured.id) {
        target = [...root.querySelectorAll('[id]')].find((el) => el.id === captured.id) || null;
    }
    if (!target && captured.name) {
        const matches = [...root.querySelectorAll('[name]')].filter((el) => el.name === captured.name);
        target = captured.type === 'radio'
            ? matches.find((el) => el.value === captured.value) || matches[0]
            : matches[0];
    }
    if (!target || target.disabled) return;
    target.focus({ preventScroll: true });
    if (captured.selectionStart !== null && typeof target.setSelectionRange === 'function') {
        try {
            target.setSelectionRange(captured.selectionStart, captured.selectionEnd);
        } catch {
            // Some input types do not support setSelectionRange.
        }
    }
}

/**
 * Builds the single full-page Topi completion screen shown once an application is submitted.
 * @param {HTMLElement} root Wizard root.
 * @param {object} state Wizard state.
 * @param {Record<string, string>} messages Active locale messages.
 * @returns {HTMLElement} Confirmation section containing the completion card.
 */
function createSubmittedScreen(root, state, messages) {
    const document = root.ownerDocument;
    const locale = readActiveLocale(document);
    const section = document.createElement('section');
    section.className = 'application-submission-confirmation application-submission-confirmation-fullpage';
    section.tabIndex = -1;
    let cardHandle = null;
    const ratingSection = typeof state.api?.saveCurrentApplicationRating === 'function'
        ? createApplicationRatingSection(document, state.api, {
            compact: true,
            locale,
            onSaved: () => { cardHandle?.showRatingThankYou(); }
        })
        : null;
    const notificationCallout = createTranslatedElement(
        document, 'p', 'submissionNotificationCallout', messages.submissionNotificationCallout
    );
    notificationCallout.className = 'submission-notification-callout';
    cardHandle = createSubmissionSuccessCard(document, {
        inline: true,
        referenceNumber: state.application.reference_number,
        studentNumber: state.application.student_number || '',
        locale,
        pdfControl: createApplicationPdfDownloadControl(document, state.application, messages, 'submission-notice-pdf-control'),
        ratingSection,
        notificationCallout,
        trackingHref: '/basvurum/',
        trackingLabel: messages.trackingViewAction,
        onGoHome: () => {
            const view = document.defaultView;
            acknowledgePrivacyNotice(view);
            const hideOverlay = showStepWaitOverlay(document, locale, {
                message: HOME_TRANSITION_MESSAGES[locale] || HOME_TRANSITION_MESSAGES.tr,
                state: 'hello'
            });
            const delay = Number.isFinite(state.homeTransitionDelayMs) ? state.homeTransitionDelayMs : 450;
            const go = () => {
                if (typeof state.navigateHome === 'function') state.navigateHome('/');
                else hideOverlay();
            };
            if (delay <= 0) go();
            else view.setTimeout(go, delay);
        }
    });
    section.append(cardHandle.card);
    return section;
}

/**
 * Opens the short Topi window over the completion page right after a successful submit.
 * The page behind keeps every detail, so closing the window loses nothing.
 * @param {HTMLElement} root Wizard root.
 * @param {object} state Wizard state.
 */
function openSubmittedPopup(root, state) {
    const document = root.ownerDocument;
    const locale = readActiveLocale(document);
    const messages = readMessages(document);
    let popup = null;
    let isRated = false;
    const ratingSection = typeof state.api?.saveCurrentApplicationRating === 'function'
        ? createApplicationRatingSection(document, state.api, {
            compact: true,
            revealFeedbackOnSelect: true,
            locale,
            onSaved: () => {
                isRated = true;
                popup?.showRatingThankYou();
            }
        })
        : null;
    popup = showSubmissionSuccessNotice(document, {
        referenceNumber: state.application.reference_number,
        locale,
        compact: true,
        pdfControl: createApplicationPdfDownloadControl(document, state.application, messages, 'submission-notice-pdf-control'),
        ratingSection,
        onClose: () => {
            // The page behind was drawn before the rating was given; redraw it so it loads the saved one.
            if (isRated) renderWizard(root, state);
            root.querySelector('.application-submission-confirmation')?.focus({ preventScroll: true });
        }
    });
}

function scrollToStart(target) {
    if (typeof target.scrollIntoView !== 'function') return false;
    const view = target.ownerDocument.defaultView;
    const isMotionReduced = view?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
    // The step slides in while the page scrolls: without this correction its temporary offset would hide the first field.
    let layoutTop = 0;
    for (let element = target; element; element = element.offsetParent) layoutTop += element.offsetTop || 0;
    const slideOffset = target.getBoundingClientRect().top + (view?.scrollY || 0) - layoutTop;
    target.style.scrollMarginTop = `${Math.round(slideOffset) + 12}px`;
    target.scrollIntoView({ block: 'start', behavior: isMotionReduced ? 'auto' : 'smooth' });
    return true;
}

/** The first opening skips past the page header only when the applicant has already acknowledged the privacy notice. */
function canScrollToFieldsOnOpen(root, state) {
    if (state.step > 1 || state.errorKey) return false;
    return Boolean(state.application) || hasAcknowledgedPrivacyNotice(root.ownerDocument.defaultView);
}

function renderWizard(root, state) {
    destroyBulkDocumentDrop(state);
    closeResidenceFormViews(state);
    const document = root.ownerDocument;
    const messages = readMessages(document);
    if (state.isNewApplicationIntake && !state.application && !state.privacyNoticeAvailable) {
        renderPrivacyNoticeUnavailable(root);
        return;
    }
    const shouldPreserveFocus = !state._focusError && !state._focusSubmissionConfirmation && !state._focusStepHeading;
    const capturedActiveControl = shouldPreserveFocus ? captureActiveControl(root) : null;
    const panel = document.createElement('div');
    const stage = document.createElement('section');
    stage.className = 'application-step-fields';
    panel.className = 'application-wizard';
    if (state.redirectingToTracking) {
        const destination = document.createElement('section');
        const trackingLink = document.createElement('a');
        destination.className = 'application-tracking-redirect';
        trackingLink.href = '/basvurum/';
        trackingLink.className = 'application-button application-button-primary';
        trackingLink.textContent = messages.trackingViewAction;
        destination.append(
            createTranslatedElement(document, 'h2', 'trackingViewAction', messages.trackingViewAction),
            trackingLink
        );
        root.replaceChildren(destination);
        return;
    }
    const isSubmitted = ['submitted', 'under_review'].includes(state.application?.status);
    root.closest?.('.application-panel')?.classList?.toggle('is-submitted', isSubmitted);
    if (isSubmitted) {
        state._animateNextRender = false;
        state.root = root;
        panel.className = 'application-wizard application-wizard-submitted';
        panel.append(createSubmittedScreen(root, state, messages));
        root.replaceChildren(panel);
        if (state._focusSubmissionConfirmation) {
            const confirmation = root.querySelector('.application-submission-confirmation');
            confirmation?.focus({ preventScroll: true });
            state._focusSubmissionConfirmation = false;
        }
        state._focusError = false;
        state._focusStepHeading = false;
        return;
    }
    if (state._animateNextRender) {
        panel.dataset.animate = 'true';
        state._animateNextRender = false;
    }
    const isIntake = isResidenceFormIntakeOpen(state);
    if (isIntake || isPrefillStep(state)) panel.classList.add('is-soft');
    // The upload screen must fit a phone: the parts above it are drawn compactly.
    document.body.classList.toggle('is-residence-intake', isIntake);
    const { row: headingRow, heading } = createStepHeading(document, state, messages);
    // A form step opens at its fields, a later one at its progress; the heading row is the first thing seen in both.
    const isFormStep = state.step <= 1;
    if (state.isNewApplicationIntake && !state.application && !isIntake) {
        panel.append(createPrivacyNoticeDisclosure(document, state));
    }
    if (!isFormStep) panel.append(headingRow);
    panel.append(createProgress(document, state.step));
    if (!isIntake || !state.application) panel.append(createSaveStatus(document, state));
    const referenceNumber = state.application?.reference_number || state.application?.access_credentials?.reference_number;
    if (state.application && state.application.status === 'draft' && referenceNumber) {
        if (!state.application.reference_number) state.application.reference_number = referenceNumber;
        if (!isIntake) panel.append(createReferenceBanner(document, state, messages));
    }
    // The upload screen has its own heading.
    if (isFormStep && !isIntake) panel.append(headingRow);
    let errorElement = null;
    if (state.errorKey) {
        errorElement = createTranslatedElement(document, 'p', state.errorKey, messages[state.errorKey]);
        errorElement.setAttribute('role', 'alert');
        errorElement.tabIndex = -1;
        const requestId = readSafeRequestId(state.errorRequestId);
        // Duplicate-application conflicts are user guidance, not support incidents: no support code.
        const isDuplicateGuidance = ['applicationAlreadyActive', 'passportIdentityAlreadyActive'].includes(state.errorKey);
        if (requestId && !isDuplicateGuidance) {
            const supportCode = document.createElement('small');
            supportCode.textContent = `${messages.supportRequestId}: ${requestId}`;
            errorElement.append(document.createElement('br'), supportCode);
        }
        panel.append(errorElement);
    }
    state.root = root;
    const deliverForm = takeResidenceFormForUpload(state);
    if (state.step >= 2) state.formUpload.sync();
    if (state.step === 0 && !isIntake) {
        stage.append(isPrefillStep(state) ? createPrefilledContactStep(document, state)
            : createContactStep(document, state.application, state.formValues));
        if (canReplaceForm(state) && !isPrefillStep(state)) addReplaceFormAction(stage.firstElementChild, readActiveLocale(document));
    }
    if (state.step === 1) stage.append(createResidenceStep(document, state.application, state.formValues));
    if (state.step === 2) stage.append(createDocumentsStep(document, state));
    if (state.step === 3) stage.append(createReviewStep(document, state));
    panel.append(stage);
    if (isIntake && !state.application) panel.append(createPrivacyNoticeDisclosure(document, state));
    root.replaceChildren(panel);
    if (isIntake) mountIntake(root, state, stage);
    syncFingerprintCodeBadge(root, state);
    bindCompleteFieldMarking(root);
    markCompleteFields(root);
    if (state._focusError && errorElement) {
        errorElement.focus();
        state._focusError = false;
    } else if (state._focusSubmissionConfirmation) {
        const confirmation = root.querySelector('.application-submission-confirmation');
        if (confirmation) {
            confirmation.focus();
            confirmation.scrollIntoView?.({ block: 'start', behavior: 'instant' });
        }
        state._focusSubmissionConfirmation = false;
    } else if (state._focusPrefill) {
        focusPrefilledStep(root, state, stage);
    } else if (state._focusIssue && showIssueTarget(root, state._focusIssue)) {
        state._focusStepHeading = false;
    } else if (state._focusStepHeading) {
        (isIntake ? stage.querySelector('.residence-intake-title') : heading)?.focus({ preventScroll: true });
        // Focus stays on the heading, so no phone keyboard opens and Tab still leads into the fields.
        if (!scrollToStart(isIntake ? stage : isFormStep ? headingRow : panel)) { document.documentElement.scrollTop = 0; document.body.scrollTop = 0; }
        state._focusStepHeading = false;
    } else if (state._isFirstRender && !isIntake && canScrollToFieldsOnOpen(root, state)) {
        scrollToStart(state.step === 0 ? stage : headingRow);
    } else if (capturedActiveControl) {
        restoreActiveControl(root, capturedActiveControl);
    }
    state._isFirstRender = false;
    state._focusPrefill = false;
    state._focusIssue = null;
    if (state.step === 3) state.insurancePages.sync();
    if (deliverForm) void uploadResidenceForm(root, state, state.api, deliverForm, 'auto');
}

function createFormUploadState(root, state) {
    return createResidenceFormUpload({
        document: root.ownerDocument,
        loadPdfJs: readPdfJsLoader(state),
        readRequirement: () => (state.application?.status === 'draft'
            ? state.requirements.find(({ code }) => code === RESIDENCE_FORM_CODE) || null : null),
        isFinalized: isFinalizedRequirementReady,
        hasRetryButton: () => state.step === 2,
        onChange() {
            if (state.step === 2) updateDocumentCard(root, state, RESIDENCE_FORM_CODE);
            else if (state.step === 3) updateReviewReadinessUi(root, state);
        }
    });
}

/** Hands the form of the first screen over to the documents step, once. @returns {File[]|null} Files to upload now. */
function takeResidenceFormForUpload(state) {
    const files = state.residenceForm?.files;
    if (!files || state.step !== 2 || state.application?.status !== 'draft') return null;
    const requirement = state.requirements.find(({ code }) => code === RESIDENCE_FORM_CODE);
    if (!requirement) return null;
    // An upload that is still running ends first; `uploadResidenceForm` then asks again.
    if (state.residenceForm.isReplacement && ['preparing', 'uploading', 'verifying'].includes(state.uploads[RESIDENCE_FORM_CODE]?.state)) return null;
    state.residenceForm.files = null;
    if (state.residenceForm.isReplacement) return files;
    if (requirement.upload_status === 'finalized' || state.uploads[RESIDENCE_FORM_CODE]) return null;
    return files;
}

function updateDocumentCard(root, state, code) {
    const existing = [...root.querySelectorAll('.application-document-card')]
        .find((card) => card.dataset.documentCode === code);
    const requirement = state.requirements.find((entry) => entry.code === code);
    if (!existing || !requirement || state.step !== 2) {
        renderWizard(root, state);
        return;
    }
    const document = root.ownerDocument;
    const activeElement = document.activeElement;
    const action = activeElement?.closest('.application-document-card') === existing
        ? (activeElement.dataset.action ? `[data-action="${activeElement.dataset.action}"]` : 'input[type="file"]')
        : null;
    const replacement = createWizardDocumentCard(document, requirement, state, { allowUpload: true });
    existing.replaceWith(replacement);
    updateDocumentReadiness(root, state);
    // A button that did its work can be gone; the cursor then stays at its card.
    if (action) (replacement.querySelector(action) || replacement.querySelector('h3')).focus({ preventScroll: true });
}

function hasInFlightUpload(state) {
    return Object.values(state.uploads).some((task) => ['selected', 'preparing', 'uploading', 'verifying'].includes(task?.state));
}

async function handleReturnHome(event, root, state) {
    const link = event.target.closest('[data-action="return-home"]');
    if (!link) return;
    event.preventDefault();
    if (state.homeNavigationPending) return;
    if (hasInFlightUpload(state)) {
        state.errorKey = 'publicHomeNavigationBlocked';
        state._focusError = true;
        renderWizard(root, state);
        return;
    }
    state.homeNavigationPending = true;
    if (state.autosave && ((state.step <= 1 && root.querySelector('#application-step-form')))) scheduleCurrentFields(root, state);
    if (state.autosave && !await state.autosave.flush()) {
        state.homeNavigationPending = false;
        state.errorKey = 'autosaveFailed';
        state._focusError = true;
        renderWizard(root, state);
        return;
    }
    state.navigateHome('/');
}

function updateProgress(root, code, task, state) {
    const card = [...root.querySelectorAll('.application-document-card')]
        .find((entry) => entry.dataset.documentCode === code);
    if (!card) return;
    updateDocumentUploadProgress(card, task, readMessages(root.ownerDocument));
    updateDocumentReadiness(root, state);
}

const SINGLE_FILE_LIMIT_MESSAGES = Object.freeze({
    tr: Object.freeze({
        uploaded: '{label} yalnızca tek dosya kabul ediyor; ilk dosya yüklendi, kalan {count} dosya yüklenmedi.',
        failed: '{label} yalnızca tek dosya kabul ediyor; ilk dosya yüklenemedi ve kalan {count} dosya yüklenmedi.'
    }),
    en: Object.freeze({
        uploaded: '{label} accepts a single file only; the first file was uploaded and the remaining {count} file(s) were not uploaded.',
        failed: '{label} accepts a single file only; the first file failed to upload and the remaining {count} file(s) were not uploaded.'
    }),
    ru: Object.freeze({
        uploaded: 'Поле «{label}» принимает только один файл; первый файл загружен, остальные ({count}) не загружены.',
        failed: 'Поле «{label}» принимает только один файл; первый файл не удалось загрузить, остальные ({count}) не загружены.'
    }),
    tk: Object.freeze({
        uploaded: '«{label}» diňe bir faýl kabul edýär; ilkinji faýl ýüklendi, galan {count} faýl ýüklenmedi.',
        failed: '«{label}» diňe bir faýl kabul edýär; ilkinji faýl ýüklenmedi we galan {count} faýl ýüklenmedi.'
    }),
    ar: Object.freeze({
        uploaded: 'يقبل حقل {label} ملفاً واحداً فقط؛ تم رفع الملف الأول ولم يُرفع {count} ملف/ملفات متبقية.',
        failed: 'يقبل حقل {label} ملفاً واحداً فقط؛ تعذر رفع الملف الأول ولم يُرفع {count} ملف/ملفات متبقية.'
    })
});

function formatSingleFileLimitMessage(locale, label, skippedCount, uploadedFirst) {
    const templateGroup = SINGLE_FILE_LIMIT_MESSAGES[locale] || SINGLE_FILE_LIMIT_MESSAGES.tr;
    const template = uploadedFirst ? templateGroup.uploaded : templateGroup.failed;
    return template.replaceAll('{label}', String(label)).replaceAll('{count}', String(skippedCount));
}

function destroyBulkDocumentDrop(state) {
    if (!state?.bulkDropController) return;
    state.bulkDropController.destroy();
    state.bulkDropController = null;
}

function buildBulkDropRequirements(requirements, messages) {
    return (Array.isArray(requirements) ? requirements : []).map((requirement) => ({
        code: requirement.code,
        label: messages[requirement.label_key] || requirement.label || requirement.code,
        maxByteSize: requirement.max_byte_size,
        acceptedMediaTypes: requirement.accepted_media_types
    }));
}

function isSingleFileOnlyRequirement(requirement) {
    if (!requirement) return false;
    if (requirement.allow_multiple === false || requirement.multiple === false || requirement.max_files === 1) {
        return true;
    }
    const accepted = Array.isArray(requirement.accepted_media_types) ? requirement.accepted_media_types : [];
    return accepted.length > 0 && !accepted.includes('application/pdf');
}

async function handleBulkAssign(root, state, api, code, files, locale, messages) {
    if (state.application?.status !== 'draft' || !Array.isArray(files) || files.length === 0) {
        return { uploadedFiles: [], failedFiles: files || [] };
    }
    const requirement = state.requirements.find((item) => item.code === code);
    if (!requirement || ['preparing', 'uploading', 'verifying'].includes(state.uploads[code]?.state)) {
        return { uploadedFiles: [], failedFiles: files };
    }
    const isSingleOnly = isSingleFileOnlyRequirement(requirement);
    const filesToUpload = isSingleOnly && files.length > 1 ? [files[0]] : files;
    const skippedFiles = isSingleOnly && files.length > 1 ? files.slice(1) : [];
    const hasPdfForImageOnlySlot = Array.isArray(requirement.accepted_media_types)
        && requirement.accepted_media_types.length > 0
        && !requirement.accepted_media_types.includes('application/pdf')
        && filesToUpload.some((file) => file?.type === 'application/pdf');
    if (hasPdfForImageOnlySlot) {
        return {
            uploadedFiles: [],
            failedFiles: files,
            errorMessage: messages.invalidFileType || undefined
        };
    }
    // Photos of the residence form are made smaller while its pages are put together.
    if (code !== RESIDENCE_FORM_CODE && Number.isSafeInteger(requirement.max_byte_size)
        && filesToUpload.some((file) => Number.isSafeInteger(file?.size) && file.size > requirement.max_byte_size)) {
        return {
            uploadedFiles: [],
            failedFiles: files,
            errorMessage: messages.fileTooLarge || undefined
        };
    }
    const task = await uploadRequirementFiles(root, state, api, code, filesToUpload);
    const succeeded = task?.state === 'complete';
    if (skippedFiles.length > 0) {
        const label = messages[requirement.label_key] || requirement.code;
        return {
            uploadedFiles: succeeded ? filesToUpload : [],
            failedFiles: succeeded ? [] : filesToUpload,
            skippedFiles,
            errorMessage: formatSingleFileLimitMessage(locale, label, skippedFiles.length, succeeded)
        };
    }
    return {
        uploadedFiles: succeeded ? filesToUpload : [],
        failedFiles: succeeded ? [] : filesToUpload
    };
}

function createDocumentsStep(document, state) {
    const messages = readMessages(document);
    const form = createWizardForm(document);
    const bulkDropMount = document.createElement('div');
    bulkDropMount.dataset.bulkDocumentDrop = '';
    const allowUpload = state.application?.status === 'draft';
    if (allowUpload) {
        const locale = readActiveLocale(document);
        const pdfJsOption = readPdfJsLoader(state);
        const readFileText = state.readBulkFileText
            || (state.readBulkFileText = createBulkDocumentTextReader({ loadPdfJs: pdfJsOption }));
        const renderThumbnails = state.renderBulkThumbnails
            || (state.renderBulkThumbnails = createBulkDocumentThumbnailReader({ loadPdfJs: pdfJsOption }));
        const openPreview = readPreviewOpener(state);
        state.bulkDropController = mountBulkDocumentDrop(bulkDropMount, {
            requirements: buildBulkDropRequirements(state.requirements, messages),
            closedCodes: listClosedDocumentCodes(state),
            locale,
            readFileText,
            renderThumbnails,
            openPreview,
            onAssign: (code, files) => handleBulkAssign(state.root, state, state.api, code, files, locale, messages)
        });
    }
    const { section: readiness, readiness: status } = renderDocumentReadiness(document, state);
    const continueButton = createContinueButton(document, messages);
    continueButton.disabled = !status.canContinue;
    form.append(bulkDropMount, readiness);
    form.append(createDocumentList(document, state.requirements, state, {
        allowUpload
    }));
    form.append(continueButton);
    return form;
}

/** Documents that need no other file now. One with a failed upload or missing pages stays open. */
function listClosedDocumentCodes(state) {
    const blocked = readBlockedDocuments(state);
    return state.requirements.filter((requirement) => {
        const task = state.uploads[requirement.code];
        if (['selected', 'preparing', 'uploading', 'verifying'].includes(task?.state)) return true;
        return isFinalizedRequirementReady(requirement) && !isUploadInFlight(task) && !blocked[requirement.code];
    }).map(({ code }) => code);
}

function updateDocumentReadiness(root, state) {
    state.bulkDropController?.setClosedCodes(listClosedDocumentCodes(state));
    const current = root.querySelector('[data-document-readiness]');
    if (!current) return;
    const { section, readiness } = renderDocumentReadiness(root.ownerDocument, state);
    current.replaceWith(section);
    const button = root.querySelector('#application-step-form button[type="submit"]');
    if (button) button.disabled = !readiness.canContinue;
}

function readVisibleFields(root, application = {}) {
    const fields = { ...application };
    root.querySelectorAll('[name]').forEach((input) => {
        if (input.type === 'radio') {
            if (input.checked) fields[input.name] = input.value;
            return;
        }
        if (input.name === 'is_under_18') {
            const dateInput = root.querySelector('[name="date_of_birth"]');
            if (dateInput?.value.trim() && !parseDateOfBirthInput(dateInput.value)) {
                fields.is_under_18 = application.is_under_18 ?? null;
                return;
            }
            const derived = deriveUnder18(fields.date_of_birth, fields.residence_application_date);
            fields.is_under_18 = derived !== null ? derived : (input.value === '' ? null : input.value === 'true');
            return;
        }
        if (input.name === 'date_of_birth') {
            const normalizedDate = parseDateOfBirthInput(input.value);
            fields.date_of_birth_input = input.value;
            fields.date_of_birth = normalizedDate || (input.value.trim() ? application.date_of_birth || '' : '');
            if (normalizedDate) {
                fields.is_under_18 = deriveUnder18(normalizedDate, fields.residence_application_date);
            } else if (!input.value.trim()) {
                fields.is_under_18 = null;
            }
            return;
        }
        if (input.name === 'residence_application_date') {
            const normalizedDate = parseDateOfBirthInput(input.value);
            fields[input.name] = normalizedDate || (input.value.trim() ? application[input.name] || '' : '');
            fields.is_under_18 = deriveUnder18(fields.date_of_birth, fields[input.name]);
            return;
        }
        fields[input.name] = input.type === 'checkbox' ? input.checked : input.value;
    });
    // The read-only age field is only on the identity step; elsewhere the saved birth date still decides the answer.
    if (fields.is_under_18 === null || fields.is_under_18 === undefined) {
        const derived = deriveUnder18(fields.date_of_birth, fields.residence_application_date);
        if (derived !== null) fields.is_under_18 = derived;
    }
    return fields;
}

function buildAutosaveValues(fields) {
    const values = {
        student_number: fields.student_number ?? '',
        application_type: fields.application_type ?? 'initial',
        address_evidence_type: fields.address_evidence_type ?? null,
        student_email: fields.student_email ?? '',
        student_phone: fields.student_phone ?? '',
        is_under_18: fields.is_under_18 === true || fields.is_under_18 === 1 ? true
            : (fields.is_under_18 === false || fields.is_under_18 === 0 ? false : null),
        fingerprint_status: fields.fingerprint_status ?? null,
        fingerprint_code: fields.fingerprint_status === 'registered' ? (fields.fingerprint_code ?? '') : null
    };
    // The server empties these answers when the type changes. Sent empty here too, they count as unsaved when the
    // student comes back to "transition" and gives the same answers again.
    const transition = values.application_type === 'transition' ? fields : {};
    values.transition_foreign_id = transition.transition_foreign_id ?? '';
    values.transition_card_serial = transition.transition_card_serial ?? '';
    values.transition_card_number = transition.transition_card_number ?? '';
    values.transition_contact_preference = transition.transition_contact_preference ?? null;
    values.transition_change_province = transition.transition_change_province ?? null;
    values.residence_application_date = fields.residence_application_date ?? '';
    DOCUMENT_ANSWER_FIELDS.forEach((field) => { values[field] = fields[field] || null; });
    RESIDENCE_FIELDS.forEach((field) => { values[field] = fields[field] ?? ''; });
    return values;
}

function createAutosaveValuesFromApplication(application) {
    if (!application) return {};
    return buildAutosaveValues({
        ...application,
        is_under_18: application.is_under_18 === 1 ? true : (application.is_under_18 === 0 ? false : null)
    });
}

/**
 * The server saves a new student number before it looks at the other values. When it then refuses those, the draft would
 * keep the number of another student and a version this page does not know.
 */
async function undoNumberOfRejectedSave(state, api, saveFn, patch, error) {
    const previousNumber = state.application?.student_number;
    if (!patch.student_number || !previousNumber || Object.keys(patch).length < 2
        || !['PASSPORT_IDENTITY_ALREADY_ACTIVE', 'APPLICATION_TYPE_CHANGE_BLOCKED', 'VALIDATION_ERROR'].includes(error.code)) return;
    try {
        let current = await api.readCurrentApplication();
        if (current.student_number !== patch.student_number.trim()) return;
        current = await saveFn({ student_number: previousNumber, lock_version: current.lock_version });
        state.application = { ...state.application, lock_version: current.lock_version };
    } catch {
        // The next save then reports that the application changed.
    }
}

function createAutosave(state, api, root) {
    const save = async (patch) => {
        const prefillLog = state._pendingStepPrefillLog ?? null;
        const payload = {
            ...patch,
            lock_version: state.application?.lock_version,
            ...(prefillLog ? { prefill_log: prefillLog } : {})
        };
        const saveFn = api.autosaveCurrentApplication || api.updateCurrentApplication;
        let application;
        try {
            application = await saveFn(payload);
        } catch (error) {
            await undoNumberOfRejectedSave(state, api, saveFn, patch, error);
            throw error;
        }
        if (prefillLog) {
            state._lastSentPrefillLogJson = JSON.stringify(prefillLog);
            state._onPrefillLogSent?.();
        }
        state.application = { ...state.application, lock_version: application.lock_version };
        return application;
    };
    return createDraftAutosave({
        initialValues: createAutosaveValuesFromApplication(state.application),
        delayMs: 2000,
        save,
        onSaved: (application) => {
            state.application = application;
            state.sessionExpired = false;
            state.autosaveError = null;
        },
        onStatus: (status) => {
            state.saveStatus = state.sessionExpired ? 'session_expired' : status;
            if (status === 'saving' || status === 'saved') clearDuplicateGuidance(root, state);
            const node = root.querySelector('[data-save-status]');
            if (status === 'failed' && state.autosaveDuplicate) {
                if (node) node.hidden = true;
            } else if (node) {
                node.hidden = state.saveStatus === 'idle';
                const messages = readMessages(root.ownerDocument);
                const key = status === 'failed' ? 'autosaveFailed' : `autosave_${status}`;
                node.dataset.i18n = key;
                node.textContent = messages[key] || messages.autosave_saved;
                if (status === 'failed' && !node.querySelector('[data-action="autosave-retry"]')) {
                    node.append(createButton(root.ownerDocument, messages, 'retrySave', 'autosave-retry'));
                }
                if (status !== 'failed') node.querySelector('[data-action="autosave-retry"]')?.remove();
            }
        },
        onError: (error) => {
            state.autosaveError = error;
            const duplicateKey = readDuplicateGuidanceKey(error);
            if (duplicateKey) showDuplicateGuidance(root, state, duplicateKey);
            if (error.code === 'APPLICATION_SESSION_REQUIRED') state.sessionExpired = true;
            if (error.code === 'APPLICATION_UPDATE_CONFLICT') {
                state.errorKey = 'applicationUpdateConflict';
                state._focusError = true;
                renderWizard(root, state);
            }
        }
    });
}

function readActiveLocale(document) {
    const lang = String(document?.documentElement?.lang || '').trim().toLowerCase();
    return SUPPORTED_LOCALES.includes(lang) ? lang : 'tr';
}

function buildWizardPrefillLog(root, state, fields) {
    if (!state.residenceForm?.prefill) return null;
    return buildPrefillLogSummary(
        state.residenceForm.prefill,
        fields,
        readActiveLocale(root.ownerDocument)
    );
}

function createContactDraft(fields, privacyNoticeVersion, prefillLog = null) {
    return {
        student_number: fields.student_number,
        application_type: fields.application_type,
        email: fields.student_email,
        phone: fields.student_phone,
        privacy_notice_version: privacyNoticeVersion,
        ...(prefillLog ? { prefill_log: prefillLog } : {})
    };
}

function scheduleCurrentFields(root, state) {
    if (!state.autosave) return;
    state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
    if (isReplacementPending(state)) return;
    state.autosave.schedule(buildAutosaveValues(state.formValues));
}

const DUPLICATE_GUIDANCE_KEYS = Object.freeze(['applicationAlreadyActive', 'passportIdentityAlreadyActive']);

function readDuplicateGuidanceKey(error) {
    const key = UPLOAD_ERROR_KEYS[error?.code];
    return DUPLICATE_GUIDANCE_KEYS.includes(key) ? key : null;
}

/** Shows duplicate-application guidance instead of a generic save failure, without re-rendering the form. */
function showDuplicateGuidance(root, state, key) {
    state.errorKey = key;
    state.autosaveDuplicate = true;
    const status = root.querySelector('[data-save-status]');
    if (status) status.hidden = true;
    const panel = root.querySelector('.application-wizard');
    if (!panel) return;
    let guidance = panel.querySelector('[data-duplicate-guidance]');
    // The rendered error block already shows this message after Continue; never add a second copy.
    if (!guidance && panel.querySelector(`[role="alert"][data-i18n="${key}"]`)) return;
    if (!guidance) {
        guidance = root.ownerDocument.createElement('p');
        guidance.dataset.duplicateGuidance = 'true';
        guidance.setAttribute('role', 'alert');
        (status || panel.firstElementChild)?.after(guidance);
    }
    const messages = readMessages(root.ownerDocument);
    guidance.dataset.i18n = key;
    guidance.textContent = messages[key] || '';
}

function clearDuplicateGuidance(root, state) {
    if (!state.autosaveDuplicate) return;
    state.autosaveDuplicate = false;
    if (DUPLICATE_GUIDANCE_KEYS.includes(state.errorKey)) state.errorKey = null;
    root.querySelector('[data-duplicate-guidance]')?.remove();
}

function createErrorKey(error, fallback) {
    return UPLOAD_ERROR_KEYS[error.code] || fallback;
}

function readSafeRequestId(requestId) {
    return typeof requestId === 'string' && /^req_[a-f0-9-]{36}$/iu.test(requestId) ? requestId : null;
}

async function refreshRequirements(state, api) {
    const result = await api.readCurrentStudentDocumentRequirements();
    state.requirements = result.requirements;
}

async function persistRequirementSelection(root, state, api) {
    if (!state.application || !state.autosave || isReplacementPending(state)) return;
    if (!await state.autosave.flush()) return;
    try {
        await refreshRequirements(state, api);
    } catch {
        state.errorKey = 'applicationLoadFailed';
    }
}

async function finalizeTask(code, task, state, api, root) {
    task.state = 'verifying';
    updateDocumentCard(root, state, code);
    try {
        await api.finalizeStudentDocumentUpload(task.intentId);
        await refreshRequirements(state, api);
        task.state = 'complete';
        if (task.preparedForm) state.formUpload.commit(task.preparedForm);
        if (code === HEALTH_INSURANCE_CODE && task.file) state.insurancePages.remember(task.file);
        if (code === RESIDENCE_FORM_CODE) {
            state.isFormFileOutdated = false;
            markFormReplacement(root.ownerDocument.defaultView, state.application, false);
        }
        task.file = null;
        task.intentId = null;
        updateDocumentCard(root, state, code);
    } catch (error) {
        if (['UPLOAD_OBJECT_MISSING', 'UPLOAD_INTENT_EXPIRED', 'UPLOAD_INTENT_UNAVAILABLE'].includes(error.code)) {
            task.state = 'failed_upload';
            task.errorKey = createErrorKey(error, 'uploadIntentExpired');
            task.intentId = null;
            return 'unavailable';
        }
        const hasUnknownFinalizeResult = error.code === 'NETWORK_ERROR' || error.status >= 500;
        task.state = hasUnknownFinalizeResult ? 'unknown_finalize_result' : 'failed_finalize';
        task.errorKey = hasUnknownFinalizeResult ? 'finalizeUnknown' : createErrorKey(error, 'finalizeFailed');
        updateDocumentCard(root, state, code);
        return 'failed';
    }
    return 'complete';
}

async function runUploadTask(code, task, state, api, root, { isRetry = false } = {}) {
    if (['preparing', 'uploading', 'verifying'].includes(task.state)) return;
    task.errorKey = null;
    if (task.intentId) {
        const outcome = await finalizeTask(code, task, state, api, root);
        if (outcome !== 'unavailable') {
            updateDocumentCard(root, state, code);
            return;
        }
        if (!task.file) return;
    }
    if (!task.file) {
        task.state = 'failed_upload';
        task.errorKey = 'reselectFile';
        updateDocumentCard(root, state, code);
        return;
    }
    if (!task.noticeKeys) {
        task.noticeKeys = [];
        void attachUploadNotice(code, task, () => {
            // The card already names the missing pages of the form.
            if (code === RESIDENCE_FORM_CODE) task.noticeKeys = task.noticeKeys.filter((key) => key !== 'residenceFormPagesMissing');
            if (state.uploads[code] === task && state.step === 2) updateDocumentCard(root, state, code);
        }, { loadPdfJs: state.loadPdfJs || undefined }).catch(() => {});
    }
    task.state = 'preparing';
    task.progress = 0;
    updateDocumentCard(root, state, code);
    let upload;
    try {
        ({ upload } = await api.createStudentDocumentUploadIntent(code, task.file));
    } catch (error) {
        task.state = 'failed_upload';
        task.errorKey = createErrorKey(error, 'uploadIntentFailed');
        updateDocumentCard(root, state, code);
        return;
    }
    task.intentId = upload.intent_id;
    task.state = 'uploading';
    task.abortController = new AbortController();
    updateDocumentCard(root, state, code);
    try {
        await api.putStudentDocumentDirect(upload, task.file, {
            signal: task.abortController.signal,
            onProgress: (progress) => {
                task.progress = progress;
                updateProgress(root, code, task, state);
            }
        });
    } catch (error) {
        task.state = error.code === 'UPLOAD_CANCELLED' ? 'cancelled' : 'failed_upload';
        task.errorKey = createErrorKey(error, 'r2UploadFailed');
        task.abortController = null;
        updateDocumentCard(root, state, code);
        return;
    }
    task.abortController = null;
    task.state = 'verifying';
    updateDocumentCard(root, state, code);
    const result = await finalizeTask(code, task, state, api, root);
    if (result === 'failed' && isRetry) task.errorKey = createErrorKey({ code: 'NETWORK_ERROR' }, 'finalizeUnknown');
    updateDocumentCard(root, state, code);
}

async function uploadRequirementFiles(root, state, api, code, files) {
    if (state.application?.status !== 'draft') return null;
    if (!files.length) return null;
    const requirement = state.requirements.find((item) => item.code === code);
    if (!requirement) return null;
    if (code === RESIDENCE_FORM_CODE) return uploadResidenceForm(root, state, api, files, 'auto');
    const isSingleAcceptedFile = files.length === 1 && requirement.accepted_media_types.includes(files[0].type);
    const task = { state: isSingleAcceptedFile ? 'selected' : 'preparing', progress: 0, file: null, intentId: null, abortController: null };
    state.uploads[code] = task;
    updateDocumentCard(root, state, code);
    if (isSingleAcceptedFile) {
        task.file = files[0];
    } else {
        task.errorKey = 'multiFilePreparing';
        updateDocumentCard(root, state, code);
        try {
            task.file = await createMultiPageDocumentPdf(files, {
                maxByteSize: requirement.max_byte_size,
                document: root.ownerDocument
            });
            task.state = 'selected';
            task.errorKey = null;
        } catch (error) {
            task.state = 'failed_upload';
            task.errorKey = createErrorKey(error, 'multiFileProcessingFailed');
            updateDocumentCard(root, state, code);
            return task;
        }
    }
    await runUploadTask(code, task, state, api, root);
    return task;
}

/**
 * Puts the pages of the residence form in order and uploads the result.
 * @param {'auto'|'add'|'code-page'} mode See `createResidenceFormUpload().prepare`.
 * @returns {Promise<object|null>} Upload task; null when nothing was started.
 */
async function uploadResidenceForm(root, state, api, files, mode) {
    const code = RESIDENCE_FORM_CODE;
    if (state.application?.status !== 'draft' || !files.length || !state.requirements.some((item) => item.code === code)) return null;
    if (['preparing', 'uploading', 'verifying'].includes(state.uploads[code]?.state)) return null;
    const task = { state: 'preparing', progress: 0, file: null, intentId: null, abortController: null, isComposing: true };
    state.uploads[code] = task;
    updateDocumentCard(root, state, code);
    let prepared;
    try {
        // The pages of two different forms never become one document.
        prepared = await state.formUpload.prepare(files, state.isFormFileOutdated ? 'replace' : mode);
    } catch (error) {
        task.isComposing = false;
        task.state = 'failed_upload';
        task.errorKey = error.isShown ? null : createErrorKey(error, 'multiFileProcessingFailed');
        updateDocumentCard(root, state, code);
        return task;
    }
    task.isComposing = false;
    task.state = 'selected';
    task.file = prepared.file;
    task.preparedForm = prepared;
    await runUploadTask(code, task, state, api, root);
    const nextFiles = takeResidenceFormForUpload(state);
    return nextFiles ? uploadResidenceForm(root, state, api, nextFiles, 'auto') : task;
}

/** One picture or PDF of page 1, the page with the handwritten code. */
function pickCodePage(root, state, api) {
    const document = root.ownerDocument;
    document.querySelector('input[data-form-code-page]')?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/jpeg,image/png,image/webp,application/pdf';
    input.hidden = true;
    input.dataset.formCodePage = 'true';
    input.addEventListener('change', () => {
        const files = Array.from(input.files || []);
        input.remove();
        void uploadResidenceForm(root, state, api, files, 'code-page');
    });
    // Outside the wizard, because a card can be redrawn while the student is choosing.
    document.body.append(input);
    input.click();
}

async function handleFileSelection(root, state, api, input) {
    if (state.application?.status !== 'draft') return;
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const code = input.dataset.documentCode;
    input.value = '';
    await uploadRequirementFiles(root, state, api, code, files);
}

async function handleDelete(root, state, api, code) {
    if (state.application?.status !== 'draft') return;
    state.deleting[code] = true;
    updateDocumentCard(root, state, code);
    try {
        await api.deleteStudentDocument(code);
        if (code === RESIDENCE_FORM_CODE) state.formUpload.reset();
        await refreshRequirements(state, api);
        state.errorKey = null;
    } catch (error) {
        state.errorKey = createErrorKey(error, 'deleteFailed');
    } finally {
        state.deleting[code] = false;
        updateDocumentCard(root, state, code);
    }
}

function hasCompleteIdentityFields(application) {
    return RESIDENCE_FIELDS.every((field) => isReviewFieldValid(field, application || {}));
}

function hasCompleteContactFields(application) {
    return ['student_number', 'student_email', 'student_phone', 'application_type']
        .every((field) => isReviewFieldValid(field, application || {}));
}

function resolveResumeStep(application, { storedStep = null, requirements = null } = {}) {
    if (!application) return 0;
    if (['submitted', 'under_review'].includes(application.status)) return STEP_KEYS.length - 1;
    const explicitStep = mapLegacyStepIndex(application.wizard_step ?? application.current_step ?? application.step);
    if (explicitStep !== null) {
        if (explicitStep === 1 && !hasCompleteIdentityFields(application)) return 0;
        return explicitStep;
    }
    if (application.contact_acknowledgement?.accepted_current !== true) return 0;
    if (!hasCompleteIdentityFields(application)) return 0;
    if (application.declaration?.accepted_current === true) return STEP_KEYS.length - 1;
    // Resume past "Durumun" after a reload only when its answers are complete (owner report 2026-12-09: a reload on
    // the documents step went back to step 2). On the live form the visible required fields cover the transition
    // questions; without a form they are checked here.
    if (Number.isInteger(storedStep) && storedStep >= 2
        && hasCompleteContactFields(application)
        && hasCompleteResidenceStepData(application)
        && hasCompleteTransitionFields(application)) {
        if (storedStep >= 3 && Array.isArray(requirements) && calculateDocumentReadiness(requirements).canContinue) {
            return 3;
        }
        if (Array.isArray(requirements)) {
            return 2;
        }
    }
    return 1;
}

async function saveStep(root, state, api) {
    if (state.isAdvancing) return;
    const form = root.querySelector('#application-step-form');
    if (state.step === 0) setContactPhoneValidity(form);
    if (form && isPrefillStep(state)) {
        const invalidNames = listInvalidContactFields(form);
        if (invalidNames.length) {
            showMissingFields(form, invalidNames, readActiveLocale(root.ownerDocument));
            return;
        }
    }
    if (form && !form.reportValidity()) return;
    const fields = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
    if (state.step === 0 && !canContinueContactStep(form)) return;
    if (state.step === 2 && !calculateDocumentReadiness(state.requirements, state.uploads, state.deleting, readBlockedDocuments(state)).canContinue) {
        state.errorKey = 'documentContinueBlocked';
        state._focusError = true;
        renderWizard(root, state);
        return;
    }
    state.formValues = fields;
    state.errorKey = null;
    state.errorRequestId = null;
    state.isAdvancing = true;
    const hideStepWait = scheduleStepWaitOverlay(root.ownerDocument, readActiveLocale(root.ownerDocument));
    let failureStage = 'application_save';
    let referenceNotice = null;
    try {
        let justCreatedDraft = false;
        if (state.step === 0 && !state.application) {
            failureStage = 'draft_creation';
            const draftPrefillLog = buildWizardPrefillLog(root, state, fields);
            state.application = await api.createApplicationDraft(
                createContactDraft(fields, state.privacyNotice?.version, draftPrefillLog)
            );
            if (draftPrefillLog) state._lastSentPrefillLogJson = JSON.stringify(draftPrefillLog);
            justCreatedDraft = true;
            clearContactDraftFields(root.ownerDocument.defaultView);
            removeNewApplicationParameter(root.ownerDocument.defaultView);
            state.saveStatus = 'saved';
            state.autosave = createAutosave(state, api, root);
        } else if (state.application && state.step <= 1) {
            failureStage = 'autosave';
            state.autosaveError = null;
            const stepPrefillLog = buildWizardPrefillLog(root, state, fields);
            let sentPrefillLogInFlush = false;
            state._pendingStepPrefillLog = stepPrefillLog;
            state._onPrefillLogSent = () => { sentPrefillLogInFlush = true; };
            try {
                state.autosave.schedule(buildAutosaveValues(fields));
                if (!await state.autosave.flush()) {
                    throw state.autosaveError || Object.assign(new Error('Autosave failed.'), { code: 'AUTOSAVE_FAILED' });
                }
            } finally {
                state._pendingStepPrefillLog = null;
                state._onPrefillLogSent = null;
            }
            if (stepPrefillLog && !sentPrefillLogInFlush) {
                const serializedLog = JSON.stringify(stepPrefillLog);
                if (serializedLog !== state._lastSentPrefillLogJson) {
                    const saveFn = api.autosaveCurrentApplication || api.updateCurrentApplication;
                    if (typeof saveFn === 'function') {
                        try {
                            const updated = await saveFn({
                                lock_version: state.application.lock_version,
                                prefill_log: stepPrefillLog
                            });
                            if (Number.isSafeInteger(updated?.lock_version)) {
                                state.application = { ...state.application, lock_version: updated.lock_version };
                            }
                            state._lastSentPrefillLogJson = serializedLog;
                        } catch {
                            // Best-effort telemetry sync must not block step navigation.
                        }
                    }
                }
            }
            if (isReplacementPending(state)) {
                state.residenceForm.isSaved = true;
                state.isFormFileOutdated = true;
                markFormReplacement(root.ownerDocument.defaultView, state.application, true);
            }
        }
        if (state.step === 0 && !state.application.contact_acknowledgement?.accepted_current) {
            failureStage = 'contact_acknowledgement';
            const version = state.application.contact_acknowledgement?.current_version;
            if (!version) throw Object.assign(new Error('Contact acknowledgement version is unavailable.'), { code: 'CONTACT_ACKNOWLEDGEMENT_VERSION_CONFLICT' });
            state.application = await api.acceptCurrentContactAcknowledgement(version, readActiveLocale(root.ownerDocument));
            if (!state.application.contact_acknowledgement?.accepted_current) {
                throw Object.assign(new Error('Contact acknowledgement was not confirmed.'), { code: 'CONTACT_ACKNOWLEDGEMENT_REQUIRED' });
            }
            if (justCreatedDraft) {
                state.autosave?.dispose?.();
                state.autosave = createAutosave(state, api, root);
            }
        }
        if (state.step === 0 && justCreatedDraft && typeof (api.autosaveCurrentApplication || api.updateCurrentApplication) === 'function') {
            failureStage = 'autosave';
            state.autosaveError = null;
            state.autosave.schedule(buildAutosaveValues(fields));
            if (!await state.autosave.flush()) {
                throw state.autosaveError || Object.assign(new Error('Autosave failed.'), { code: 'AUTOSAVE_FAILED' });
            }
        }
        if (state.step === 1 && !canContinueResidenceStep(form, { ...state.application, ...fields })) {
            state.errorKey = null;
            return;
        }
        if (state.step === 0 || state.step === 1 || state.step === 2) {
            failureStage = 'requirements_refresh';
            await refreshRequirements(state, api);
        }
        if (justCreatedDraft) {
            // Numara bu "Devam et" ile oluştu; Topi öğrenciden numarayı kaydetmesini ister.
            referenceNotice = {
                referenceNumber: state.application.reference_number || state.application.access_credentials?.reference_number || '',
                email: fields.student_email || state.application.student_email || ''
            };
        }
        state.step = Math.min(state.step + 1, STEP_KEYS.length - 1);
        rememberWizardStep(root.ownerDocument.defaultView, state.application, state.step);
        state._animateNextRender = true;
        state.hasUnsubmittedFieldChanges = false;
        state.formValues = null;
        state._focusStepHeading = true;
    } catch (error) {
        const fallbackKey = failureStage === 'requirements_refresh' ? 'applicationLoadFailed'
            : error.code === 'DECLARATION_ACCEPTANCE_REQUIRED' ? 'declarationAcceptanceFailed' : 'applicationSaveFailed';
        state.errorKey = createErrorKey(error, fallbackKey);
        state.errorRequestId = readSafeRequestId(error.requestId);
        if (!state.application && state.step === 0 && !readDuplicateGuidanceKey(error)) state.saveStatus = 'failed';
        if (isReplacementPending(state)) {
            resetAutosave(root, state);
            state.saveStatus = 'unsaved';
        }
        state._focusError = true;
        if (error.code === 'DECLARATION_VERSION_CONFLICT') {
            try {
                state.application = await api.readCurrentApplication();
            } catch {
                state.errorKey = 'applicationLoadFailed';
            }
        }
        if (error.code === 'APPLICATION_PRIVACY_NOTICE_VERSION_CONFLICT'
            || error.code === 'APPLICATION_PRIVACY_NOTICE_UNAVAILABLE') {
            await prepareNewApplicationIntake(root, state, api);
        }
        if (error.code === 'APPLICATION_SESSION_REQUIRED') state.saveStatus = 'session_expired';
    } finally {
        hideStepWait();
        state.isAdvancing = false;
        renderWizard(root, state);
        if (referenceNotice?.referenceNumber) {
            showReferenceNumberNotice(root.ownerDocument, {
                ...referenceNotice,
                locale: readActiveLocale(root.ownerDocument)
            });
        }
    }
}

async function handlePrevious(root, state) {
    if (state.isAdvancing) return;
    if (state.step <= 0) return;
    state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
    if (state.step <= 1 && state.autosave) state.autosave.schedule(buildAutosaveValues(state.formValues));
    state.step -= 1;
    rememberWizardStep(root.ownerDocument.defaultView, state.application, state.step);
    state._animateNextRender = true;
    state.errorKey = null;
    state._focusStepHeading = true;
    renderWizard(root, state);
}

async function handleWizardClick(root, state, api, event) {
    if (event.target?.closest?.('.bulk-drop')) return;
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const code = button.closest('[data-document-code]')?.dataset.documentCode || button.dataset.targetDocument;
    if (button.dataset.action === 'previous') await handlePrevious(root, state);
    if (button.dataset.action === 'focus-document' && code) {
        // The jump of the link itself would stop the scrolling on its way.
        event.preventDefault();
        showIssueTarget(root, { code });
    }
    if (button.dataset.action === 'go-step' && button.dataset.issueKind === 'declaration' && state.step === 3) {
        showIssueTarget(root, { field: 'declaration_accepted' });
        return;
    }
    if (button.dataset.action === 'go-step') {
        state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        const targetStep = mapLegacyStepIndex(button.dataset.step);
        state.step = targetStep === null ? 0 : targetStep;
        rememberWizardStep(root.ownerDocument.defaultView, state.application, state.step);
        state.errorKey = null;
        state._animateNextRender = true;
        state._focusStepHeading = true;
        const { targetField: field, targetDocument } = button.dataset;
        state._focusIssue = field || targetDocument ? { field, code: targetDocument } : null;
        renderWizard(root, state);
    }
    if (button.dataset.action === 'residence-form-show') openResidenceFormPreview(root, state);
    if (button.dataset.action === 'residence-form-restart' && !state.isAdvancing && (isPrefillStep(state) || canReplaceForm(state))) {
        state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        if (state.application) state.errorKey = null;
        state.isIntakeReopened = true;
        state._focusStepHeading = true;
        state._animateNextRender = true;
        renderWizard(root, state);
    }
    if (button.dataset.action === 'use-form-value' && isPrefillStep(state)) {
        state.formValues = readVisibleFields(root, state.formValues || {});
        useFormValue(state.residenceForm.prefill, button.dataset.field, state.formValues);
        state.formValues.is_under_18 = deriveUnder18(state.formValues.date_of_birth, state.formValues.residence_application_date);
        if (!state.application) saveContactDraftFields(root.ownerDocument.defaultView, state.formValues, state.residenceForm.prefill);
        renderWizard(root, state);
        focusFirstPrefillField(root.querySelector('#application-step-form'), [button.dataset.field], { preventScroll: true });
    }
    if (button.dataset.action === 'form-add-pages') await openDocumentComposer(root, state, api, RESIDENCE_FORM_CODE, 'add');
    if (button.dataset.action === 'form-add-code-page') pickCodePage(root, state, api);
    if (button.dataset.action === 'form-pages-retry') state.formUpload.retry();
    if (button.dataset.action === 'submit-application') await submitApplication(root, state, api);
    if (button.dataset.action === 'document-retry' && code) await runUploadTask(code, state.uploads[code], state, api, root, { isRetry: true });
    if (button.dataset.action === 'document-compose' && code) await openDocumentComposer(root, state, api, code);
    if (button.dataset.action === 'document-delete' && code) await handleDelete(root, state, api, code);
    if (button.dataset.action === 'document-cancel' && code) state.uploads[code]?.abortController?.abort();
    if (button.dataset.action === 'autosave-retry' && state.autosave) {
        const saved = await state.autosave.flush();
        state.errorKey = saved ? null : 'autosaveFailed';
        if (!saved) state._focusError = true;
        renderWizard(root, state);
    }
}

async function openDocumentComposer(root, state, api, code, formMode = 'auto') {
    const requirement = state.requirements.find(item => item.code === code);
    if (!requirement || !requirement.accepted_media_types.includes('application/pdf')
        || ['preparing', 'uploading', 'verifying'].includes(state.uploads[code]?.state)) return;
    const messages = readMessages(root.ownerDocument);
    await openRequirementDocumentComposer(root.ownerDocument, requirement, {
        openPdfMergerModal: state.openPdfMergerModal,
        // While pages are added the window names only those, not the whole form.
        messages: formMode === 'add'
            ? { ...messages, documentPagesHelp: readPendingDetail(root.ownerDocument, state, code) || messages.documentPagesHelp } : messages,
        onSaveFile: async (file) => {
            if (code === RESIDENCE_FORM_CODE) return saveComposedResidenceForm(root, state, api, file, formMode);
            const task = { state: 'selected', progress: 0, file, intentId: null, abortController: null };
            state.uploads[code] = task;
            await runUploadTask(code, task, state, api, root);
            if (task.state !== 'complete') {
                throw new Error(messages[task.errorKey] || messages.documentPagesConfirm);
            }
        }
    });
}

async function saveComposedResidenceForm(root, state, api, file, mode) {
    const task = await uploadResidenceForm(root, state, api, [file], mode);
    if (task?.state === 'complete') return;
    const messages = readMessages(root.ownerDocument);
    const shown = root.querySelector(`[data-document-code="${RESIDENCE_FORM_CODE}"] .residence-pages-error`);
    throw new Error(messages[task?.errorKey] || shown?.textContent || messages.documentPagesConfirm);
}

async function submitApplication(root, state, api) {
    if (state.isSubmitting || state.application?.status !== 'draft') return;
    const checkbox = root.querySelector('[name="declaration_accepted"]');
    const isDeclarationChecked = state.application.declaration?.accepted_current === true || checkbox?.checked === true;
    const readiness = getReviewReadiness(state.application, state.requirements, state.uploads, state.deleting, readBlockedDocuments(state));
    const blockingIssues = readiness.issues.filter((issue) => issue.kind !== 'declaration');
    if (blockingIssues.length > 0 || !isDeclarationChecked) return;
    state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
    state.isSubmitting = true;
    state.errorKey = null;
    state.errorRequestId = null;
    renderWizard(root, state);
    let submitted = false;
    try {
        if (!state.application.declaration?.accepted_current) {
            const version = state.application.declaration?.current_version;
            if (!version) {
                throw Object.assign(new Error('Declaration acceptance is required.'), { code: 'DECLARATION_ACCEPTANCE_REQUIRED' });
            }
            state.application = await api.acceptCurrentApplicationDeclaration(version);
        }
        const submitValues = { ...(state.application || {}), ...(state.formValues || {}) };
        const submitPrefillLog = buildWizardPrefillLog(root, state, submitValues);
        state.application = submitPrefillLog
            ? await api.submitCurrentApplication(submitPrefillLog)
            : await api.submitCurrentApplication();
        submitted = state.application?.status !== 'draft';
        if (submitted) acknowledgePrivacyNotice(root.ownerDocument.defaultView);
        clearContactDraftFields(root.ownerDocument.defaultView);
        clearStoredWizardStep(root.ownerDocument.defaultView, state.application);
        state.formValues = null;
        state.errorKey = null;
        state._focusSubmissionConfirmation = true;
    } catch (error) {
        const fallbackKey = error.code === 'DECLARATION_ACCEPTANCE_REQUIRED'
            ? 'declarationAcceptanceFailed' : 'applicationSubmitFailed';
        state.errorKey = createErrorKey(error, fallbackKey);
        state.errorRequestId = readSafeRequestId(error.requestId);
        state._focusError = true;
        if (error.code === 'DECLARATION_VERSION_CONFLICT') {
            try {
                state.application = await api.readCurrentApplication();
                state.formValues = null;
            } catch {
                state.errorKey = 'applicationLoadFailed';
            }
        }
        if (error.code === 'APPLICATION_SESSION_REQUIRED') state.saveStatus = 'session_expired';
    } finally {
        state.isSubmitting = false;
        renderWizard(root, state);
        // The completion page rendered above stays behind the short window opened here.
        if (submitted) {
            root.ownerDocument.defaultView?.scrollTo?.({ top: 0, behavior: 'smooth' });
            openSubmittedPopup(root, state);
        }
    }
}

function handleWizardInput(root, state, api, event) {
    const target = event?.target;
    if (state.intakeView || target?.closest?.('.bulk-drop')) return;
    if (target?.name === 'passport_number' && state.errorKey === 'passportIdentityAlreadyActive') {
        state.errorKey = null;
        root.querySelector('[role="alert"][data-i18n="passportIdentityAlreadyActive"]')?.remove();
    }
    if (target instanceof root.ownerDocument.defaultView.HTMLInputElement
        && ['date_of_birth', 'residence_application_date'].includes(target.name)) {
        applyDateInputMask(target);
    }
    state.hasUnsubmittedFieldChanges = true;
    if (state.step === 0) {
        const messages = readMessages(root.ownerDocument);
        updateDateOfBirthValidity(root.querySelector('[name="date_of_birth"]'), messages);
        state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        syncUnder18Field(root, state.formValues);
        if (state.application && state.autosave) scheduleCurrentFields(root, state);
        if (isReplacementPending(state)) syncPrefillUi(root, state);
        if (!state.application) {
            // Sunucu taslağı yalnızca Devam et düğmesine basıldığında oluşturulur; öncesinde alanlar tarayıcıda tutulur.
            syncPrefillUi(root, state);
            saveContactDraftFields(root.ownerDocument.defaultView, state.formValues, state.residenceForm?.prefill);
            if (state.saveStatus !== 'idle') {
                state.saveStatus = 'idle';
                updateSaveStatus(root, state);
            }
        }
        updateContactContinueButton(root);
        return;
    }
    if (state.step === 1) {
        const messages = readMessages(root.ownerDocument);
        const residenceDateInput = root.querySelector('[name="residence_application_date"]');
        if (residenceDateInput) updatePolicyDateValidity(residenceDateInput, messages);
        const currentFields = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        const ageAnswer = deriveUnder18(currentFields.date_of_birth, currentFields.residence_application_date);
        currentFields.is_under_18 = ageAnswer;
        const ageField = root.querySelector('[name="is_under_18"]');
        if (ageField) ageField.value = ageAnswer === null ? '' : String(ageAnswer);
        state.formValues = currentFields;
        syncFingerprintCodeBadge(root, state);
        if (state.application && state.autosave) scheduleCurrentFields(root, state);
        const isResidenceDateNowValid = !requiresResidenceApplicationDate(parseDateOfBirthInput(currentFields.date_of_birth))
            || Boolean(parseDateOfBirthInput(currentFields.residence_application_date)
                && parseDateOfBirthInput(currentFields.residence_application_date) <= readIstanbulDate());
        const firstNextFieldSelector = currentFields.application_type === 'transition'
            ? '[name="transition_foreign_id"]' : '[name="address_evidence_type"]';
        const shouldRevealOnInput = (target?.name === 'residence_application_date'
                && Boolean(root.querySelector(firstNextFieldSelector)) !== isResidenceDateNowValid)
            || (['transition_foreign_id', 'transition_card_serial', 'transition_card_number'].includes(target?.name)
                && Boolean(root.querySelector('[name="transition_change_province"]')) !== isTransitionCardInfoAnswered(currentFields));
        if (shouldRevealOnInput) {
            renderWizard(root, state);
            return;
        }
        updateResidenceContinueButton(root, currentFields);
        return;
    }
    if (state.step === 3) {
        const checkbox = root.querySelector('[name="declaration_accepted"]');
        state.formValues = { ...(state.formValues || {}), declaration_accepted: checkbox?.checked === true };
        updateReviewReadinessUi(root, state);
    }
}

function handleWizardChange(root, state, api, event) {
    const input = event.target;
    if (state.intakeView || input?.closest?.('.bulk-drop')) return;
    if (input instanceof root.ownerDocument.defaultView.HTMLInputElement && input.type === 'file') {
        void handleFileSelection(root, state, api, input);
        return;
    }
    if (input.name === 'fingerprint_status') {
        state.hasUnsubmittedFieldChanges = true;
        scheduleCurrentFields(root, state);
        const fields = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        fields.fingerprint_code = fields.fingerprint_status === 'registered' ? fields.fingerprint_code || null : null;
        state.formValues = fields;
        state.errorKey = null;
        renderWizard(root, state);
        return;
    }
    if (input.name === 'date_of_birth') {
        const birthDate = parseDateOfBirthInput(input.value);
        if (birthDate) input.value = formatDateOfBirthInput(birthDate);
    }
    if (input.name === 'residence_application_date') {
        const dateValue = parseDateOfBirthInput(input.value);
        if (dateValue) input.value = formatDateOfBirthInput(dateValue);
    }
    handleWizardInput(root, state, api, event);
    if (['application_type', 'address_evidence_type', 'date_of_birth', 'residence_application_date',
        'transition_change_province', 'transition_contact_preference',
        ...DOCUMENT_ANSWER_FIELDS].includes(input.name)) {
        state.errorKey = null;
        if (state.step === 1 || input.name === 'application_type') {
            renderWizard(root, state);
        }
        if (['application_type', 'address_evidence_type', 'date_of_birth', 'residence_application_date',
            ...DOCUMENT_ANSWER_FIELDS].includes(input.name)) {
            void persistRequirementSelection(root, state, api);
        }
    }
}

/** A visit starts blank; a reload of the same page keeps what the student had typed there. */
function openBlankApplication(view, state) {
    state.formValues = {};
    if (isPageReload(view)) restoreContactDraft(view, state);
    else clearContactDraftFields(view);
}

/**
 * Starts or resumes the public application wizard through the current owner session.
 * @param {HTMLElement} root Wizard mount element.
 * @param {object} api Application API functions, overridable in tests.
 * @param {object} [options]
 * @param {boolean} [options.startNewApplication] Opens a blank application even when another one exists.
 * @param {boolean} [options.skipResidenceFormIntake] Tests only: opens step 1 at once, without the mandatory form upload.
 * @param {object} [options.residenceFormIntake] Tests only: see `createResidenceFormIntakeSession`.
 * @returns {Promise<object>} Live wizard state.
 * @throws {TypeError} When the wizard mount element is missing.
 */
export async function initializeApplicationWizard(root, api, options = {}) {
    if (!root || !root.ownerDocument) throw new TypeError('An application wizard root is required.');
    const state = {
        application: null,
        requirements: [],
        step: 0,
        errorKey: null,
        errorRequestId: null,
        autosaveError: null,
        saveStatus: 'idle',
        isAdvancing: false,
        isSubmitting: false,
        formValues: null,
        isNewApplicationIntake: false,
        privacyNotice: null,
        privacyNoticeAvailable: false,
        hasUnsubmittedFieldChanges: false,
        uploads: {},
        deleting: {},
        skipResidenceFormIntake: options.skipResidenceFormIntake === true,
        intakeOptions: options.residenceFormIntake,
        intakeSession: null,
        intakeView: null,
        isIntakeReopened: false,
        isFormFileOutdated: false,
        residenceForm: null,
        formPreview: null,
        _focusPrefill: false,
        _focusIssue: null,
        _animateNextRender: true,
        _isFirstRender: true,
        navigateHome: (path) => root.ownerDocument.defaultView.location.assign(path),
        navigateToTracking: typeof api.navigateToTracking === 'function'
            ? api.navigateToTracking
            : (path) => root.ownerDocument.defaultView.location.assign(path),
        homeTransitionDelayMs: Number.isFinite(options.homeTransitionDelayMs) ? options.homeTransitionDelayMs : 450,
        openPdfMergerModal: options.openPdfMergerModal,
        bulkDropController: null,
        readBulkFileText: typeof options.readFileText === 'function' ? options.readFileText : null,
        loadPdfJs: typeof options.loadPdfJs === 'function' ? options.loadPdfJs : null,
        api
    };
    state.formUpload = createFormUploadState(root, state);
    state.insurancePages = createHealthInsurancePages({
        loadPdfJs: readPdfJsLoader(state),
        readRevision: () => {
            const requirement = state.requirements.find(({ code }) => code === HEALTH_INSURANCE_CODE);
            // Staff already looked at an approved one.
            return requirement && isFinalizedRequirementReady(requirement) && requirement.revision_status !== 'approved'
                && requirement.review_status !== 'approved' ? String(requirement.revision_number) : null;
        },
        onChange: () => { if (state.step === 3) updateReviewReadinessUi(root, state); }
    });
    const guardUnsavedNavigation = (event) => {
        if (!['unsaved', 'saving', 'failed'].includes(state.saveStatus)) return;
        event.preventDefault();
        event.returnValue = '';
    };
    root.ownerDocument.defaultView.addEventListener('beforeunload', guardUnsavedNavigation);
    root.addEventListener('submit', (event) => {
        if (event.target.id !== 'application-step-form') return;
        event.preventDefault();
        void saveStep(root, state, api);
    });
    root.addEventListener('input', (event) => handleWizardInput(root, state, api, event));
    root.addEventListener('change', (event) => handleWizardChange(root, state, api, event));
    root.addEventListener('click', (event) => { void handleWizardClick(root, state, api, event); });
    root.ownerDocument.addEventListener('public:locale-changed', () => {
        const active = root.ownerDocument.activeElement;
        const activeName = root.contains(active) ? active.name : null;
        const selection = activeName && Number.isInteger(active.selectionStart)
            ? { start: active.selectionStart, end: active.selectionEnd } : null;
        if (state.hasUnsubmittedFieldChanges && (state.step === 0 || state.step === 1 || state.step === 3)) {
            state.formValues = readVisibleFields(root, { ...(state.application || {}), ...(state.formValues || {}) });
        }
        renderWizard(root, state);
        if (activeName) {
            const replacement = [...root.querySelectorAll('[name]')].find((element) => element.name === activeName);
            replacement?.focus({ preventScroll: true });
            if (selection && replacement?.setSelectionRange) replacement.setSelectionRange(selection.start, selection.end);
        }
    });
    root.ownerDocument.addEventListener('click', (event) => { void handleReturnHome(event, root, state); });
    if (options.startNewApplication === true) {
        openBlankApplication(root.ownerDocument.defaultView, state);
        await prepareNewApplicationIntake(root, state, api);
        return state;
    }
    try {
        state.application = await api.readCurrentApplication();
        state.saveStatus = 'saved';
        if (state.application.status === 'resubmission_required') {
            state.redirectingToTracking = true;
            state.navigateToTracking('/basvurum/');
            renderWizard(root, state);
            return state;
        }
        if (state.application.status !== 'draft') {
            // A submitted application is finished: "Start application" always opens a blank contact form.
            clearStoredWizardStep(root.ownerDocument.defaultView, state.application);
            state.application = null;
            state.saveStatus = 'idle';
            openBlankApplication(root.ownerDocument.defaultView, state);
            state.step = 0;
            await prepareNewApplicationIntake(root, state, api);
            return state;
        }
        clearContactDraftFields(root.ownerDocument.defaultView);
        const storedStep = readStoredWizardStep(root.ownerDocument.defaultView, state.application);
        state.step = resolveResumeStep(state.application, { storedStep, requirements: null });
        state.autosave = createAutosave(state, api, root);
        await refreshRequirements(state, api);
        restoreFormReplacement(root.ownerDocument.defaultView, state);
        state.step = resolveResumeStep(state.application, { storedStep, requirements: state.requirements });
        rememberWizardStep(root.ownerDocument.defaultView, state.application, state.step);
    } catch (error) {
        state.errorKey = error.code === 'APPLICATION_SESSION_REQUIRED' ? null : 'applicationLoadFailed';
        if (!state.application) {
            state.isNewApplicationIntake = true;
            restoreContactDraft(root.ownerDocument.defaultView, state);
            await prepareNewApplicationIntake(root, state, api);
            return state;
        }
    }
    renderWizard(root, state);
    return state;
}
