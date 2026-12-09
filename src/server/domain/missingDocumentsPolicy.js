import {
    MISSING_DOCUMENT_LANGUAGES,
    getRequirementDocumentLabels,
    resolveDocumentLabelForLanguage
} from '../../shared/missingDocumentMessage.js';
import { ApiError } from './errors.js';
import { isValidIsoCalendarDate } from './yoksisAuditPolicy.js';

export const MISSING_DOCUMENT_RECORD_KINDS = Object.freeze(['online', 'physical']);
export const MISSING_DOCUMENT_SOURCES = Object.freeze(['goc', 'requirement', 'other']);
export const MAX_DOCUMENTS_PER_MESSAGE = 25;
export const MAX_DOCUMENT_LABEL_LENGTH = 255;
export const MAX_OTHER_TEXT_LENGTH = 500;
export const MAX_RECORD_ID_LENGTH = 64;
export const RECENTLY_SENT_WINDOW_MS = 24 * 60 * 60 * 1000;

const RECORD_KIND_SET = new Set(MISSING_DOCUMENT_RECORD_KINDS);
const SOURCE_SET = new Set(MISSING_DOCUMENT_SOURCES);
const LANGUAGE_SET = new Set(MISSING_DOCUMENT_LANGUAGES);
const INELIGIBLE_ONLINE_STATUSES = new Set(['draft', 'completed', 'cancelled', 'rejected']);
const INELIGIBLE_PHYSICAL_STATUSES = new Set(['completed', 'rejected']);
const STUDENT_HIDDEN_STATUSES = new Set(['draft', 'completed', 'cancelled', 'rejected', 'closed']);

const SEND_BODY_ALLOWED_KEYS = Object.freeze(['recordKind', 'recordId', 'language', 'documents', 'otherText', 'deadline']);
const RECEIVE_BODY_ALLOWED_KEYS = Object.freeze(['recordKind', 'recordId']);
const DOCUMENT_ITEM_ALLOWED_KEYS = Object.freeze(['source', 'code', 'label']);

const DISALLOWED_ID_CHAR_PATTERN = /[\u0000-\u001F\u007F-\u009F\s]/u;
// Rejects all C0/C1 control characters except newline (\n).
const DISALLOWED_TEXT_CONTROL_PATTERN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/u;
const REQUIREMENT_CODE_PATTERN = /^[a-z0-9_]{1,64}$/;

function isPlainObject(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function requireOnlyKeys(body, allowedKeys) {
    if (!isPlainObject(body) || Object.keys(body).some((key) => !allowedKeys.includes(key))) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'İşlem alanlarını kontrol edip tekrar deneyin.');
    }
}

/**
 * Validates record kind (`online` or `physical`).
 * @param {unknown} value Candidate record kind.
 * @returns {'online'|'physical'} Validated record kind.
 */
export function validateMissingDocumentRecordKind(value) {
    if (typeof value !== 'string' || !RECORD_KIND_SET.has(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Kayıt türü yalnızca online veya physical olabilir.');
    }
    return value;
}

/**
 * Validates record identifier.
 * @param {unknown} value Candidate record ID.
 * @returns {string} Trimmed record ID.
 */
export function validateMissingDocumentRecordId(value) {
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Kayıt kimliği geçersiz.');
    }
    const trimmed = value.trim();
    if (!trimmed || [...trimmed].length > MAX_RECORD_ID_LENGTH || DISALLOWED_ID_CHAR_PATTERN.test(trimmed)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Kayıt kimliği geçersiz.');
    }
    return trimmed;
}

function validateLanguage(value) {
    if (typeof value !== 'string' || !LANGUAGE_SET.has(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Mesaj dili tr, en, ru, tk veya ar olmalıdır.');
    }
    return value;
}

function validateLabelText(value, maxLength, errorMessage) {
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', errorMessage);
    }
    const normalized = value.replace(/\r\n/g, '\n');
    if (DISALLOWED_TEXT_CONTROL_PATTERN.test(normalized)) {
        throw new ApiError(400, 'VALIDATION_ERROR', errorMessage);
    }
    const trimmed = normalized.trim();
    if (!trimmed || trimmed.length > maxLength || [...trimmed].length > maxLength) {
        throw new ApiError(400, 'VALIDATION_ERROR', errorMessage);
    }
    return trimmed;
}

function validateDocumentItem(item) {
    requireOnlyKeys(item, DOCUMENT_ITEM_ALLOWED_KEYS);
    if (typeof item.source !== 'string' || !SOURCE_SET.has(item.source)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Evrak kaynağı geçersiz.');
    }
    let code = null;
    if (item.source === 'requirement') {
        if (typeof item.code !== 'string' || !REQUIREMENT_CODE_PATTERN.test(item.code.trim())) {
            throw new ApiError(400, 'VALIDATION_ERROR', 'Evrak kodu geçersiz.');
        }
        code = item.code.trim();
    } else if (item.code !== undefined && item.code !== null && item.code !== '') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Bu evrak kaynağı için evrak kodu gönderilemez.');
    }

    const knownLabels = code ? getRequirementDocumentLabels(code) : null;
    let label;
    if (item.source === 'requirement' && knownLabels) {
        if (item.label !== undefined && item.label !== null && item.label !== '') {
            validateLabelText(item.label, MAX_DOCUMENT_LABEL_LENGTH, 'Evrak adı geçersiz.');
        }
        // Always persist canonical Turkish label for known requirement codes.
        label = knownLabels.tr;
    } else {
        label = validateLabelText(
            item.label,
            MAX_DOCUMENT_LABEL_LENGTH,
            `Evrak adı 1 ile ${MAX_DOCUMENT_LABEL_LENGTH} karakter arasında olmalıdır.`
        );
    }

    return code ? { source: item.source, code, label } : { source: item.source, label };
}

function validateOptionalOtherText(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Diğer metni geçerli bir yazı olmalıdır.');
    }
    const normalized = value.replace(/\r\n/g, '\n');
    if (DISALLOWED_TEXT_CONTROL_PATTERN.test(normalized)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Diğer metninde geçersiz kontrol karakteri bulunamaz.');
    }
    const trimmed = normalized.trim();
    if (trimmed.length > MAX_OTHER_TEXT_LENGTH || [...trimmed].length > MAX_OTHER_TEXT_LENGTH) {
        throw new ApiError(400, 'VALIDATION_ERROR', `Diğer metni en fazla ${MAX_OTHER_TEXT_LENGTH} karakter olabilir.`);
    }
    return trimmed;
}

function validateOptionalDeadline(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string') {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Son tarih YYYY-AA-GG biçiminde olmalıdır.');
    }
    const trimmed = value.trim();
    if (!isValidIsoCalendarDate(trimmed)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Son tarih geçerli bir takvim günü (YYYY-AA-GG) olmalıdır.');
    }
    return trimmed;
}

/**
 * Validates the `POST /api/staff/missing-documents/messages` JSON body.
 * @param {unknown} body Parsed request body.
 * @returns {{
 *   recordKind: 'online'|'physical',
 *   recordId: string,
 *   language: 'tr'|'en'|'ru'|'tk'|'ar',
 *   documents: Array<{ source: 'goc'|'requirement'|'other', code?: string, label: string }>,
 *   otherText: string,
 *   deadline: string|null
 * }}
 */
export function validateSendMissingDocumentBody(body) {
    requireOnlyKeys(body, SEND_BODY_ALLOWED_KEYS);
    const recordKind = validateMissingDocumentRecordKind(body.recordKind);
    const recordId = validateMissingDocumentRecordId(body.recordId);
    const language = validateLanguage(body.language);
    let rawDocuments = [];
    if (body.documents !== undefined) {
        if (!Array.isArray(body.documents) || body.documents.length > MAX_DOCUMENTS_PER_MESSAGE) {
            throw new ApiError(400, 'VALIDATION_ERROR', `En fazla ${MAX_DOCUMENTS_PER_MESSAGE} evrak seçilebilir.`);
        }
        rawDocuments = body.documents;
    }
    const documents = rawDocuments.map(validateDocumentItem);
    const otherText = validateOptionalOtherText(body.otherText);
    const deadline = validateOptionalDeadline(body.deadline);

    if (documents.length === 0 && !otherText) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'En az bir eksik evrak seçin veya Diğer alanını doldurun.');
    }
    return { recordKind, recordId, language, documents, otherText, deadline };
}

/**
 * Validates the `POST /api/staff/missing-documents/receive` JSON body.
 * @param {unknown} body Parsed request body.
 * @returns {{ recordKind: 'online'|'physical', recordId: string }}
 */
export function validateReceiveMissingDocumentBody(body) {
    requireOnlyKeys(body, RECEIVE_BODY_ALLOWED_KEYS);
    return {
        recordKind: validateMissingDocumentRecordKind(body.recordKind),
        recordId: validateMissingDocumentRecordId(body.recordId)
    };
}

/**
 * Builds the canonical Turkish document list persisted on `missing_document_cases.documents_json`.
 * @param {Array<{ source: string, code?: string, label: string }>} documents Validated documents.
 * @param {string} otherText Validated trimmed otherText.
 * @returns {Array<{ source: string, code?: string, label: string }>}
 */
export function buildCaseDocumentsList(documents, otherText) {
    const list = documents.map((doc) => ({
        source: doc.source,
        ...(doc.code ? { code: doc.code } : {}),
        label: doc.label
    }));
    if (otherText) {
        const alreadyIncluded = list.some((item) => item.source === 'other' && item.label === otherText);
        if (!alreadyIncluded) {
            list.push({ source: 'other', label: otherText });
        }
    }
    return list;
}

/**
 * Resolves the bullet labels in the student's message language.
 * Requirement documents use their localized label; Göç and "other" entries stay in Turkish.
 * @param {Array<{ source: string, code?: string, label: string }>} caseDocuments Canonical case documents.
 * @param {string} language Target message language.
 * @returns {string[]} Bullet labels ready for `buildMissingDocumentMessage`.
 */
export function buildLocalizedBulletLabels(caseDocuments, language) {
    return caseDocuments
        .map((doc) => resolveDocumentLabelForLanguage(doc, language))
        .filter(Boolean);
}

/**
 * Checks whether an online application is eligible to open/update a missing-document case.
 * @param {object|null} record Online application row.
 * @returns {boolean}
 */
export function isOnlineRecordEligibleForMissingDocuments(record) {
    return Boolean(record && !INELIGIBLE_ONLINE_STATUSES.has(record.status));
}

/**
 * Checks whether a physical intake is eligible to open/update a missing-document case.
 * @param {object|null} record Physical intake row.
 * @returns {boolean}
 */
export function isPhysicalRecordEligibleForMissingDocuments(record) {
    return Boolean(
        record
        && !record.deleted_at
        && !record.processing_closed_at
        && record.legacy_status !== 'completed'
        && !INELIGIBLE_PHYSICAL_STATUSES.has(record.status)
    );
}

/**
 * Checks whether a status permits displaying student-visible missing documents.
 * @param {unknown} status Effective record status.
 * @returns {boolean}
 */
export function isStatusVisibleForStudentMissingDocuments(status) {
    return typeof status === 'string' && status.length > 0 && !STUDENT_HIDDEN_STATUSES.has(status);
}

/**
 * Safely parses a stored `documents_json` column into an array of validated-shape entries.
 * @param {unknown} documentsJson Raw JSON string from D1.
 * @returns {Array<{ source?: string, code?: string, label: string }>}
 */
export function parseStoredDocumentsJson(documentsJson) {
    if (typeof documentsJson !== 'string' || !documentsJson.trim()) return [];
    try {
        const parsed = JSON.parse(documentsJson);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((entry) => entry && typeof entry === 'object' && typeof entry.label === 'string' && entry.label.trim())
            .map((entry) => ({
                ...(typeof entry.source === 'string' ? { source: entry.source } : {}),
                ...(typeof entry.code === 'string' && entry.code.trim() ? { code: entry.code.trim() } : {}),
                label: entry.label.trim()
            }));
    } catch {
        return [];
    }
}

/**
 * Converts a stored open case row into the student-safe tracking shape:
 * `{ documents: [{ label, code? }], deadline: string | null }`.
 * Never returns staff identifiers, staff names, notes, phones, or message history.
 * @param {{ documents_json?: string, deadline?: string|null }|null|undefined} caseRow Open case row.
 * @returns {{ documents: Array<{ label: string, code?: string }>, deadline: string|null }|null}
 */
export function toStudentVisibleMissingDocuments(caseRow) {
    if (!caseRow) return null;
    const documents = parseStoredDocumentsJson(caseRow.documents_json).map((entry) => ({
        label: entry.label,
        ...(entry.code ? { code: entry.code } : {})
    }));
    if (documents.length === 0) return null;
    const deadline = typeof caseRow.deadline === 'string' && isValidIsoCalendarDate(caseRow.deadline.trim())
        ? caseRow.deadline.trim()
        : null;
    return { documents, deadline };
}

/**
 * Returns true if the previous message was sent less than 24 hours before `nowMs`.
 * @param {string|null|undefined} latestCreatedAt ISO timestamp of the latest prior message.
 * @param {number} [nowMs=Date.now()] Current time in milliseconds.
 * @returns {boolean}
 */
export function isSentWithinRecentWindow(latestCreatedAt, nowMs = Date.now()) {
    if (typeof latestCreatedAt !== 'string' || !latestCreatedAt.trim()) return false;
    const sentMs = Date.parse(latestCreatedAt);
    if (!Number.isFinite(sentMs)) return false;
    const elapsed = nowMs - sentMs;
    return elapsed >= 0 && elapsed < RECENTLY_SENT_WINDOW_MS;
}
