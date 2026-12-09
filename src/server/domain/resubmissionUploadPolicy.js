import { isOnlineRecordEligibleForMissingDocuments } from './missingDocumentsPolicy.js';

function hasCompatibleRecord(input) {
    return input.application?.status === 'resubmission_required'
        && input.policyIsApplicable === true
        && input.documentRecord?.id
        && input.documentRecord.applicationId === input.application.id
        && input.hasStudentMessageForDocument === true;
}

function hasCurrentRevision(input) {
    return input.currentRevision?.documentRecordId === input.documentRecord?.id
        && input.currentRevision.isCurrent === true
        && input.currentRevision.file?.cleanupStatus !== 'pending';
}

function isFirstReplacement(input) {
    return hasCurrentRevision(input)
        && input.documentRecord.reviewStatus === 'resubmission_required'
        && input.currentRevision.status === 'resubmission_required'
        && input.currentRevision.file?.uploadStatus === 'finalized'
        && input.currentRevision.file?.intentStatus === 'completed'
        && ['clean', 'unsafe', 'failed'].includes(input.currentRevision.file?.scanStatus);
}

function isUnsafeScanRetry(input) {
    return hasCurrentRevision(input)
        && input.documentRecord.reviewStatus === 'pending'
        && input.currentRevision.status === 'submitted'
        && input.currentRevision.file?.uploadStatus === 'finalized'
        && input.currentRevision.file?.intentStatus === 'completed'
        && ['unsafe', 'failed'].includes(input.currentRevision.file?.scanStatus);
}

/**
 * Evaluates the persisted facts required for an initial replacement or unsafe-scan retry.
 * @param {object} input Server-loaded application, record, revision, file, policy, and note facts.
 * @returns {{allowed: boolean, mode: 'missing_upload'|'first_replacement'|'unsafe_scan_retry'|null}} Eligibility hint.
 */
export function evaluateResubmissionEligibility(input) {
    if (!hasCompatibleRecord(input)) return { allowed: false, mode: null };
    if (input.currentRevision === null && input.documentRecord.reviewStatus === 'resubmission_required') {
        return { allowed: true, mode: 'missing_upload' };
    }
    if (isFirstReplacement(input)) return { allowed: true, mode: 'first_replacement' };
    if (isUnsafeScanRetry(input)) return { allowed: true, mode: 'unsafe_scan_retry' };
    return { allowed: false, mode: null };
}

/**
 * Evaluates whether a student can upload a requirement document because of an open office missing-document case
 * on an eligible, non-deleted online application.
 * @param {object} input Server-loaded application, policy, deletion, revision, and open-case facts.
 * @returns {{allowed: boolean, mode: 'missing_document_case'|null, missingDocumentCaseId: string|null}}
 */
export function evaluateMissingDocumentUploadEligibility(input) {
    if (!input?.application?.id || input.isDeleted === true) {
        return { allowed: false, mode: null, missingDocumentCaseId: null };
    }
    if (!isOnlineRecordEligibleForMissingDocuments(input.application)) {
        return { allowed: false, mode: null, missingDocumentCaseId: null };
    }
    const openCase = input.openMissingDocumentCase;
    const code = typeof input.code === 'string' ? input.code.trim() : '';
    if (!openCase?.id || !code || !Array.isArray(openCase.requirementCodes) || !openCase.requirementCodes.includes(code)) {
        return { allowed: false, mode: null, missingDocumentCaseId: null };
    }
    if (input.policyIsApplicable !== true) {
        return { allowed: false, mode: null, missingDocumentCaseId: null };
    }
    if (input.currentRevision?.file?.cleanupStatus === 'pending') {
        return { allowed: false, mode: null, missingDocumentCaseId: null };
    }
    return {
        allowed: true,
        mode: 'missing_document_case',
        missingDocumentCaseId: openCase.id
    };
}
