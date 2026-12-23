import {
    hasMissingDocumentCasesTable,
    hasMissingDocumentMessagesTable,
    listOnlineStudentUploadsForCase
} from './missingDocumentsReader.js';

/**
 * Creates D1 persistence operations for office-managed missing-document cases and WhatsApp message logs.
 * Never persists phone numbers in missing-document tables or audit metadata.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {object} Repository operations for missing-document cases and history.
 */
export function createMissingDocumentRepository(database) {
    return Object.freeze({
        /**
         * Returns true when the record currently has an open missing-document case.
         * Uses the partial unique index `idx_missing_document_cases_one_open`.
         * Degrades safely to `false` when migration 0051 has not been applied yet.
         * @param {'online'|'physical'} recordKind Record kind.
         * @param {string} recordId Record ID.
         * @returns {Promise<boolean>}
         */
        async hasOpenCase(recordKind, recordId) {
            if (!await hasMissingDocumentCasesTable(database)) {
                return false;
            }
            try {
                const row = await database.prepare(`
                    SELECT 1 AS found
                    FROM missing_document_cases
                    WHERE record_kind = ? AND record_id = ? AND closed_at IS NULL
                    LIMIT 1
                `).bind(recordKind, recordId).first();
                return Boolean(row);
            } catch (error) {
                if (String(error?.message || '').includes('no such table')) return false;
                throw error;
            }
        },

        /**
         * Reads the currently open missing-document case for a record, if any.
         * Degrades safely to `null` when migration 0051 has not been applied yet.
         * @param {'online'|'physical'} recordKind Record kind.
         * @param {string} recordId Record ID.
         * @returns {Promise<object|null>}
         */
        async findOpenCase(recordKind, recordId) {
            if (!await hasMissingDocumentCasesTable(database)) {
                return null;
            }
            try {
                return await database.prepare(`
                    SELECT c.id, c.record_kind, c.record_id, c.opened_at, c.opened_by_staff_id,
                           c.deadline, c.documents_json, c.last_message_at,
                           staff.display_name AS opened_by_staff_name
                    FROM missing_document_cases AS c
                    LEFT JOIN staff_users AS staff ON staff.id = c.opened_by_staff_id
                    WHERE c.record_kind = ? AND c.record_id = ? AND c.closed_at IS NULL
                    LIMIT 1
                `).bind(recordKind, recordId).first();
            } catch (error) {
                if (String(error?.message || '').includes('no such table')) return null;
                throw error;
            }
        },

        /**
         * Reads when, and by whom, the record's missing documents were last marked as received.
         * Degrades safely to `null` when migration 0051 has not been applied yet.
         * @param {'online'|'physical'} recordKind Record kind.
         * @param {string} recordId Record ID.
         * @returns {Promise<{ closed_at: string, staff_name: string|null }|null>}
         */
        async findLastReceived(recordKind, recordId) {
            if (!await hasMissingDocumentCasesTable(database)) return null;
            return database.prepare(`
                SELECT c.closed_at, staff.display_name AS staff_name
                FROM missing_document_cases AS c
                LEFT JOIN staff_users AS staff ON staff.id = c.closed_by_staff_id
                WHERE c.record_kind = ? AND c.record_id = ? AND c.close_reason = 'received'
                ORDER BY c.closed_at DESC
                LIMIT 1
            `).bind(recordKind, recordId).first();
        },

        /**
         * Lists sent missing-document messages for a record in reverse chronological order.
         * Degrades safely to `[]` when migration 0051 has not been applied yet.
         * @param {'online'|'physical'} recordKind Record kind.
         * @param {string} recordId Record ID.
         * @param {number} [limit=50] Maximum rows to return.
         * @returns {Promise<Array<object>>}
         */
        async listHistory(recordKind, recordId, limit = 50) {
            if (!await hasMissingDocumentMessagesTable(database)) {
                return [];
            }
            const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
            try {
                const result = await database.prepare(`
                    SELECT m.id, m.case_id, m.language, m.documents_json, m.other_text, m.deadline, m.created_at,
                           staff.display_name AS staff_name
                    FROM missing_document_messages AS m
                    LEFT JOIN staff_users AS staff ON staff.id = m.staff_id
                    WHERE m.record_kind = ? AND m.record_id = ?
                    ORDER BY m.created_at DESC, m.rowid DESC
                    LIMIT ?
                `).bind(recordKind, recordId, boundedLimit).all();
                return result.results ?? [];
            } catch (error) {
                if (String(error?.message || '').includes('no such table')) return [];
                throw error;
            }
        },

        /**
         * Reads the `created_at` timestamp of the most recently sent message for a record.
         * Degrades safely to `null` when migration 0051 has not been applied yet.
         * @param {'online'|'physical'} recordKind Record kind.
         * @param {string} recordId Record ID.
         * @returns {Promise<string|null>}
         */
        async findLatestMessageCreatedAt(recordKind, recordId) {
            if (!await hasMissingDocumentMessagesTable(database)) {
                return null;
            }
            try {
                const row = await database.prepare(`
                    SELECT created_at
                    FROM missing_document_messages
                    WHERE record_kind = ? AND record_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT 1
                `).bind(recordKind, recordId).first();
                return row?.created_at ?? null;
            } catch (error) {
                if (String(error?.message || '').includes('no such table')) return null;
                throw error;
            }
        },

        /**
         * Reads an active (non-deleted) online application for missing-document operations.
         * @param {string} applicationId Application ID.
         * @returns {Promise<object|null>}
         */
        async findOnlineRecord(applicationId) {
            return database.prepare(`
                SELECT applications.id, applications.first_name, applications.last_name,
                       applications.reference_number, applications.nationality,
                       applications.student_phone, applications.status,
                       applications.application_type, applications.application_route,
                       students.student_number
                FROM applications
                JOIN students ON students.id = applications.student_id
                WHERE applications.id = ?
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                LIMIT 1
            `).bind(applicationId).first();
        },

        /**
         * Lists requirement codes for which the online applicant currently has a finalized, non-cleaned revision.
         * @param {string} applicationId Application ID.
         * @returns {Promise<string[]>}
         */
        async listOnlineUploadedRequirementCodes(applicationId) {
            const result = await database.prepare(`
                SELECT requirements.code
                FROM document_records AS records
                JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                JOIN document_revisions AS revisions
                  ON revisions.document_record_id = records.id
                 AND revisions.is_current = 1
                JOIN document_revision_files AS files
                  ON files.revision_id = revisions.id
                 AND files.page_order = 0
                WHERE records.application_id = ?
                  AND files.upload_status = 'finalized'
                  AND COALESCE(files.cleanup_status, 'none') = 'none'
                GROUP BY requirements.code
                ORDER BY MIN(requirements.display_order), requirements.code
            `).bind(applicationId).all();
            return (result.results ?? []).map((row) => row.code);
        },

        /**
         * Lists current student-uploaded finalized revisions attributable to an open online missing-document case.
         * @param {string} applicationId Online application ID.
         * @param {{ caseId: string, openedAt: string }} openCase Open case metadata.
         * @returns {Promise<Map<string, { uploadedAt: string, scanStatus: string, revisionNumber: number|null }>>}
         */
        async listOnlineStudentUploadsForCase(applicationId, openCase) {
            return listOnlineStudentUploadsForCase(database, applicationId, openCase);
        },

        /**
         * Reads an active (non-deleted) physical intake along with optional linked online contact details.
         * @param {string} intakeId Physical intake ID.
         * @returns {Promise<object|null>}
         */
        async findPhysicalRecord(intakeId) {
            return database.prepare(`
                SELECT p.id, p.student_number, p.first_name, p.last_name,
                       p.application_type, p.application_route, p.status,
                       p.tracking_reference, p.linked_application_id,
                       p.deleted_at, p.processing_closed_at, p.legacy_status,
                       linked.student_phone AS linked_phone,
                       linked.nationality AS linked_nationality
                FROM physical_intakes AS p
                LEFT JOIN applications AS linked
                  ON linked.id = p.linked_application_id
                 AND NOT EXISTS (
                     SELECT 1 FROM application_deletions
                     WHERE application_deletions.application_id = linked.id
                 )
                WHERE p.id = ? AND p.deleted_at IS NULL
                LIMIT 1
            `).bind(intakeId).first();
        },

        /**
         * Loads Göç overlay (`migration_office_states`) and matched YÖKSİS audit row when available.
         * @param {{ recordKind: 'online'|'physical', recordId: string, studentNumber?: string|null }} input
         * @returns {Promise<{ overlay: object|null, auditRow: object|null }>}
         */
        async findGocContext({ recordKind, recordId, studentNumber = null }) {
            const overlay = await database.prepare(`
                SELECT application_number, state, note, deadline, goc_last_query_at, import_id
                FROM migration_office_states
                WHERE record_kind = ? AND record_id = ?
                LIMIT 1
            `).bind(recordKind, recordId).first();

            let auditRow = null;
            if (overlay?.application_number) {
                auditRow = await database.prepare(`
                    SELECT application_number, application_status, status_category,
                           documents_json, missing_deadline, source, phone
                    FROM yoksis_document_audit_records
                    WHERE application_number = ?
                    LIMIT 1
                `).bind(overlay.application_number).first();
            } else if (typeof studentNumber === 'string' && studentNumber.trim()) {
                auditRow = await database.prepare(`
                    SELECT application_number, application_status, status_category,
                           documents_json, missing_deadline, source, phone
                    FROM yoksis_document_audit_records
                    WHERE upper(trim(student_number)) = ?
                    ORDER BY CASE WHEN status_category = 'missing_documents' THEN 0 ELSE 1 END,
                             scanned_at DESC,
                             application_number DESC
                    LIMIT 1
                `).bind(studentNumber.trim().toUpperCase()).first();
            }

            return { overlay: overlay ?? null, auditRow: auditRow ?? null };
        },

        /**
         * Atomically opens or updates the open missing-document case, inserts the message log,
         * conditionally updates an existing `migration_office_states` overlay without touching
         * `goc_last_query_at` / `import_id` / `application_number`, and writes a safe audit event
         * in a single D1 batch.
         *
         * @param {object} input Persist parameters.
         * @returns {Promise<{ openCase: object, message: object }|null>} Persisted case & message, or null when record is ineligible.
         */
        async recordMessageAndOpenCase({
            caseId,
            messageId,
            recordKind,
            recordId,
            staffId,
            language,
            caseDocumentsJson,
            messageDocumentsJson,
            otherText,
            deadline,
            now,
            requestId,
            auditId,
            documentCount
        }) {
            const sourceFromWhere = recordKind === 'online'
                ? `FROM applications
                    WHERE applications.id = ?
                      AND applications.status NOT IN ('draft', 'completed', 'cancelled', 'rejected')
                      AND NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id)`
                : `FROM physical_intakes
                    WHERE physical_intakes.id = ?
                      AND physical_intakes.deleted_at IS NULL
                      AND physical_intakes.processing_closed_at IS NULL
                      AND COALESCE(physical_intakes.legacy_status, '') <> 'completed'
                      AND physical_intakes.status NOT IN ('completed', 'rejected')`;
            const activeRecordGuard = `EXISTS (SELECT 1 ${sourceFromWhere})`;

            const auditApplicationId = recordKind === 'online' ? recordId : null;
            const safeMetadata = JSON.stringify({
                recordKind,
                ...(recordKind === 'physical' ? { physicalIntakeId: recordId } : {}),
                language,
                documentCount,
                hasOtherText: Boolean(otherText),
                hasDeadline: Boolean(deadline),
                result: 'success'
            });

            const results = await database.batch([
                database.prepare(`
                    INSERT INTO missing_document_cases (
                        id, record_kind, record_id, opened_at, opened_by_staff_id,
                        deadline, documents_json, last_message_at
                    )
                    SELECT ?, ?, id, ?, ?, ?, ?, ?
                    ${sourceFromWhere}
                    ON CONFLICT(record_kind, record_id) WHERE closed_at IS NULL DO UPDATE SET
                        deadline = excluded.deadline,
                        documents_json = excluded.documents_json,
                        last_message_at = excluded.last_message_at
                `).bind(
                    caseId, recordKind, now, staffId,
                    deadline, caseDocumentsJson, now,
                    recordId
                ),
                database.prepare(`
                    INSERT INTO missing_document_messages (
                        id, case_id, record_kind, record_id, staff_id,
                        language, documents_json, other_text, deadline, created_at
                    )
                    SELECT ?, c.id, ?, ?, ?, ?, ?, ?, ?, ?
                    FROM missing_document_cases AS c
                    WHERE c.record_kind = ?
                      AND c.record_id = ?
                      AND c.closed_at IS NULL
                      AND c.last_message_at = ?
                      AND ${activeRecordGuard}
                `).bind(
                    messageId, recordKind, recordId, staffId,
                    language, messageDocumentsJson, otherText, deadline, now,
                    recordKind, recordId, now,
                    recordId
                ),
                database.prepare(`
                    UPDATE migration_office_states
                    SET state = 'missing_documents',
                        deadline = COALESCE(?, deadline),
                        updated_by_staff_id = ?,
                        updated_at = ?
                    WHERE record_kind = ? AND record_id = ?
                      AND EXISTS (SELECT 1 FROM missing_document_messages WHERE id = ?)
                `).bind(deadline, staffId, now, recordKind, recordId, messageId),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        request_id, safe_metadata_json, created_at
                    )
                    SELECT ?, 'staff.missing_document_message_sent', 'staff', ?, ?, ?, ?, ?
                    WHERE EXISTS (SELECT 1 FROM missing_document_messages WHERE id = ?)
                `).bind(
                    auditId, staffId, auditApplicationId, requestId, safeMetadata, now,
                    messageId
                )
            ]);

            if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) {
                return null;
            }
            if (results[3]?.meta?.changes !== 1) {
                throw new Error('Missing document message audit did not complete.');
            }

            const [openCase, message] = await Promise.all([
                this.findOpenCase(recordKind, recordId),
                database.prepare(`
                    SELECT m.id, m.case_id, m.language, m.documents_json, m.other_text, m.deadline, m.created_at,
                           staff.display_name AS staff_name
                    FROM missing_document_messages AS m
                    LEFT JOIN staff_users AS staff ON staff.id = m.staff_id
                    WHERE m.id = ?
                    LIMIT 1
                `).bind(messageId).first()
            ]);
            return { openCase, message };
        },

        /**
         * Closes an open missing-document case with `close_reason = 'received'` and writes an audit event.
         * Idempotent: when no open case exists, commits zero changes and writes no duplicate audit row.
         *
         * @param {{ recordKind: 'online'|'physical', recordId: string, staffId: string, now: string, requestId: string, auditId: string }} input
         * @returns {Promise<{ closed: true, alreadyClosed: boolean, closedAt: string|null }>}
         */
        async markReceived({ recordKind, recordId, staffId, now, requestId, auditId }) {
            const auditApplicationId = recordKind === 'online' ? recordId : null;
            const safeMetadata = JSON.stringify({
                recordKind,
                ...(recordKind === 'physical' ? { physicalIntakeId: recordId } : {}),
                closeReason: 'received',
                result: 'success'
            });
            const results = await database.batch([
                database.prepare(`
                    UPDATE missing_document_cases
                    SET closed_at = ?, closed_by_staff_id = ?, close_reason = 'received'
                    WHERE record_kind = ? AND record_id = ? AND closed_at IS NULL
                `).bind(now, staffId, recordKind, recordId),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        request_id, safe_metadata_json, created_at
                    )
                    SELECT ?, 'staff.missing_document_case_received', 'staff', ?, ?, ?, ?, ?
                    WHERE changes() = 1
                `).bind(auditId, staffId, auditApplicationId, requestId, safeMetadata, now)
            ]);
            const didClose = results[0]?.meta?.changes === 1;
            if (didClose && results[1]?.meta?.changes !== 1) {
                throw new Error('Missing document receipt audit did not complete.');
            }
            return {
                closed: true,
                alreadyClosed: !didClose,
                closedAt: didClose ? now : null
            };
        }
    });
}
