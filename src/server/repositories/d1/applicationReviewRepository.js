import { OFFICIAL_APPLICATION_RETENTION_DAYS } from '../../../config/constants.js';
import { hasMissingDocumentCasesTable } from './missingDocumentsReader.js';
import { findCurrentResubmissionTarget } from './resubmission-review-target.js';

const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;

function addUtcDays(timestamp, days) {
    const timestampMilliseconds = Date.parse(timestamp);
    if (!Number.isFinite(timestampMilliseconds)) throw new TypeError('Application timestamp must be valid.');
    return new Date(timestampMilliseconds + days * MILLISECONDS_PER_DAY).toISOString();
}

/**
 * Creates atomic persistence operations for staff application and document review.
 * @param {D1Database} database Cloudflare D1 binding.
 * @param {object} notes Student-visible application note repository.
 * @returns {object} Conditional, audit-coupled review mutations.
 */
export function createApplicationReviewRepository(database, notes) {
    return Object.freeze({
        async findCurrentDocumentForResubmission(applicationId, code) {
            return findCurrentResubmissionTarget(database, { applicationId, code });
        },
        async requestMissingDocumentUpload({ applicationId, code, staffId, reason, now, requestId, documentRecordId, noteId, auditId }) {
            const results = await database.batch([
                database.prepare(`
                    INSERT INTO document_records (id, application_id, requirement_id, application_type, review_status, updated_at)
                    SELECT ?, applications.id, requirements.id, applications.application_type, 'resubmission_required', ?
                    FROM applications JOIN document_requirements AS requirements
                      ON requirements.application_type = applications.application_type
                    WHERE applications.id = ? AND applications.status IN ('under_review', 'resubmission_required')
                      AND requirements.code = ? AND requirements.is_active = 1
                      AND NOT EXISTS (
                        SELECT 1 FROM document_records AS records
                        JOIN document_revisions AS revisions ON revisions.document_record_id = records.id
                        WHERE records.application_id = applications.id AND records.requirement_id = requirements.id
                          AND revisions.is_current = 1
                      )
                    ON CONFLICT(application_id, requirement_id) DO UPDATE
                    SET review_status = 'resubmission_required', updated_at = excluded.updated_at
                    WHERE document_records.review_status IN ('pending', 'under_review')
                `).bind(documentRecordId, now, applicationId, code),
                database.prepare(`
                    UPDATE applications SET status = 'resubmission_required', updated_at = ?, last_activity_at = ?
                    WHERE id = ? AND status IN ('under_review', 'resubmission_required') AND changes() = 1
                `).bind(now, now, applicationId),
                database.prepare(`
                    INSERT INTO application_notes (id, application_id, document_record_id, author_type,
                        author_staff_id, visibility, body, created_at)
                    SELECT ?, records.application_id, records.id, 'staff', ?, 'student', ?, ?
                    FROM document_records AS records JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                    WHERE records.application_id = ? AND requirements.code = ? AND changes() = 1
                `).bind(noteId, staffId, reason, now, applicationId, code),
                database.prepare(`
                    INSERT INTO audit_events (id, event_type, actor_type, actor_staff_id, application_id,
                        document_record_id, request_id, safe_metadata_json)
                    SELECT ?, 'staff.document_resubmission_requested', 'staff', ?, application_id,
                        document_record_id, ?, ? FROM application_notes WHERE id = ? AND changes() = 1
                `).bind(auditId, staffId, requestId, JSON.stringify({ documentCode: code, revisionNumber: null,
                    documentStatus: 'resubmission_required', applicationStatus: 'resubmission_required', result: 'success' }), noteId)
            ]);
            return results.every((result) => result?.meta?.changes === 1);
        },
        async transitionApplicationStatus({ applicationId, currentStatus, expectedUpdatedAt, targetStatus, rejectionReason, rejectionNoteId, staffId, now, requestId, auditId, documentsAuditId = crypto.randomUUID() }) {
            const isCompleted = targetStatus === 'completed';
            const isTerminal = isCompleted || targetStatus === 'rejected';
            const terminalAt = isTerminal ? now : null;
            const retentionDueAt = isTerminal ? addUtcDays(now, OFFICIAL_APPLICATION_RETENTION_DAYS) : null;
            const hasMissingDocsTable = await hasMissingDocumentCasesTable(database);
            const missingDocumentsGuard = hasMissingDocsTable && targetStatus === 'sent_to_migration'
                ? ` AND NOT EXISTS (
                    SELECT 1 FROM missing_document_cases
                    WHERE record_kind = 'online' AND record_id = applications.id AND closed_at IS NULL
                )`
                : '';
            const statements = [
                database.prepare(`
                    UPDATE applications SET status = ?, updated_at = ?, last_activity_at = ?,
                        terminal_at = ?, retention_due_at = ?
                    WHERE id = ? AND status = ? AND updated_at = ?${missingDocumentsGuard}
                `).bind(targetStatus, now, now, terminalAt, retentionDueAt,
                    applicationId, currentStatus, expectedUpdatedAt)
            ];
            if (targetStatus === 'rejected') {
                statements.push(notes.prepareStudentApplicationRejection({
                    id: rejectionNoteId, applicationId, staffId, body: rejectionReason, createdAt: now
                }));
            }
            statements.push(database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id, request_id, safe_metadata_json
                    ) SELECT ?, ?, 'staff', ?, ?, ?, ? WHERE changes() = 1
                `).bind(auditId, targetStatus === 'rejected' ? 'staff.application_rejected_at_migration'
                    : targetStatus === 'under_review' && currentStatus === 'submitted'
                        ? 'staff.application_review_started' : 'staff.application_status_changed',
                staffId, applicationId, requestId, JSON.stringify({ applicationStatus: targetStatus,
                    ...(targetStatus === 'rejected' ? { rejectionReasonRecorded: true } : {}), result: 'success' })));
            if (currentStatus === 'completed') {
                statements.push(database.prepare(`
                    UPDATE application_sessions SET revoked_at = NULL
                    WHERE application_id = ? AND changes() = 1
                `).bind(applicationId));
            }
            if (targetStatus === 'sent_to_migration') {
                // Başvuru Göç İdaresine gönderildiğinde güncel, temiz ve kesinleşmiş belgeleri topluca onayla.
                statements.push(
                    database.prepare(`
                        UPDATE document_revisions
                        SET status = 'approved', reviewed_at = ?, reviewed_by_staff_id = ?
                        WHERE is_current = 1
                          AND status IN ('submitted', 'resubmission_required')
                          AND EXISTS (
                            SELECT 1 FROM document_records AS records
                            WHERE records.id = document_revisions.document_record_id
                              AND records.application_id = ?
                          )
                          AND EXISTS (
                            SELECT 1 FROM document_revision_files AS files
                            WHERE files.revision_id = document_revisions.id
                              AND files.upload_status = 'finalized'
                              AND files.scan_status = 'clean'
                              AND files.cleanup_status = 'none'
                          )
                          AND EXISTS (
                            SELECT 1 FROM applications
                            WHERE id = ? AND status = 'sent_to_migration' AND updated_at = ?
                          )
                    `).bind(now, staffId, applicationId, applicationId, now),
                    database.prepare(`
                        UPDATE document_records
                        SET review_status = 'approved', updated_at = ?
                        WHERE application_id = ?
                          AND review_status IN ('pending', 'under_review', 'resubmission_required')
                          AND EXISTS (
                            SELECT 1 FROM applications
                            WHERE id = ? AND status = 'sent_to_migration' AND updated_at = ?
                          )
                          AND EXISTS (
                            SELECT 1 FROM document_revisions AS revisions
                            WHERE revisions.document_record_id = document_records.id
                              AND revisions.is_current = 1
                              AND revisions.status = 'approved'
                          )
                    `).bind(now, applicationId, applicationId, now),
                    database.prepare(`
                        INSERT INTO audit_events (
                            id, event_type, actor_type, actor_staff_id, application_id, request_id, safe_metadata_json
                        ) SELECT ?, 'staff.application_documents_approved_on_migration', 'staff', ?, ?, ?, ?
                        WHERE changes() > 0
                    `).bind(documentsAuditId, staffId, applicationId, requestId,
                        JSON.stringify({ applicationStatus: 'sent_to_migration', result: 'success' }))
                );
            }
            if (currentStatus === 'migration_approved' && targetStatus === 'sent_to_migration') {
                statements.push(database.prepare(`
                    DELETE FROM migration_office_states
                    WHERE record_kind = 'online' AND record_id = ?
                      AND state = 'approved'
                      AND EXISTS (
                        SELECT 1 FROM applications
                        WHERE id = ? AND status = 'sent_to_migration' AND updated_at = ?
                      )
                `).bind(applicationId, applicationId, now));
            }
            if (currentStatus === 'sent_to_migration' && targetStatus !== 'sent_to_migration') {
                if (targetStatus === 'migration_approved') {
                    statements.push(database.prepare(`
                        UPDATE migration_office_states
                        SET state = 'approved', note = '', deadline = NULL,
                            updated_by_staff_id = ?, updated_at = ?
                        WHERE record_kind = 'online' AND record_id = ?
                          AND EXISTS (
                            SELECT 1 FROM applications
                            WHERE id = ? AND status = 'migration_approved' AND updated_at = ?
                          )
                    `).bind(staffId, now, applicationId, applicationId, now));
                } else {
                    statements.push(database.prepare(`
                        DELETE FROM migration_office_states
                        WHERE record_kind = 'online' AND record_id = ?
                          AND EXISTS (
                            SELECT 1 FROM applications
                            WHERE id = ? AND status = ? AND updated_at = ?
                          )
                    `).bind(applicationId, applicationId, targetStatus, now));
                }
            }
            if (hasMissingDocsTable && isTerminal) {
                statements.push(database.prepare(`
                    UPDATE missing_document_cases
                    SET closed_at = ?, closed_by_staff_id = ?, close_reason = 'record_closed'
                    WHERE record_kind = 'online' AND record_id = ? AND closed_at IS NULL
                      AND EXISTS (
                        SELECT 1 FROM applications
                        WHERE id = ? AND status = ? AND updated_at = ?
                      )
                `).bind(now, staffId, applicationId, applicationId, targetStatus, now));
            }
            const results = await database.batch(statements);
            const auditIndex = targetStatus === 'rejected' ? 2 : 1;
            const didPersistRejectionNote = targetStatus !== 'rejected' || results[1]?.meta?.changes === 1;
            return results[0]?.meta?.changes === 1
                && didPersistRejectionNote
                && results[auditIndex]?.meta?.changes === 1;
        },
        async approveCurrentDocument({ applicationId, documentRecordId, revisionId, revisionNumber, code, staffId, now, requestId, auditId }) {
            const results = await database.batch([
                database.prepare(`
                    UPDATE document_revisions
                    SET status = 'approved', reviewed_at = ?, reviewed_by_staff_id = ?
                    WHERE id = ? AND document_record_id = ? AND revision_number = ?
                      AND is_current = 1 AND status = 'submitted'
                      AND EXISTS (
                        SELECT 1 FROM document_records AS records
                        JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                        JOIN applications ON applications.id = records.application_id
                        JOIN document_revision_files AS files ON files.revision_id = document_revisions.id
                        JOIN upload_intents AS intents ON intents.revision_file_id = files.id
                        WHERE records.id = document_revisions.document_record_id
                          AND records.application_id = ? AND records.review_status IN ('pending', 'under_review')
                          AND applications.status IN ('under_review', 'resubmission_required')
                          AND requirements.is_active = 1 AND files.upload_status = 'finalized'
                          AND files.scan_status = 'clean' AND files.cleanup_status = 'none'
                          AND intents.status = 'completed'
                      )
                `).bind(now, staffId, revisionId, documentRecordId, revisionNumber, applicationId),
                database.prepare(`
                    UPDATE document_records SET review_status = 'approved', updated_at = ?
                    WHERE id = ? AND application_id = ? AND review_status IN ('pending', 'under_review')
                      AND changes() = 1 AND EXISTS (
                        SELECT 1 FROM document_revisions
                        WHERE id = ? AND document_record_id = document_records.id
                          AND is_current = 1 AND status = 'approved'
                      )
                `).bind(now, documentRecordId, applicationId, revisionId),
                database.prepare(`
                    UPDATE applications SET updated_at = ?, last_activity_at = ?
                    WHERE id = ? AND status IN ('under_review', 'resubmission_required') AND changes() = 1
                `).bind(now, now, applicationId),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        document_record_id, request_id, safe_metadata_json
                    ) SELECT ?, 'staff.document_approved', 'staff', ?, ?, ?, ?, ? WHERE changes() = 1
                `).bind(auditId, staffId, applicationId, documentRecordId, requestId,
                    JSON.stringify({ documentCode: code, revisionNumber, documentStatus: 'approved', result: 'success' }))
            ]);
            return results.every((result) => result?.meta?.changes === 1);
        },
        async unapproveCurrentDocument({ applicationId, documentRecordId, revisionId, revisionNumber, code, staffId, now, requestId, auditId }) {
            const results = await database.batch([
                database.prepare(`
                    UPDATE document_revisions SET status = 'submitted', reviewed_at = NULL, reviewed_by_staff_id = NULL
                    WHERE id = ? AND document_record_id = ? AND revision_number = ?
                      AND is_current = 1 AND status = 'approved'
                      AND EXISTS (
                        SELECT 1 FROM document_records AS records
                        JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                        JOIN applications ON applications.id = records.application_id
                        JOIN document_revision_files AS files ON files.revision_id = document_revisions.id
                        JOIN upload_intents AS intents ON intents.revision_file_id = files.id
                        WHERE records.id = document_revisions.document_record_id
                          AND records.application_id = ? AND records.review_status = 'approved'
                          AND applications.status IN ('under_review', 'resubmission_required')
                          AND requirements.is_active = 1 AND files.upload_status = 'finalized'
                          AND files.scan_status = 'clean' AND files.cleanup_status = 'none'
                          AND intents.status = 'completed'
                      )
                `).bind(revisionId, documentRecordId, revisionNumber, applicationId),
                database.prepare(`
                    UPDATE document_records SET review_status = 'under_review', updated_at = ?
                    WHERE id = ? AND application_id = ? AND review_status = 'approved' AND changes() = 1
                      AND EXISTS (SELECT 1 FROM document_revisions WHERE id = ? AND document_record_id = document_records.id
                        AND is_current = 1 AND status = 'submitted')
                `).bind(now, documentRecordId, applicationId, revisionId),
                database.prepare(`
                    UPDATE applications SET updated_at = ?, last_activity_at = ?
                    WHERE id = ? AND status IN ('under_review', 'resubmission_required') AND changes() = 1
                `).bind(now, now, applicationId),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        document_record_id, request_id, safe_metadata_json
                    ) SELECT ?, 'staff.document_unapproved', 'staff', ?, ?, ?, ?, ? WHERE changes() = 1
                `).bind(auditId, staffId, applicationId, documentRecordId, requestId,
                    JSON.stringify({ documentCode: code, revisionNumber, documentStatus: 'under_review', result: 'success' }))
            ]);
            return results.every((result) => result?.meta?.changes === 1);
        },
        async requestCurrentDocumentResubmission({
            applicationId, documentRecordId, revisionId, revisionNumber,
            expectedRevisionStatus = 'submitted', expectedScanStatus,
            code, staffId, reason, now, requestId, auditId, noteId
        }) {
            if (expectedRevisionStatus !== 'submitted' && expectedRevisionStatus !== 'approved') return false;
            const fromApproved = expectedRevisionStatus === 'approved';
            const results = await database.batch([
                fromApproved
                    ? database.prepare(`
                        UPDATE document_revisions
                        SET status = 'resubmission_required', reviewed_at = ?, reviewed_by_staff_id = ?
                        WHERE id = ? AND document_record_id = ? AND revision_number = ?
                          AND is_current = 1 AND status = 'approved'
                          AND EXISTS (
                            SELECT 1 FROM document_records AS records
                            JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                            JOIN applications ON applications.id = records.application_id
                            JOIN document_revision_files AS files ON files.revision_id = document_revisions.id
                            JOIN upload_intents AS intents ON intents.revision_file_id = files.id
                            WHERE records.id = document_revisions.document_record_id
                              AND records.application_id = ? AND records.review_status = 'approved'
                              AND applications.status IN ('under_review', 'resubmission_required')
                              AND requirements.is_active = 1 AND files.upload_status = 'finalized'
                              AND files.scan_status = 'clean' AND files.scan_status = ?
                              AND files.cleanup_status = 'none'
                              AND intents.status = 'completed'
                          )
                    `).bind(now, staffId, revisionId, documentRecordId, revisionNumber, applicationId, expectedScanStatus)
                    : database.prepare(`
                        UPDATE document_revisions
                        SET status = 'resubmission_required', reviewed_at = ?, reviewed_by_staff_id = ?
                        WHERE id = ? AND document_record_id = ? AND revision_number = ?
                          AND is_current = 1 AND status = 'submitted'
                          AND EXISTS (
                            SELECT 1 FROM document_records AS records
                            JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                            JOIN applications ON applications.id = records.application_id
                            JOIN document_revision_files AS files ON files.revision_id = document_revisions.id
                            JOIN upload_intents AS intents ON intents.revision_file_id = files.id
                            WHERE records.id = document_revisions.document_record_id
                              AND records.application_id = ? AND records.review_status IN ('pending', 'under_review')
                              AND applications.status IN ('under_review', 'resubmission_required')
                              AND requirements.is_active = 1 AND files.upload_status = 'finalized'
                              AND files.scan_status IN ('clean', 'unsafe', 'failed') AND files.scan_status = ?
                              AND files.cleanup_status = 'none'
                              AND intents.status = 'completed'
                          )
                    `).bind(now, staffId, revisionId, documentRecordId, revisionNumber, applicationId, expectedScanStatus),
                fromApproved
                    ? database.prepare(`
                        UPDATE document_records SET review_status = 'resubmission_required', updated_at = ?
                        WHERE id = ? AND application_id = ? AND review_status = 'approved'
                          AND changes() = 1 AND EXISTS (
                            SELECT 1 FROM document_revisions
                            WHERE id = ? AND document_record_id = document_records.id
                              AND is_current = 1 AND status = 'resubmission_required'
                          )
                    `).bind(now, documentRecordId, applicationId, revisionId)
                    : database.prepare(`
                        UPDATE document_records SET review_status = 'resubmission_required', updated_at = ?
                        WHERE id = ? AND application_id = ? AND review_status IN ('pending', 'under_review')
                          AND changes() = 1 AND EXISTS (
                            SELECT 1 FROM document_revisions
                            WHERE id = ? AND document_record_id = document_records.id
                              AND is_current = 1 AND status = 'resubmission_required'
                          )
                    `).bind(now, documentRecordId, applicationId, revisionId),
                database.prepare(`
                    UPDATE applications SET status = 'resubmission_required', updated_at = ?, last_activity_at = ?
                    WHERE id = ? AND status IN ('under_review', 'resubmission_required') AND changes() = 1
                `).bind(now, now, applicationId),
                notes.prepareStudentDocumentMessage({
                    id: noteId, applicationId, documentRecordId, staffId, body: reason, createdAt: now
                }),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        document_record_id, request_id, safe_metadata_json
                    ) SELECT ?, 'staff.document_resubmission_requested', 'staff', ?, ?, ?, ?, ?
                    WHERE changes() = 1
                `).bind(auditId, staffId, applicationId, documentRecordId, requestId,
                    JSON.stringify({
                        documentCode: code,
                        revisionNumber,
                        ...(fromApproved ? { previousDocumentStatus: 'approved' } : {}),
                        documentStatus: 'resubmission_required',
                        applicationStatus: 'resubmission_required',
                        result: 'success'
                    }))
            ]);
            return results.every((result) => result?.meta?.changes === 1);
        }
    });
}
