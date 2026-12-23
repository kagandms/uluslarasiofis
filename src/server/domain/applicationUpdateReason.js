/** Audit events that change `applications.updated_at`, with the reason shown next to that date. */
const REASON_BY_EVENT = Object.freeze({
    'application.submitted': 'submitted',
    'application.access_code_regenerated': 'access_code_renewed',
    'application.resubmission_review_resumed': 'document_in_review',
    'student.document_resubmitted': 'document_uploaded',
    'student.missing_document_uploaded': 'document_uploaded',
    'staff.application_access_code_reset': 'access_code_renewed',
    'staff.application_fields_corrected': 'details_corrected',
    'staff.application_review_started': 'review_started',
    'staff.application_rejected_at_migration': 'rejected',
    'staff.application_status_changed': 'status_changed',
    'staff.document_approved': 'document_approved',
    'staff.document_unapproved': 'document_unapproved',
    'staff.document_resubmission_requested': 'document_requested',
    'staff.yoksis_sync_applied': 'migration_synced'
});
const REASON_BY_STATUS = Object.freeze({
    under_review: 'returned_to_review',
    sent_to_migration: 'sent_to_migration',
    migration_approved: 'migration_approved',
    completed: 'completed',
    rejected: 'rejected'
});
const REASON_BY_SYNC_STATE = Object.freeze({
    approved: 'migration_approved',
    missing_documents: 'migration_missing_documents'
});

/** Audit event types that can explain an application's last update. */
export const UPDATE_REASON_EVENT_TYPES = Object.freeze(Object.keys(REASON_BY_EVENT));

/** Every reason code the screens need a label for. */
export const UPDATE_REASON_CODES = Object.freeze([...new Set([
    ...Object.values(REASON_BY_EVENT), ...Object.values(REASON_BY_STATUS), ...Object.values(REASON_BY_SYNC_STATE)
])]);

/**
 * Turns one audit event into a reason code. Codes carry no personal data and no staff identity.
 * @param {{event_type: string, application_status?: string|null, target_state?: string|null}} event Audit event summary.
 * @returns {string|null} Reason code, or null when the event does not explain an update.
 */
export function readUpdateReasonCode(event) {
    const code = REASON_BY_EVENT[event?.event_type] ?? null;
    if (code === 'status_changed') return REASON_BY_STATUS[event.application_status] ?? code;
    if (code === 'migration_synced') return REASON_BY_SYNC_STATE[event.target_state] ?? code;
    return code;
}
