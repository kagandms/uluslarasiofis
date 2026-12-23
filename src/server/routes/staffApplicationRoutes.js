import { DOCUMENT_ANSWER_FIELDS } from '../../shared/document-conditions.js';
import { searchTokens } from '../../shared/searchFold.js';
import { RISK_LEVELS } from '../../shared/documentPreReviewRules.js';
import { computeMissingDocumentReminder } from '../../shared/missingDocumentReminders.js';
import { compareAcademicTermsDesc, isValidAcademicTerm } from '../../shared/academicTerm.js';
import { ApiError, ApplicationConflictError } from '../domain/errors.js';
import { listApplicationDocumentPolicies } from '../domain/documentPolicy.js';
import { evaluateApplicationTransition, listApplicationStatusTransitions } from '../domain/applicationStateMachine.js';
import {
    EDITABLE_APPLICATION_STATUSES,
    planStaffApplicationFieldChanges,
    validateStaffApplicationFieldEditBody
} from '../domain/staffApplicationFieldEdit.js';
import { requireStaff } from '../auth/staffAuth.js';
import { createD1Repositories } from '../repositories/d1/index.js';
import { readJsonBody } from '../http/requestBody.js';
import { createRepositories, requireMethod, requireSameOrigin } from './shared.js';

const STAFF_ROLES = Object.freeze(['reviewer', 'admin']);
const APPLICATION_STATUS_FILTERS = Object.freeze({
    all: null,
    draft: Object.freeze(['draft']),
    new: Object.freeze(['submitted']),
    under_review: Object.freeze(['under_review']),
    resubmission_required: Object.freeze(['resubmission_required']),
    approved: Object.freeze(['approved_for_processing']),
    migration: Object.freeze(['sent_to_migration', 'migration_approved']),
    migration_missing_documents: Object.freeze(['sent_to_migration']),
    migration_approved: Object.freeze(['migration_approved']),
    completed: Object.freeze(['completed']),
    terminal: Object.freeze(['completed', 'cancelled', 'rejected']),
    cancelled: Object.freeze(['cancelled']),
    rejected: Object.freeze(['rejected'])
});
const MAX_PAGE_SIZE = 100;
const MAX_SEARCH_LENGTH = 120;
const READABLE_REVISION_STATUSES = new Set(['submitted', 'approved', 'resubmission_required']);
// 'unscanned' selects applications with no pre-review level yet; the batch scanner pages through them.
const PRE_REVIEW_FILTER_VALUES = Object.freeze(['all', 'unscanned', ...Object.values(RISK_LEVELS)]);
const PRE_REVIEW_LEVELS = new Set(Object.values(RISK_LEVELS));
const PRE_REVIEW_BODY_KEYS = new Set(['overall_level', 'by_code', 'ocr_pages_used']);
const PRE_REVIEW_CODE_ENTRY_KEYS = new Set(['level', 'flags']);
const PRE_REVIEW_FLAG_KEYS = new Set(['code', 'level', 'message']);
const PRE_REVIEW_CODE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PRE_REVIEW_FLAGS_PER_CODE = 50;
const MAX_PRE_REVIEW_MESSAGE_LENGTH = 500;
const MAX_PRE_REVIEW_OCR_PAGES = 20;
const MAX_PRE_REVIEW_REQUEST_BYTES = 64 * 1024;
const MAX_PRE_REVIEW_SUMMARY_BYTES = 32 * 1024;

function readSearchTerm(value) {
    if (value === undefined) return '';
    if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', 'Arama metnini kontrol edip tekrar deneyin.');
    const searchTerm = value.trim();
    if (searchTerm.length > MAX_SEARCH_LENGTH) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Arama metnini kontrol edip tekrar deneyin.');
    }
    return searchTerm;
}

function readPageNumber(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
    if (value === undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Sayfalama bilgilerini kontrol edip tekrar deneyin.');
    }
    return value;
}

function escapeLikeTerm(value) {
    return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

function readQueueDate(value) {
    if (value === undefined || value === '') return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Tarih filtresini kontrol edip tekrar deneyin.');
    }
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Tarih filtresini kontrol edip tekrar deneyin.');
    }
    return value;
}

function istanbulMidnightUtc(date) {
    return new Date(`${date}T00:00:00+03:00`).toISOString();
}

function nextCalendarDate(date) {
    const [year, month, day] = date.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

function readApplicationQuery(body) {
    const allowedKeys = new Set(['q', 'status', 'page', 'page_size', 'from_date', 'to_date', 'has_note', 'pre_review', 'reminder', 'academic_term']);
    if (Object.keys(body).some((key) => !allowedKeys.has(key))) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Arama ve filtre bilgilerini kontrol edip tekrar deneyin.');
    }
    const statusFilter = body.status ?? 'all';
    if (typeof statusFilter !== 'string' || !Object.hasOwn(APPLICATION_STATUS_FILTERS, statusFilter)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Başvuru durumu filtresini kontrol edip tekrar deneyin.');
    }
    const noteFilter = body.has_note === undefined ? 'all' : body.has_note;
    if (typeof noteFilter !== 'string' || !['all', 'yes', 'no'].includes(noteFilter)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Not filtresini kontrol edip tekrar deneyin.');
    }
    const preReviewFilter = body.pre_review ?? 'all';
    if (typeof preReviewFilter !== 'string' || !PRE_REVIEW_FILTER_VALUES.includes(preReviewFilter)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Ön inceleme filtresini kontrol edip tekrar deneyin.');
    }
    const reminderFilter = body.reminder === undefined ? 'all' : body.reminder;
    if (typeof reminderFilter !== 'string' || !['all', 'due'].includes(reminderFilter)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Hatırlatma filtresini kontrol edip tekrar deneyin.');
    }
    const academicTermFilter = body.academic_term ?? 'all';
    if (academicTermFilter !== 'all' && !isValidAcademicTerm(academicTermFilter)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Akademik dönem filtresini kontrol edip tekrar deneyin.');
    }
    const pageSize = readPageNumber(body.page_size, 25, MAX_PAGE_SIZE);
    const maximumPage = Math.floor(Number.MAX_SAFE_INTEGER / pageSize);
    const fromDate = readQueueDate(body.from_date);
    const toDate = readQueueDate(body.to_date);
    if (fromDate && toDate && fromDate > toDate) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Başlangıç tarihi bitiş tarihinden sonra olamaz.');
    }
    const nowMs = Date.now();
    return {
        searchTerm: readSearchTerm(body.q),
        statuses: APPLICATION_STATUS_FILTERS[statusFilter],
        isDraft: statusFilter === 'draft',
        migrationMissingDocuments: statusFilter === 'migration_missing_documents',
        submittedAtFrom: fromDate ? istanbulMidnightUtc(fromDate) : null,
        submittedAtUntil: toDate ? istanbulMidnightUtc(nextCalendarDate(toDate)) : null,
        hasNote: noteFilter === 'all' ? null : noteFilter,
        preReview: preReviewFilter,
        reminder: reminderFilter,
        academicTerm: academicTermFilter,
        nowMs,
        page: readPageNumber(body.page, 1, maximumPage),
        pageSize
    };
}

function isPlainObject(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function invalidPreReview() {
    return new ApiError(400, 'VALIDATION_ERROR', 'Ön inceleme bilgilerini kontrol edip tekrar deneyin.');
}

function isPreReviewLevel(value) {
    return typeof value === 'string' && PRE_REVIEW_LEVELS.has(value);
}

function isPreReviewCode(value) {
    return typeof value === 'string' && PRE_REVIEW_CODE_PATTERN.test(value);
}

/**
 * Rebuilds one flag from an allowlisted shape. Anything else (extra keys such as student
 * names or passport numbers) is rejected rather than stored.
 */
function readPreReviewFlag(flag) {
    if (!isPlainObject(flag) || Object.keys(flag).some((key) => !PRE_REVIEW_FLAG_KEYS.has(key))) {
        throw invalidPreReview();
    }
    if (!isPreReviewCode(flag.code) || !isPreReviewLevel(flag.level)) throw invalidPreReview();
    if (typeof flag.message !== 'string' || flag.message.trim().length === 0
        || flag.message.length > MAX_PRE_REVIEW_MESSAGE_LENGTH) {
        throw invalidPreReview();
    }
    return { code: flag.code, level: flag.level, message: flag.message };
}

function readPreReviewCodeEntry(entry) {
    if (!isPlainObject(entry) || Object.keys(entry).some((key) => !PRE_REVIEW_CODE_ENTRY_KEYS.has(key))) {
        throw invalidPreReview();
    }
    if (!isPreReviewLevel(entry.level) || !Array.isArray(entry.flags)
        || entry.flags.length > MAX_PRE_REVIEW_FLAGS_PER_CODE) {
        throw invalidPreReview();
    }
    return { level: entry.level, flags: entry.flags.map(readPreReviewFlag) };
}

function readPreReviewByCode(byCode) {
    if (!isPlainObject(byCode)) throw invalidPreReview();
    // Object.fromEntries defines own properties, so a document code such as "__proto__" cannot alter a prototype.
    return Object.fromEntries(Object.entries(byCode).map(([code, entry]) => {
        if (!isPreReviewCode(code)) throw invalidPreReview();
        return [code, readPreReviewCodeEntry(entry)];
    }));
}

function readOcrPagesUsed(value) {
    // The field is optional: absent and null both mean "no OCR pages were used".
    if (value === undefined || value === null) return null;
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_PRE_REVIEW_OCR_PAGES) throw invalidPreReview();
    return value;
}

/**
 * Validates the staff pre-review payload and returns the canonical summary that will be stored.
 * @param {Record<string, unknown>} body Parsed JSON object from the request.
 * @returns {{overall_level: string, by_code: object, ocr_pages_used: number|null}} Allowlisted summary.
 * @throws {ApiError} 400 for shape or value errors; 413 when the canonical summary exceeds its size cap.
 */
function readPreReviewSummaryBody(body) {
    if (Object.keys(body).some((key) => !PRE_REVIEW_BODY_KEYS.has(key))) throw invalidPreReview();
    if (!isPreReviewLevel(body.overall_level)) throw invalidPreReview();
    const summary = {
        overall_level: body.overall_level,
        by_code: readPreReviewByCode(body.by_code),
        ocr_pages_used: readOcrPagesUsed(body.ocr_pages_used)
    };
    if (new TextEncoder().encode(JSON.stringify(summary)).length > MAX_PRE_REVIEW_SUMMARY_BYTES) {
        throw new ApiError(413, 'REQUEST_TOO_LARGE', 'Ön inceleme özeti izin verilen boyutu aşıyor.');
    }
    return summary;
}

/**
 * Parses a stored summary for staff responses. Malformed or non-object JSON yields null instead of an error.
 */
function readStoredPreReviewSummary(summaryJson) {
    if (typeof summaryJson !== 'string' || summaryJson.length === 0) return null;
    try {
        const parsed = JSON.parse(summaryJson);
        return isPlainObject(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function createQueueItemDto(application, nowMs = Date.now()) {
    const missingDocumentOpen = Boolean(application.missing_document_case_id);
    const reminderInfo = missingDocumentOpen
        ? computeMissingDocumentReminder({
            isOpen: true,
            openedAt: application.missing_document_opened_at,
            lastMessageAt: application.missing_document_last_message_at,
            now: nowMs
        })
        : null;
    const missingDocumentReminder = reminderInfo && reminderInfo.dueMark !== null
        ? {
            dueMark: reminderInfo.dueMark,
            daysSince: reminderInfo.daysSince,
            lastMessageAt: application.missing_document_last_message_at
        }
        : null;
    return {
        kind: 'online',
        id: application.id,
        reference_number: application.reference_number ?? null,
        student_number: application.student_number,
        passport_number: application.passport_number ?? null,
        first_name: application.first_name,
        last_name: application.last_name,
        application_type: application.application_route === 'transition' ? 'transition' : application.application_type,
        status: application.status,
        submitted_at: application.submitted_at,
        created_at: application.created_at,
        updated_at: application.updated_at,
        update_reason: application.update_reason ?? null,
        academic_term: application.academic_term ?? null,
        deletion_state: application.deletion_state ?? null,
        search_match_type: application.search_match_type ?? null,
        pre_review_level: application.pre_review_level ?? null,
        pre_review_summary: readStoredPreReviewSummary(application.pre_review_summary_json),
        pre_review_updated_at: application.pre_review_updated_at ?? null,
        missingDocumentOpen,
        missingDocumentReminder,
        studentDocumentUploadedAt: application.student_document_uploaded_at ?? null,
        migration_office: application.status === 'sent_to_migration'
            && application.migration_office_state === 'missing_documents'
            ? {
                state: 'missing_documents',
                deadline: application.migration_office_deadline ?? null,
                note: application.migration_office_note || ''
            }
            : null,
        spreadsheet: application.spreadsheet_state === 'pending_add'
            ? { state: 'pending', action: 'add' }
            : application.spreadsheet_state === 'pending_remove'
                ? { state: 'pending', action: 'remove' }
                : application.spreadsheet_state === 'present'
                    ? { state: 'present', sheetName: application.spreadsheet_sheet_name }
                    : { state: 'absent' }
    };
}

function createApplicationDetailDto(application) {
    const isTransitionApplication = application.application_route === 'transition';
    return {
        id: application.id,
        reference_number: application.reference_number ?? null,
        lock_version: application.lock_version ?? 1,
        student_number: application.student_number,
        status: application.status,
        application_type: application.application_route === 'transition' ? 'transition' : application.application_type,
        created_at: application.created_at,
        updated_at: application.updated_at,
        update_reason: application.update_reason ?? null,
        submitted_at: application.submitted_at,
        academic_term: application.academic_term ?? null,
        first_name: application.first_name,
        last_name: application.last_name,
        email: application.student_email,
        phone: application.student_phone,
        passport_number: application.passport_number,
        nationality: application.nationality,
        date_of_birth: application.date_of_birth,
        residence_application_date: application.residence_application_date ?? null,
        academic_year_start_date: application.academic_year_start_date ?? null,
        transition_foreign_id: isTransitionApplication ? application.transition_foreign_id ?? null : null,
        transition_card_serial: isTransitionApplication ? application.transition_card_serial ?? null : null,
        transition_card_number: isTransitionApplication ? application.transition_card_number ?? null : null,
        transition_contact_preference: isTransitionApplication ? application.transition_contact_preference ?? null : null,
        transition_change_province: isTransitionApplication ? application.transition_change_province ?? null : null,
        is_under_18: application.is_under_18 === null ? null : application.is_under_18 === 1,
        address_evidence_type: application.accommodation_type || application.address_evidence_type || null,
        document_policy_version: application.document_policy_version,
        final_document_policy: application.final_document_policy,
        ...Object.fromEntries(DOCUMENT_ANSWER_FIELDS.map((field) => [field, application[field] ?? null])),
        fingerprint_status: application.fingerprint_status ?? null,
        fingerprint_code: application.fingerprint_code ?? null,
        declaration_version: application.declaration_version ?? null,
        declaration_accepted_at: application.declaration_accepted_at ?? null,
        contact_acknowledgement_accepted_current: application.contact_acknowledgement_accepted_current === 1,
        contact_acknowledgement_accepted_at: application.contact_acknowledgement_accepted_at ?? null,
        pre_review_level: application.pre_review_level ?? null,
        pre_review_summary: readStoredPreReviewSummary(application.pre_review_summary_json),
        pre_review_updated_at: application.pre_review_updated_at ?? null
    };
}

function readSafeFilename(filename) {
    if (typeof filename !== 'string') return null;
    const safeFilename = filename.replace(/[\\/\u0000-\u001F\u007F]/g, '').trim();
    return safeFilename ? safeFilename.slice(0, 255) : null;
}

function createDocumentDetailDtos(application, storedRequirements) {
    const requirementsByCode = new Map(storedRequirements.map((requirement) => [requirement.code, requirement]));
    return listApplicationDocumentPolicies(application).map((policy) => {
        const requirement = requirementsByCode.get(policy.code) || {};
        const hasFinalizedCurrentDocument = READABLE_REVISION_STATUSES.has(requirement.revision_status)
            && requirement.upload_status === 'finalized'
            && requirement.current_cleanup_status === 'none'
            && requirement.upload_intent_status === 'completed'
            && policy.accepted_media_types.includes(requirement.media_type);
        const hasSafeCurrentDocument = hasFinalizedCurrentDocument && requirement.scan_status === 'clean';
        return {
            code: policy.code,
            label_key: policy.label_key,
            required: policy.required,
            access_available: hasSafeCurrentDocument,
            can_approve: hasSafeCurrentDocument && requirement.revision_status === 'submitted'
                && ['pending', 'under_review'].includes(requirement.review_status)
                && ['under_review', 'resubmission_required'].includes(application.status),
            can_unapprove: hasSafeCurrentDocument && requirement.revision_status === 'approved'
                && requirement.review_status === 'approved'
                && ['under_review', 'resubmission_required'].includes(application.status),
            can_request_resubmission: (requirement.revision_number == null
                && (requirement.review_status == null || ['pending', 'under_review'].includes(requirement.review_status))
                || hasFinalizedCurrentDocument
                && ['clean', 'unsafe', 'failed'].includes(requirement.scan_status) && requirement.revision_status === 'submitted'
                && ['pending', 'under_review'].includes(requirement.review_status)
                || hasSafeCurrentDocument && requirement.revision_status === 'approved'
                && requirement.review_status === 'approved')
                && (
                    ['under_review', 'resubmission_required'].includes(application.status)
                    || application.status === 'submitted'
                    && hasFinalizedCurrentDocument
                    && ['unsafe', 'failed'].includes(requirement.scan_status)
                    && requirement.revision_status === 'submitted'
                    && ['pending', 'under_review'].includes(requirement.review_status)
                ),
            revision_number: requirement.revision_number ?? null,
            review_status: requirement.review_status ?? null,
            revision_status: requirement.revision_status ?? null,
            upload_status: requirement.upload_status ?? null,
            scan_status: requirement.scan_status ?? null,
            cleanup_status: requirement.cleanup_status ?? null,
            filename: readSafeFilename(requirement.original_filename),
            ...(requirement.scan_status === 'pending' && typeof requirement.file_id === 'string'
                ? { file_id: requirement.file_id } : {}),
            ...(typeof requirement.student_message === 'string' ? { student_message: requirement.student_message } : {})
        };
    });
}

function readAllowedStatusTransitions(application, requirements, hasOpenMissingDocuments = false) {
    const requirementsByCode = new Map(requirements.map((requirement) => [requirement.code, requirement]));
    const applicableRequirements = listApplicationDocumentPolicies(application)
        .map((policy) => ({ ...requirementsByCode.get(policy.code), is_required: policy.required ? 1 : 0 }));
    const hasResubmissionRequiredDocuments = applicableRequirements.some((requirement) =>
        requirement.review_status === 'resubmission_required' || requirement.revision_status === 'resubmission_required');
    const allRequiredDocumentsApproved = applicableRequirements.filter((requirement) => requirement.is_required === 1)
        .every((requirement) => requirement.review_status === 'approved'
            && requirement.revision_status === 'approved'
            && requirement.upload_status === 'finalized'
            && requirement.scan_status === 'clean'
            && requirement.current_cleanup_status === 'none'
            && requirement.upload_intent_status === 'completed');
    return listApplicationStatusTransitions(application.status).filter((targetStatus) =>
        evaluateApplicationTransition(application.status, targetStatus, {
            hasResubmissionRequiredDocuments, allRequiredDocumentsApproved, hasOpenMissingDocuments
        }).allowed);
}

/**
 * Wire shape of the system-wide Ön Kontrol counter: every count is a number, defaulting to 0.
 * @param {{scanned?: number, total?: number, clean?: number, warning?: number, highRisk?: number}} progress Repository counter.
 * @returns {{scanned: number, total: number, clean: number, warning: number, high_risk: number}} JSON-ready counter.
 */
function serializePreReviewProgress(progress) {
    return {
        scanned: Number(progress?.scanned ?? 0),
        total: Number(progress?.total ?? 0),
        clean: Number(progress?.clean ?? 0),
        warning: Number(progress?.warning ?? 0),
        high_risk: Number(progress?.highRisk ?? 0)
    };
}

/**
 * Returns one staff-filtered, paginated page of non-draft applications.
 * @param {Request} request Same-origin POST request from an authenticated staff member.
 * @param {object} environment Worker bindings containing D1.
 * @returns {Promise<object>} Staff-safe queue items and pagination metadata.
 * @throws {ApiError} When method, origin, session, role, or query data is invalid.
 */
export async function queryStaffApplications(request, environment) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    await requireStaff(request, environment, STAFF_ROLES);
    const query = readApplicationQuery(await readJsonBody(request));
    const offset = (query.page - 1) * query.pageSize;
    const result = await createD1Repositories(environment.DB).applications.queryStaffApplications({
        statuses: query.statuses,
        isDraft: query.isDraft,
        migrationMissingDocuments: query.migrationMissingDocuments,
        submittedAtFrom: query.submittedAtFrom,
        submittedAtUntil: query.submittedAtUntil,
        searchPattern: query.searchTerm ? escapeLikeTerm(query.searchTerm) : null,
        searchNameTokens: query.searchTerm ? searchTokens(query.searchTerm) : [],
        rawSearchTerm: query.searchTerm,
        hasNote: query.hasNote,
        preReview: query.preReview,
        reminder: query.reminder,
        academicTerm: query.academicTerm,
        nowMs: query.nowMs,
        pageSize: query.pageSize,
        offset
    });
    return {
        items: result.items.map((application) => createQueueItemDto(application, query.nowMs)),
        pagination: {
            page: query.page,
            page_size: query.pageSize,
            total_items: result.totalItems,
            total_pages: result.totalItems === 0 ? 0 : Math.ceil(result.totalItems / query.pageSize)
        },
        pre_review_progress: serializePreReviewProgress(result.preReviewProgress),
        term_counts: [...(result.termCounts ?? [])]
            .sort((a, b) => compareAcademicTermsDesc(a.academic_term, b.academic_term))
            .map((entry) => ({ academic_term: entry.academic_term, count: entry.count }))
    };
}

/**
 * Returns one staff-visible application detail and its current policy-based document metadata.
 * @param {Request} request Authenticated staff GET request.
 * @param {object} environment Worker bindings containing D1.
 * @param {string} applicationId Exact application identifier from the route.
 * @returns {Promise<object>} Explicit staff detail DTO with no storage or session capabilities.
 * @throws {ApiError} When method, staff session, or application visibility is invalid.
 */
export async function readStaffApplicationDetail(request, environment, applicationId) {
    requireMethod(request, 'GET');
    await requireStaff(request, environment, STAFF_ROLES);
    const repositories = createD1Repositories(environment.DB);
    const application = await repositories.applications.findById(applicationId);
    if (!application) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    const deletion = await environment.DB.prepare(`SELECT state FROM application_deletions WHERE application_id=?`)
        .bind(applicationId).first();
    if (deletion?.state === 'purge_pending') {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    const [storedRequirements, studentMessages, hasOpenMissingDocuments, updateReason] = await Promise.all([
        repositories.documents.listStudentRequirements(application.id),
        repositories.applicationNotes.listLatestStudentDocumentMessages(application.id),
        repositories.missingDocuments.hasOpenCase('online', application.id),
        repositories.applications.readUpdateReason(application)
    ]);
    const requirementsWithMessages = storedRequirements.map((requirement) => ({
        ...requirement,
        student_message: studentMessages.get(requirement.document_record_id)
    }));
    return {
        application: createApplicationDetailDto({ ...application, update_reason: updateReason }),
        allowed_status_transitions: readAllowedStatusTransitions(application, storedRequirements, hasOpenMissingDocuments),
        documents: createDocumentDetailDtos(application, requirementsWithMessages)
    };
}

const EDITABLE_STATUS_SET = new Set(EDITABLE_APPLICATION_STATUSES);

async function requireEditableStaffApplication(environment, repositories, applicationId) {
    const application = await repositories.applications.findById(applicationId);
    if (!application) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    const deletion = await environment.DB.prepare('SELECT state FROM application_deletions WHERE application_id = ?')
        .bind(applicationId).first();
    if (deletion) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    if (!EDITABLE_STATUS_SET.has(application.status)) {
        throw new ApiError(409, 'APPLICATION_NOT_EDITABLE', 'Bu başvuru şu anki durumunda düzenlenemez.');
    }
    return application;
}

/**
 * Yetkili personelin gönderilmiş bir online başvurudaki öğrenci/başvuran alanlarını düzeltmesini sağlar.
 * @param {Request} request Aynı kökenli, personel oturumlu PATCH isteği.
 * @param {object} environment D1 bağlamını içeren Worker ortamı.
 * @param {string} applicationId Rotadan alınan başvuru kimliği.
 * @param {string} requestId Denetim kaydı için istek izleme kimliği.
 * @returns {Promise<{application: object, changed_fields: string[]}>} Güncellenmiş başvuru DTO'su ve değişen alan listesi.
 * @throws {ApiError} Yöntem, köken, yetki, doğrulama, durum, politika veya eşzamanlılık hatalarında fırlatılır.
 */
export async function updateStaffApplicationFields(request, environment, applicationId, requestId) {
    requireMethod(request, 'PATCH');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const { lockVersion, validatedFields } = validateStaffApplicationFieldEditBody(await readJsonBody(request));
    const repositories = createRepositories(environment);
    const application = await requireEditableStaffApplication(environment, repositories, applicationId);

    if (application.lock_version !== lockVersion) {
        throw new ApiError(
            409,
            'APPLICATION_UPDATE_CONFLICT',
            'Başvuru başka biri tarafından güncellendi. Sayfayı yenileyip tekrar deneyin.'
        );
    }

    const { changedFields, studentNumber, applicationChanges } = planStaffApplicationFieldChanges({
        application,
        validatedFields
    });

    if (changedFields.length === 0) {
        return {
            application: createApplicationDetailDto({
                ...application, update_reason: await repositories.applications.readUpdateReason(application)
            }),
            changed_fields: []
        };
    }

    let updated;
    try {
        updated = await repositories.applications.updateStaffEditableFields({
            applicationId,
            expectedLockVersion: lockVersion,
            expectedStatus: application.status,
            studentNumber,
            applicationChanges,
            changedFields,
            staffId: staff.id,
            now: new Date().toISOString(),
            requestId,
            auditId: crypto.randomUUID()
        });
    } catch (error) {
        if (error instanceof ApplicationConflictError && error.code === 'TERM_ENTITLEMENT_USED') {
            throw new ApiError(409, 'TERM_ENTITLEMENT_USED', 'Bu akademik dönem için başvuru hakkınızı zaten kullandınız.');
        }
        if (error instanceof ApplicationConflictError && error.code === 'STUDENT_NUMBER_IN_USE') {
            throw new ApiError(409, 'STUDENT_NUMBER_IN_USE', 'Bu öğrenci numarası başka bir kayıtta kullanılıyor.');
        }
        throw error;
    }

    if (!updated) {
        await requireEditableStaffApplication(environment, repositories, applicationId);
        throw new ApiError(
            409,
            'APPLICATION_UPDATE_CONFLICT',
            'Başvuru başka biri tarafından güncellendi. Sayfayı yenileyip tekrar deneyin.'
        );
    }

    return {
        application: createApplicationDetailDto({ ...updated, update_reason: 'details_corrected' }),
        changed_fields: changedFields
    };
}

/**
 * Saves the staff-side document pre-review summary for one application. The summary is derived
 * data only: it is never returned to students and it does not change the application status.
 * @param {object} options Request context.
 * @param {Request} options.request Same-origin POST request from an authenticated reviewer or admin.
 * @param {object} options.environment Worker bindings containing D1.
 * @param {string} options.applicationId Application identifier from the route.
 * @returns {Promise<{ok: true, pre_review_level: string, pre_review_summary: object, pre_review_updated_at: string}>} Stored summary.
 * @throws {ApiError} 405, 403, 401, 400 (invalid payload), 413 (oversized), or 404 (missing or deleted application).
 */
export async function saveStaffApplicationPreReview({ request, environment, applicationId }) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    await requireStaff(request, environment, STAFF_ROLES);
    const summary = readPreReviewSummaryBody(await readJsonBody(request, MAX_PRE_REVIEW_REQUEST_BYTES));
    const summaryJson = JSON.stringify(summary);
    const repositories = createD1Repositories(environment.DB);
    const application = await repositories.applications.findById(applicationId);
    if (!application) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    const deletion = await environment.DB.prepare('SELECT state FROM application_deletions WHERE application_id = ?')
        .bind(applicationId).first();
    if (deletion) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    const saved = await repositories.applications.savePreReview({
        applicationId,
        level: summary.overall_level,
        summaryJson,
        updatedAt: new Date().toISOString()
    });
    if (!saved) {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
    return {
        ok: true,
        pre_review_level: saved.pre_review_level,
        pre_review_summary: readStoredPreReviewSummary(saved.pre_review_summary_json),
        pre_review_updated_at: saved.pre_review_updated_at
    };
}
