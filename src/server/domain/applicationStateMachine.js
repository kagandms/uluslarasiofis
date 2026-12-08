const STATUS_TRANSITIONS = Object.freeze({
    submitted: Object.freeze(['under_review']),
    resubmission_required: Object.freeze(['under_review']),
    under_review: Object.freeze(['sent_to_migration']),
    approved_for_processing: Object.freeze(['sent_to_migration', 'under_review']),
    sent_to_migration: Object.freeze(['migration_approved', 'under_review', 'rejected']),
    migration_approved: Object.freeze(['completed', 'sent_to_migration']),
    completed: Object.freeze(['migration_approved'])
});

/**
 * Evaluates one staff application status transition against the allowed workflow and its guards.
 * @param {string} currentStatus Persisted application status.
 * @param {string} targetStatus Requested next status.
 * @param {{hasResubmissionRequiredDocuments?: boolean, allRequiredDocumentsApproved?: boolean, hasOpenMissingDocuments?: boolean}} [guards] Server-derived readiness facts.
 * @returns {{allowed: boolean, code: string|null}} Safe transition result.
 */
export function evaluateApplicationTransition(currentStatus, targetStatus, guards = {}) {
    if (!STATUS_TRANSITIONS[currentStatus]?.includes(targetStatus)) {
        return { allowed: false, code: 'INVALID_APPLICATION_TRANSITION' };
    }
    if (targetStatus === 'sent_to_migration' && guards.hasOpenMissingDocuments) {
        return { allowed: false, code: 'MISSING_DOCUMENTS_OPEN' };
    }
    if (currentStatus === 'resubmission_required' && guards.hasResubmissionRequiredDocuments) {
        return { allowed: false, code: 'RESUBMISSION_DOCUMENTS_REMAIN' };
    }
    if (targetStatus === 'approved_for_processing' && !guards.allRequiredDocumentsApproved) {
        return { allowed: false, code: 'APPLICATION_NOT_READY_FOR_APPROVAL' };
    }
    // Onaylı eski kayıtlar ve Göç İdaresi onayından geri dönüşler dışında tüm zorunlu belgeler onaylı olmalıdır.
    if (targetStatus === 'sent_to_migration'
        && !['approved_for_processing', 'migration_approved'].includes(currentStatus)
        && !guards.allRequiredDocumentsApproved) {
        return { allowed: false, code: 'APPLICATION_NOT_READY_FOR_APPROVAL' };
    }
    return { allowed: true, code: null };
}

/**
 * Lists the direct state-machine targets for a persisted application status.
 * @param {string} currentStatus Persisted application status.
 * @returns {string[]} Allowed direct targets before workflow guards.
 */
export function listApplicationStatusTransitions(currentStatus) {
    return [...(STATUS_TRANSITIONS[currentStatus] || [])];
}
