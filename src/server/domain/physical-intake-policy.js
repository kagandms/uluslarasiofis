import { PHYSICAL_STATUS_LABELS } from '../../config/physical-statuses.js';
import { ApiError } from './errors.js';
import { MAX_PHYSICAL_PDF_BYTES } from '../../config/physical-document-limits.js';
import { deriveAcademicTermFromDate, isValidAcademicTerm } from '../../shared/academicTerm.js';

export const TERM_ENTITLEMENT_USED_CODE = 'TERM_ENTITLEMENT_USED';
export const TERM_ENTITLEMENT_USED_MESSAGE = 'Bu akademik dönem için başvuru hakkınızı zaten kullandınız.';

/**
 * SQL predicate for an open physical intake. migration_approved is closed, so it does not block a new-term intake.
 * Unqualified column names: use it on a plain `FROM physical_intakes` query.
 */
export const OPEN_PHYSICAL_INTAKE_SQL = `deleted_at IS NULL AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed'
    AND status NOT IN ('migration_approved','completed','rejected')`;

/** @returns {ApiError} 409 for a student who already used this academic term's entitlement. */
export function createTermEntitlementUsedError() {
    return new ApiError(409, TERM_ENTITLEMENT_USED_CODE, TERM_ENTITLEMENT_USED_MESSAGE);
}

/** @param {unknown} error Database error. @returns {boolean} True for the one-intake-per-student-term unique index. */
export function isTermEntitlementConflict(error) {
    return /physical_intakes_one_per_student_term|UNIQUE constraint failed:[^\n]*academic_term/.test(String(error?.message));
}

/**
 * Picks the term for a new physical intake: a valid explicit override, otherwise the term of `now`.
 * @param {string} now ISO timestamp of the request. @param {unknown} [explicit] Optional staff-chosen term.
 * @returns {string|null} Term code, or null when `now` is outside the supported range.
 */
export function resolvePhysicalAcademicTerm(now, explicit) {
    return isValidAcademicTerm(explicit) ? explicit : deriveAcademicTermFromDate(now);
}

/** @param {unknown} value Raw `academic_term` filter. @returns {string} 'all' or a valid term. @throws {ApiError} Invalid term. */
export function readAcademicTermFilter(value) {
    if (value === undefined || value === 'all') return 'all';
    if (!isValidAcademicTerm(value)) throw new ApiError(400, 'VALIDATION_ERROR', 'Akademik dönem filtresini kontrol edin.');
    return value;
}

function requireText(value, { field, maxLength }) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${field} alanını kontrol edin.`);
    }
    return value.trim();
}

export { MAX_PHYSICAL_PDF_BYTES };
export const PHYSICAL_STATUS_FILTERS = Object.freeze({
    all: null, under_review: ['under_review'], approved: ['approved_for_processing'],
    sent_to_migration: ['sent_to_migration'], migration_missing_documents: ['sent_to_migration'], migration_approved: ['migration_approved'], completed: ['completed'], rejected: ['rejected'], deleted: null
});
const REVIEW_STATUSES = Object.keys(PHYSICAL_STATUS_LABELS);

/** @param {unknown} value Record version. @returns {number} Valid version. @throws {ApiError} Invalid version. */
export function requirePhysicalVersion(value) {
    if (!Number.isSafeInteger(value) || value < 1) throw new ApiError(400, 'VERSION_REQUIRED', 'Kaydı yenileyip tekrar deneyin.');
    return value;
}

/** @param {unknown} value Student number. @returns {string} Normalized identity. @throws {ApiError} Invalid identity. */
export function normalizePhysicalStudentNumber(value) {
    const normalized = requireText(value, { field: 'Öğrenci numarası', maxLength: 64 }).toUpperCase();
    if (!/^[A-Z0-9_-]{1,64}$/.test(normalized)) throw new ApiError(400, 'VALIDATION_ERROR', 'Öğrenci numarasını kontrol edin.');
    return normalized;
}

/** @param {object} body Staff form. @returns {object} Validated receipt. @throws {ApiError} Invalid fields. */
export function validatePhysicalIntake(body) {
    const keys = ['student_number', 'first_name', 'last_name', 'passport_number', 'application_type', 'linked_application_id', 'academic_term'];
    if (Object.keys(body).some(key => !keys.includes(key))) throw new ApiError(400, 'VALIDATION_ERROR', 'Kayıt alanlarını kontrol edin.');
    if (body.academic_term !== undefined && !isValidAcademicTerm(body.academic_term)) throw new ApiError(400, 'VALIDATION_ERROR', 'Akademik dönemi kontrol edin.');
    if (body.student_number != null && typeof body.student_number !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', 'Öğrenci numarasını kontrol edin.');
    if (!['initial', 'renewal', 'transition'].includes(body.application_type)) throw new ApiError(400, 'VALIDATION_ERROR', 'Başvuru türünü seçin.');
    const applicationRoute = body.application_type === 'transition' ? 'transition' : 'standard';
    return {
        student_number: typeof body.student_number === 'string' && body.student_number.trim() ? normalizePhysicalStudentNumber(body.student_number) : '',
        first_name: requireText(body.first_name, { field: 'Ad', maxLength: 120 }),
        last_name: requireText(body.last_name, { field: 'Soyad', maxLength: 120 }),
        passport_number: requireText(body.passport_number, { field: 'Pasaport no', maxLength: 64 }).replace(/[a-z]/g, character => character.toUpperCase()),
        application_type: applicationRoute === 'transition' ? 'renewal' : body.application_type,
        application_route: applicationRoute,
        linked_application_id: body.linked_application_id == null ? null : requireText(body.linked_application_id, { field: 'Bağlı başvuru', maxLength: 64 }),
        ...(body.academic_term === undefined ? {} : { academic_term: body.academic_term })
    };
}

/**
 * @param {object} intake Current receipt.
 * @param {{ hasOpenMissingDocuments?: boolean }} [options] Optional workflow guards.
 * @returns {string[]} Available transitions independent of digital copies.
 */
export function listPhysicalTransitions(intake, { hasOpenMissingDocuments = false } = {}) {
    if (intake.deleted_at || intake.processing_closed_at || intake.legacy_status === 'completed') return [];
    return REVIEW_STATUSES.filter(status =>
        status !== intake.status && !(hasOpenMissingDocuments && status === 'sent_to_migration')
    );
}

/** Validates a rejection reason. @param {unknown} value Reason. @returns {string} Bounded reason. @throws {ApiError} Missing or short reason. */
export function requirePhysicalRejectionReason(value) {
    const reason = requireText(value, { field: 'Ret gerekçesi', maxLength: 2000 });
    if (reason.length < 5) throw new ApiError(400, 'REJECTION_REASON_REQUIRED', 'Ret gerekçesi en az 5 karakter olmalı.');
    return reason;
}
