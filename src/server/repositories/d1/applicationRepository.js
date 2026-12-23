import { ApplicationConflictError, ApplicationTypeChangeBlockedError } from '../../domain/errors.js';
import { CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION } from '../../../config/constants.js';
import { normalizeStudentNumber } from './studentRepository.js';
import { mapDocumentRequirementCodeForTypeSwitch } from '../../domain/documentPolicy.js';
import { createAccessCodeRotationStatements } from './application-access-statements.js';
import { APPLICATION_OWNER_GUARD } from './application-owner-guard.js';
import { generateApplicationReference } from '../../auth/applicationAccessCode.js';
import { searchTokens } from '../../../shared/searchFold.js';
import { extractPhoneSearchDigits, hasFuzzyNameQuery, rankSimilarNameMatches } from '../../../shared/fuzzyNameMatch.js';
import { RISK_LEVELS } from '../../../shared/documentPreReviewRules.js';
import { buildReminderDueSqlPredicate, hasMissingDocumentCasesTable } from './missingDocumentsReader.js';
import { readApplicationUpdateReasons } from './applicationUpdateReasonReader.js';
import { buildNameSearchClause, buildReferenceSearchClause } from './search-fold-sql.js';
import { compareAcademicTermsDesc } from '../../../shared/academicTerm.js';

const PRE_REVIEW_LEVEL_VALUES = Object.freeze(Object.values(RISK_LEVELS));

const PUBLIC_APPLICATION_FIELDS = Object.freeze({
    applicationType: 'application_type',
    applicationRoute: 'application_route',
    addressEvidenceType: 'address_evidence_type',
    accommodationType: 'accommodation_type',
    hasResidenceCard: 'has_residence_card',
    hostIsMarried: 'host_is_married',
    hostIsTurkish: 'host_is_turkish',
    minorFamilyStatus: 'minor_family_status',
    minorParentsIdentified: 'minor_parents_identified',
    insuranceBasis: 'insurance_basis',
    transitionForeignId: 'transition_foreign_id',
    transitionCardSerial: 'transition_card_serial',
    transitionCardNumber: 'transition_card_number',
    transitionContactPreference: 'transition_contact_preference',
    transitionChangeProvince: 'transition_change_province',

    studentEmail: 'student_email',
    studentPhone: 'student_phone',
    firstName: 'first_name',
    lastName: 'last_name',
    passportNumber: 'passport_number',
    nationality: 'nationality',
    dateOfBirth: 'date_of_birth',
    residenceApplicationDate: 'residence_application_date',
    academicYearStartDate: 'academic_year_start_date',
    isUnder18: 'is_under_18',
    fingerprintStatus: 'fingerprint_status',
    fingerprintCode: 'fingerprint_code',
    declarationVersion: 'declaration_version',
    declarationAcceptedAt: 'declaration_accepted_at'
});

// The per-term unique index also names applications.student_id, so it must be recognised first.
function isTermEntitlementConflict(error) {
    return /unique constraint failed: applications\.student_id, applications\.academic_term/i.test(String(error?.message));
}

function isActiveApplicationConflict(error) {
    return !isTermEntitlementConflict(error)
        && /unique constraint failed: applications\.student_id/i.test(String(error?.message));
}

function toTermEntitlementError() {
    return new ApplicationConflictError('TERM_ENTITLEMENT_USED', 'The academic term entitlement is already used.');
}

function isReferenceConflict(error) {
    return /unique constraint failed: (applications\.)?reference_number/i.test(String(error?.message));
}

function isStudentNumberConflict(error) {
    return /unique constraint failed: (students\.)?normalized_student_number/i.test(String(error?.message));
}

const STAFF_EDITABLE_APPLICATION_COLUMNS = new Set([
    'first_name',
    'last_name',
    'student_email',
    'student_phone',
    'passport_number',
    'nationality',
    'date_of_birth',
    'residence_application_date',
    'transition_foreign_id',
    'transition_card_serial',
    'transition_card_number',
    'academic_term'
]);

/**
 * Creates the application repository for one D1 binding.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {object} Repository operations for application records.
 */
const STAFF_COUNT_CACHE_MS = 60_000;
// Per-isolate, per-binding cache of staff list totals; only the pagination label may lag by this TTL.
const staffCountCache = new WeakMap();

// Upper bound for the non-exact candidate scan; the scan is a light (id, name, updated_at) read per staff search.
const FUZZY_CANDIDATE_LIMIT = 2500;

async function isPhysicalReference(database, reference) {
    const row = await database.prepare(`
        SELECT 1 AS found FROM physical_reference_reservations WHERE tracking_reference = ?
        UNION ALL
        SELECT 1 FROM physical_intakes WHERE tracking_reference = ?
        LIMIT 1
    `).bind(reference, reference).first();
    return Boolean(row);
}

/**
 * Recovers the raw search text from a `%term%` LIKE pattern built by `escapeLikeTerm`.
 * @param {string} searchPattern LIKE pattern with optional outer `%` and escaped `\%`, `\_`, `\\`.
 * @returns {string} Unescaped search text.
 */
function rawTermFromLikePattern(searchPattern) {
    const inner = searchPattern.startsWith('%') && searchPattern.endsWith('%') && searchPattern.length >= 2
        ? searchPattern.slice(1, -1)
        : searchPattern;
    return inner.replace(/\\([%_\\])/g, '$1');
}

/**
 * Counts the exact (non-fuzzy) matches for a staff queue filter, reusing the short-lived count cache.
 * @param {D1Database} database Cloudflare D1 binding.
 * @param {{ whereClause: string, queryValues: unknown[], joinStudents: boolean }} filter Compiled filter.
 * @returns {Promise<number>} Total matching rows.
 */
async function readStaffApplicationTotal(database, { whereClause, queryValues, joinStudents }) {
    const countKey = `${whereClause}\u0000${JSON.stringify(queryValues)}`;
    let countCache = staffCountCache.get(database);
    if (!countCache) staffCountCache.set(database, countCache = new Map());
    const cached = countCache.get(countKey);
    if (cached && Date.now() - cached.at < STAFF_COUNT_CACHE_MS) return cached.total;
    // Only the search filter reads students.student_number; every other COUNT needs no join.
    const countSource = joinStudents ? 'applications JOIN students ON students.id = applications.student_id' : 'applications';
    const countResult = await database.prepare(`
        SELECT COUNT(*) AS total_items
        FROM ${countSource}
        WHERE ${whereClause}
    `).bind(...queryValues).first();
    if (countCache.size >= 50) countCache.clear();
    countCache.set(countKey, { total: countResult.total_items, at: Date.now() });
    return countResult.total_items;
}

/**
 * Lists non-exact applications whose names fuzzily match the search, best match first.
 * Exact matches are excluded in SQL so they are never listed twice.
 * @returns {Promise<Array<{ id: string, score: number, updated_at: string }>>} Ranked similar matches.
 */
async function readSimilarApplicationMatches(database, { baseWhere, baseValues, whereClause, queryValues, rawQuery }) {
    const result = await database.prepare(`
        SELECT applications.id, applications.first_name, applications.last_name, applications.updated_at
        FROM applications
        WHERE ${baseWhere}
          AND applications.id NOT IN (
              SELECT applications.id
              FROM applications
              JOIN students ON students.id = applications.student_id
              WHERE ${whereClause}
          )
        ORDER BY applications.updated_at DESC
        LIMIT ${FUZZY_CANDIDATE_LIMIT}
    `).bind(...baseValues, ...queryValues).all();
    return rankSimilarNameMatches(result.results, rawQuery);
}

/**
 * Loads full queue rows for the given applications, keeping the order of `ids`.
 * @returns {Promise<object[]>} Queue rows in `ids` order.
 */
async function readApplicationRowsByIds(database, pageRowsSql, ids) {
    const placeholders = ids.map(() => '?').join(', ');
    const result = await database.prepare(`${pageRowsSql} WHERE applications.id IN (${placeholders})`)
        .bind(...ids).all();
    const rowsById = new Map((result.results ?? []).map((row) => [row.id, row]));
    return ids.map((id) => rowsById.get(id)).filter(Boolean);
}

/** Statuses in which staff can still approve or re-request a document. */
const DOCUMENT_REVIEW_STATUSES = Object.freeze(['under_review', 'resubmission_required']);
const FINISHED_STATUSES = Object.freeze(['draft', 'completed', 'cancelled', 'rejected']);

/**
 * Adds `student_document_uploaded_at` to the rows whose student uploaded a requested document that staff has not
 * reviewed yet. One query covers the whole page, and rows untouched since submission are never looked up, so the
 * list stays cheap in D1 reads. Where documents can no longer be reviewed, only uploads of a still open
 * missing-documents case count, so closing that case clears the mark.
 */
async function withPendingStudentUploads(database, rows) {
    const candidates = rows.flatMap((row) => {
        if (!row.submitted_at || row.updated_at === row.submitted_at || FINISHED_STATUSES.includes(row.status)) return [];
        if (DOCUMENT_REVIEW_STATUSES.includes(row.status)) return [{ id: row.id, after: row.submitted_at }];
        return row.missing_document_case_id ? [{ id: row.id, after: row.missing_document_opened_at }] : [];
    });
    if (candidates.length === 0) return rows;
    const result = await database.prepare(`
        SELECT records.application_id, MAX(revisions.uploaded_at) AS uploaded_at
        FROM json_each(?) AS candidate
        CROSS JOIN document_records AS records
        CROSS JOIN document_revisions AS revisions
        WHERE records.application_id = json_extract(candidate.value, '$.id')
          AND records.review_status = 'pending'
          AND revisions.document_record_id = records.id AND revisions.is_current = 1
          AND revisions.submitted_by_type = 'student'
          AND datetime(revisions.uploaded_at) > datetime(json_extract(candidate.value, '$.after'))
        GROUP BY records.application_id
    `).bind(JSON.stringify(candidates)).all();
    const uploadedAtById = new Map((result.results ?? []).map((row) => [row.application_id, row.uploaded_at]));
    return rows.map((row) => (uploadedAtById.has(row.id)
        ? { ...row, student_document_uploaded_at: uploadedAtById.get(row.id) } : row));
}

/** Adds the staff list extras that need their own page-wide read: waiting student uploads and update reasons. */
async function withStaffListExtras(database, rows) {
    const [marked, reasons] = await Promise.all([
        withPendingStudentUploads(database, rows), readApplicationUpdateReasons(database, rows)
    ]);
    return marked.map((row) => (reasons.has(row.id) ? { ...row, update_reason: reasons.get(row.id) } : row));
}

export function createApplicationRepository(database) {
    return Object.freeze({
        /**
         * Checks whether the student's single submission for an academic term is already used, online or physical.
         * Drafts, cancelled/rejected and soft-deleted records do not consume the entitlement.
         * @param {{studentNumber: string, academicTerm: string|null, excludeApplicationId?: string|null}} input Student, term, and the application being submitted.
         * @returns {Promise<boolean>} True when another online or physical record holds the term.
         */
        async hasConsumedAcademicTerm({ studentNumber, academicTerm, excludeApplicationId = null }) {
            if (!academicTerm || typeof studentNumber !== 'string') return false;
            let normalizedStudentNumber;
            try {
                normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            } catch {
                return false;
            }
            const online = await database.prepare(`
                SELECT 1 AS found
                FROM applications
                JOIN students ON students.id = applications.student_id
                WHERE students.normalized_student_number = ?
                  AND applications.academic_term = ?
                  AND applications.status NOT IN ('draft', 'cancelled', 'rejected')
                  AND applications.id <> ?
                  AND NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id)
                LIMIT 1
            `).bind(normalizedStudentNumber, academicTerm, excludeApplicationId ?? '').first();
            if (online) return true;
            const physical = await database.prepare(`
                SELECT 1 AS found
                FROM physical_intakes
                WHERE student_number = ?
                  AND academic_term = ?
                  AND deleted_at IS NULL
                  AND status NOT IN ('rejected', 'cancelled')
                  AND processing_closed_at IS NULL
                LIMIT 1
            `).bind(normalizedStudentNumber, academicTerm).first();
            return Boolean(physical);
        },
        async createDraft({ applicationId, studentId, studentNumber, applicationType, applicationRoute = 'standard', studentEmail, studentPhone, academicTerm = null }) {
            const normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            const statements = [
                database.prepare(`
                    INSERT INTO students (id, student_number, normalized_student_number)
                    VALUES (?, ?, ?)
                    ON CONFLICT(normalized_student_number) DO NOTHING
                `).bind(studentId, studentNumber.trim(), normalizedStudentNumber),
                database.prepare(`
                    INSERT INTO applications (
                        id, student_id, application_type, application_route, student_email, student_phone, retention_due_at, academic_term
                    )
                    SELECT ?, id, ?, ?, ?, ?, datetime('now', '+30 days'), ?
                    FROM students WHERE normalized_student_number = ?
                `).bind(applicationId, applicationType, applicationRoute, studentEmail, studentPhone, academicTerm, normalizedStudentNumber)
            ];

            try {
                const results = await database.batch(statements);
                if (results[1]?.meta?.changes !== 1) throw new Error('Application insert did not create a row.');
            } catch (error) {
                if (isActiveApplicationConflict(error)) throw new ApplicationConflictError();
                throw error;
            }

            return this.findById(applicationId);
        },
        async createDraftWithSession({
            applicationId, studentId, studentNumber, applicationType, applicationRoute = 'standard', studentEmail, studentPhone,
            academicTerm = null,
            sessionId, tokenHash, expiresAt, createdAt, auditEventId, requestId,
            referenceNumber = null, accessCodeHash = null
        }) {
            const normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            const maxRetries = referenceNumber ? 1 : 5;

            for (let attempt = 0; attempt < maxRetries; attempt++) {
                const finalReference = referenceNumber || generateApplicationReference(new Date(createdAt));
                // In-person receipts share this format; one code must never belong to two students.
                if (!referenceNumber && await isPhysicalReference(database, finalReference)) continue;
                const statements = [
                    database.prepare(`
                        INSERT INTO students (id, student_number, normalized_student_number)
                        VALUES (?, ?, ?)
                        ON CONFLICT(normalized_student_number) DO NOTHING
                    `).bind(studentId, studentNumber.trim(), normalizedStudentNumber),
                    database.prepare(`
                        INSERT INTO applications (
                            id, student_id, reference_number, access_code_hash, access_code_created_at,
                            access_code_version, lock_version, application_type, application_route, student_email, student_phone, retention_due_at,
                            academic_term
                        )
                        SELECT ?, id, ?, ?, ?, 1, 1, ?, ?, ?, ?, datetime(?, '+30 days'), ?
                        FROM students WHERE normalized_student_number = ?
                    `).bind(applicationId, finalReference, accessCodeHash, createdAt, applicationType, applicationRoute, studentEmail, studentPhone, createdAt, academicTerm, normalizedStudentNumber),
                    database.prepare(`
                        INSERT INTO application_sessions (id, application_id, token_hash, expires_at, created_at)
                        VALUES (?, ?, ?, ?, ?)
                    `).bind(sessionId, applicationId, tokenHash, expiresAt, createdAt),
                    database.prepare(`
                        INSERT INTO audit_events (id, event_type, actor_type, application_id, request_id, safe_metadata_json)
                        SELECT ?, 'application.draft_created', 'student', ?, ?, '{}'
                        WHERE EXISTS (SELECT 1 FROM applications WHERE id = ?)
                    `).bind(auditEventId, applicationId, requestId, applicationId)
                ];

                try {
                    const results = await database.batch(statements);
                    if (results[1]?.meta?.changes !== 1 || results[2]?.meta?.changes !== 1 || results[3]?.meta?.changes !== 1) {
                        throw new Error('Application, session, and audit transaction did not complete.');
                    }
                    return this.findById(applicationId);
                } catch (error) {
                    if (isActiveApplicationConflict(error)) throw new ApplicationConflictError();
                    if (isReferenceConflict(error) && !referenceNumber && attempt < maxRetries - 1) {
                        continue;
                    }
                    throw error;
                }
            }
            throw new Error('No unused application reference could be generated.');
        },
        async findByReferenceNumber(referenceNumber) {
            if (!referenceNumber) return null;
            const normalizedRef = referenceNumber.trim().toUpperCase();
            return database.prepare(`
                SELECT base.*, base.contact_acknowledgement_accepted_at IS NOT NULL AS contact_acknowledgement_accepted_current
                FROM (
                    SELECT applications.*, students.student_number,
                        (
                            SELECT audit_events.created_at FROM audit_events
                            WHERE audit_events.application_id = applications.id
                              AND audit_events.event_type = 'application.contact_responsibility_accepted'
                              AND json_extract(audit_events.safe_metadata_json, '$.version') = ?
                            ORDER BY audit_events.created_at DESC LIMIT 1
                        ) AS contact_acknowledgement_accepted_at
                    FROM applications
                    JOIN students ON students.id = applications.student_id
                    WHERE UPPER(applications.reference_number) = ?
                ) AS base
            `).bind(CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION, normalizedRef).first();
        },
        async updateAccessCode(input) {
            const results = await database.batch(createAccessCodeRotationStatements(database, input));
            if (results[0]?.meta?.changes !== 1) return null;
            return this.findById(input.applicationId);
        },
        async findById(applicationId) {
            return database.prepare(`
                SELECT base.*, base.contact_acknowledgement_accepted_at IS NOT NULL AS contact_acknowledgement_accepted_current
                FROM (
                    SELECT applications.*, students.student_number,
                        (
                            SELECT audit_events.created_at FROM audit_events
                            WHERE audit_events.application_id = applications.id
                              AND audit_events.event_type = 'application.contact_responsibility_accepted'
                              AND json_extract(audit_events.safe_metadata_json, '$.version') = ?
                            ORDER BY audit_events.created_at DESC LIMIT 1
                        ) AS contact_acknowledgement_accepted_at
                    FROM applications
                    JOIN students ON students.id = applications.student_id
                    WHERE applications.id = ?
                ) AS base
            `).bind(CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION, applicationId).first();
        },
        async findTrackableByStudentNumber(studentNumber) {
            const normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            const selected = await database.prepare(`
                SELECT applications.id
                FROM applications
                JOIN students ON students.id = applications.student_id
                WHERE students.normalized_student_number = ?
                  AND applications.status <> 'draft'
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                ORDER BY
                    CASE
                        WHEN applications.status IN ('completed', 'cancelled', 'rejected') THEN 2
                        WHEN applications.status = 'migration_approved' THEN 1
                        ELSE 0
                    END,
                    applications.updated_at DESC,
                    applications.created_at DESC,
                    applications.id DESC
                LIMIT 1
            `).bind(normalizedStudentNumber).first();
            if (!selected) return null;
            return this.findById(selected.id);
        },
        async findTrackableByReferenceNumber(referenceNumber) {
            if (typeof referenceNumber !== 'string') return null;
            const normalizedReference = referenceNumber.trim().toUpperCase();
            const selected = await database.prepare(`
                SELECT applications.id
                FROM applications
                WHERE UPPER(applications.reference_number) = ?
                  AND applications.status <> 'draft'
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                LIMIT 1
            `).bind(normalizedReference).first();
            if (!selected) return null;
            return this.findById(selected.id);
        },
        async queryStaffApplications({ statuses, isDraft = false, migrationMissingDocuments = false, searchPattern, searchNameTokens, rawSearchTerm = null, submittedAtFrom = null, submittedAtUntil = null, hasNote = null, preReview = 'all', reminder = 'all', academicTerm = 'all', nowMs = null, pageSize, offset }) {
            const hasMissingDocsTable = await hasMissingDocumentCasesTable(database);
            // Per-term totals ignore every queue filter: non-draft, non-deleted online applications only.
            const termCountRows = await database.prepare(`
                SELECT applications.academic_term AS academic_term, COUNT(*) AS count
                FROM applications
                WHERE applications.status <> 'draft'
                  AND applications.academic_term IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id)
                GROUP BY applications.academic_term
            `).all();
            const termCounts = (termCountRows.results ?? [])
                .map((row) => ({ academic_term: row.academic_term, count: Number(row.count) }))
                .sort((a, b) => compareAcademicTermsDesc(a.academic_term, b.academic_term));
            // Global pre-review progress ignores the queue filters but matches the non-draft online queue base:
            // drafts and soft-deleted applications are excluded. It is one small aggregate and is not cached,
            // so a pre-review saved a moment ago is reflected in the very next queue response.
            // The per-level counts come from the same single scan, so clean + warning + high_risk always equals scanned.
            const progressRow = await database.prepare(`
                SELECT COUNT(*) AS total,
                       COUNT(pre_review_level) AS scanned,
                       SUM(CASE WHEN pre_review_level = 'clean' THEN 1 ELSE 0 END) AS clean,
                       SUM(CASE WHEN pre_review_level = 'warning' THEN 1 ELSE 0 END) AS warning,
                       SUM(CASE WHEN pre_review_level = 'high_risk' THEN 1 ELSE 0 END) AS high_risk
                FROM applications
                WHERE applications.status <> 'draft'
                  AND NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id)
            `).first();
            const preReviewProgress = {
                scanned: Number(progressRow?.scanned ?? 0),
                total: Number(progressRow?.total ?? 0),
                clean: Number(progressRow?.clean ?? 0),
                warning: Number(progressRow?.warning ?? 0),
                highRisk: Number(progressRow?.high_risk ?? 0)
            };
            if (reminder === 'due' && !hasMissingDocsTable) {
                return { totalItems: 0, items: [], preReviewProgress, termCounts };
            }
            const conditions = [
                isDraft ? "applications.status = 'draft'" : "applications.status <> 'draft'",
                'NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id=applications.id)'
            ];
            const queryValues = [];
            if (academicTerm && academicTerm !== 'all') {
                conditions.push('applications.academic_term = ?');
                queryValues.push(academicTerm);
            }
            if (statuses?.length) {
                conditions.push(`applications.status IN (${statuses.map(() => '?').join(', ')})`);
                queryValues.push(...statuses);
            }
            if (migrationMissingDocuments) {
                conditions.push("applications.status = 'sent_to_migration'");
                conditions.push(`EXISTS (
                    SELECT 1 FROM migration_office_states AS mos
                    WHERE mos.record_kind = 'online'
                      AND mos.record_id = applications.id
                      AND mos.state = 'missing_documents'
                )`);
            }
            if (submittedAtFrom) {
                conditions.push(isDraft ? 'applications.created_at >= ?' : 'applications.submitted_at >= ?');
                queryValues.push(submittedAtFrom);
            }
            if (submittedAtUntil) {
                conditions.push(isDraft ? 'applications.created_at < ?' : 'applications.submitted_at < ?');
                queryValues.push(submittedAtUntil);
            }
            const noteExistsClause = "EXISTS (SELECT 1 FROM staff_record_notes AS notes WHERE notes.record_kind = 'online' AND notes.record_id = applications.id)";
            if (hasNote === 'yes') {
                conditions.push(noteExistsClause);
            } else if (hasNote === 'no') {
                conditions.push(`NOT ${noteExistsClause}`);
            }
            if (preReview === 'unscanned') {
                conditions.push('applications.pre_review_level IS NULL');
            } else if (preReview !== null && preReview !== undefined && preReview !== 'all') {
                if (!PRE_REVIEW_LEVEL_VALUES.includes(preReview)) throw new TypeError('Unexpected pre-review filter.');
                conditions.push('applications.pre_review_level = ?');
                queryValues.push(preReview);
            }
            if (reminder === 'due') {
                const reminderPredicate = buildReminderDueSqlPredicate('mdc', nowMs ?? Date.now());
                conditions.push(`EXISTS (
                    SELECT 1 FROM missing_document_cases AS mdc
                    WHERE mdc.record_kind = 'online'
                      AND mdc.record_id = applications.id
                      AND mdc.closed_at IS NULL
                      AND ${reminderPredicate.sql}
                )`);
                queryValues.push(...reminderPredicate.bindings);
            }
            // Everything above is a non-search filter; the fuzzy fallback re-applies it without the search clause.
            const baseWhere = conditions.join(' AND ');
            const baseValues = [...queryValues];
            const rawQuery = searchPattern ? (rawSearchTerm ?? rawTermFromLikePattern(searchPattern)) : '';
            if (searchPattern) {
                const tokens = Array.isArray(searchNameTokens) ? searchNameTokens : searchTokens(rawQuery);
                const referenceClause = buildReferenceSearchClause('applications.reference_number', rawQuery, searchPattern);
                // Keep literal LIKE on the 3 code columns; fold only name columns (at most 10 bindings total, well under D1's 100-param limit).
                const searchClauses = [
                    referenceClause.sql,
                    "students.student_number LIKE ? ESCAPE '\\'",
                    "COALESCE(applications.passport_number, '') LIKE ? ESCAPE '\\'"
                ];
                const searchBindings = [referenceClause.binding, searchPattern, searchPattern];
                const phoneDigits = extractPhoneSearchDigits(rawQuery);
                if (phoneDigits) {
                    searchClauses.push("REPLACE(REPLACE(REPLACE(REPLACE(COALESCE(applications.student_phone, ''), ' ', ''), '-', ''), '(', ''), ')', '') LIKE ? ESCAPE '\\'");
                    searchBindings.push(`%${phoneDigits}`);
                }
                const nameClause = buildNameSearchClause({
                    firstNameColumn: 'applications.first_name',
                    lastNameColumn: 'applications.last_name',
                    tokens
                });
                if (nameClause) {
                    searchClauses.push(`(${nameClause.sql})`);
                    searchBindings.push(...nameClause.bindings);
                }
                conditions.push(`(${searchClauses.join(' OR ')})`);
                queryValues.push(...searchBindings);
            }
            const whereClause = conditions.join(' AND ');
            const missingDocSelect = hasMissingDocsTable
                ? `mdc.id AS missing_document_case_id,
                       mdc.opened_at AS missing_document_opened_at,
                       mdc.last_message_at AS missing_document_last_message_at`
                : `NULL AS missing_document_case_id,
                       NULL AS missing_document_opened_at,
                       NULL AS missing_document_last_message_at`;
            const missingDocJoin = hasMissingDocsTable
                ? `LEFT JOIN missing_document_cases AS mdc
                  ON mdc.record_kind = 'online'
                 AND mdc.record_id = applications.id
                 AND mdc.closed_at IS NULL`
                : '';
            const pageRowsSql = `
                SELECT applications.id, applications.reference_number, students.student_number, applications.passport_number AS passport_number, applications.first_name,
                       applications.last_name, applications.application_type, applications.application_route, applications.status,
                       applications.submitted_at, applications.created_at, applications.updated_at, applications.academic_term,
                       applications.pre_review_level, applications.pre_review_summary_json, applications.pre_review_updated_at,
                       application_spreadsheet_records.state AS spreadsheet_state,
                       application_spreadsheet_records.sheet_name AS spreadsheet_sheet_name,
                       mos.state AS migration_office_state,
                       mos.note AS migration_office_note,
                       mos.deadline AS migration_office_deadline,
                       ${missingDocSelect}
                FROM applications
                JOIN students ON students.id = applications.student_id
                LEFT JOIN application_spreadsheet_records ON application_spreadsheet_records.application_id=applications.id
                LEFT JOIN migration_office_states AS mos ON mos.record_kind = 'online' AND mos.record_id = applications.id
                ${missingDocJoin}
            `;
            const pageResult = await database.prepare(`${pageRowsSql}
                WHERE ${whereClause}
                ORDER BY applications.updated_at DESC, applications.created_at DESC, applications.id DESC
                LIMIT ? OFFSET ?
            `).bind(...queryValues, pageSize, offset).all();
            // A short first page already is the whole exact result set; skip the full-table COUNT scan.
            const exactTotal = offset === 0 && pageResult.results.length < pageSize
                ? pageResult.results.length
                : await readStaffApplicationTotal(database, { whereClause, queryValues, joinStudents: Boolean(searchPattern) });
            // Similar matches follow the exact ones; the lightweight name scan only runs for letter-bearing searches.
            const similarMatches = searchPattern && hasFuzzyNameQuery(rawQuery)
                ? await readSimilarApplicationMatches(database, { baseWhere, baseValues, whereClause, queryValues, rawQuery })
                : [];
            if (similarMatches.length === 0) {
                return { totalItems: exactTotal, items: await withStaffListExtras(database, pageResult.results), preReviewProgress, termCounts };
            }
            const similarStart = Math.max(0, offset - exactTotal);
            const similarSlots = pageSize - pageResult.results.length;
            const similarIds = similarMatches.slice(similarStart, similarStart + similarSlots).map((match) => match.id);
            const similarRows = similarIds.length > 0 ? await readApplicationRowsByIds(database, pageRowsSql, similarIds) : [];
            return {
                totalItems: exactTotal + similarMatches.length,
                items: await withStaffListExtras(database,
                    [...pageResult.results, ...similarRows.map((row) => ({ ...row, search_match_type: 'similar' }))]),
                preReviewProgress,
                termCounts
            };
        },
        async acceptContactResponsibilityAcknowledgement({ applicationId, version, acceptedAt, requestId }) {
            const eventId = `${applicationId}:contact-responsibility:${version}`;
            await database.prepare(`
                INSERT OR IGNORE INTO audit_events (
                    id, event_type, actor_type, application_id, request_id, safe_metadata_json, created_at
                )
                SELECT ?, 'application.contact_responsibility_accepted', 'student', ?, ?, json_object('version', ?), ?
                WHERE EXISTS (
                    SELECT 1 FROM applications
                    WHERE id = ? AND status = 'draft'
                      AND length(trim(COALESCE(student_email, ''))) > 0
                      AND length(trim(COALESCE(student_phone, ''))) > 0
                )
            `).bind(eventId, applicationId, requestId, version, acceptedAt, applicationId).run();
            const existingEvent = await database.prepare(`
                SELECT id FROM audit_events
                WHERE id = ? AND application_id = ?
                  AND event_type = 'application.contact_responsibility_accepted'
            `).bind(eventId, applicationId).first();
            return existingEvent ? this.findById(applicationId) : null;
        },
        /** Reads why the application was last updated. @returns {Promise<string|null>} Reason code or null. */
        async readUpdateReason(application) {
            return (await readApplicationUpdateReasons(database, [application])).get(application.id) ?? null;
        },
        async findCurrentStatusById(applicationId) {
            return database.prepare(`
                SELECT status, application_type, application_route, updated_at, lock_version
                FROM applications
                WHERE id = ?
            `).bind(applicationId).first();
        },
        async submitDraft({ applicationId, expectedLockVersion = null, ownerSessionId = null, requiredDocumentCodes = [], submittedAt, academicTerm = null, auditEventId, requestId }) {
            let results;
            try {
                results = await database.batch([
                database.prepare(`
                    UPDATE applications
                    SET status = 'under_review', submitted_at = ?, updated_at = ?, last_activity_at = ?,
                        terminal_at = NULL, retention_due_at = NULL, academic_term = COALESCE(?, academic_term)
                    WHERE id = ? AND status = 'draft'
                      AND (? IS NULL OR lock_version = ?)
                      AND (? IS NULL OR EXISTS (
                        SELECT 1 FROM application_sessions AS sessions
                        WHERE sessions.id = ? AND sessions.application_id = applications.id
                          AND sessions.revoked_at IS NULL AND sessions.expires_at > ?
                      ))
                      AND NOT EXISTS (
                        SELECT 1 FROM document_requirements AS required
                        WHERE required.application_type = applications.application_type
                          AND required.is_active = 1 AND required.is_required = 1
                          AND EXISTS (SELECT 1 FROM json_each(?) selected WHERE selected.value = required.code)
                          AND NOT EXISTS (
                            SELECT 1 FROM document_records AS records
                            JOIN document_revisions AS revisions ON revisions.document_record_id = records.id
                            JOIN document_revision_files AS files ON files.revision_id = revisions.id
                            JOIN upload_intents AS intents ON intents.revision_file_id = files.id
                            WHERE records.application_id = applications.id
                              AND records.requirement_id = required.id
                              AND revisions.is_current = 1 AND revisions.status IN ('submitted','approved')
                              AND files.upload_status = 'finalized' AND files.scan_status IN ('pending','clean')
                              AND (files.cleanup_status IS NULL OR files.cleanup_status = 'none')
                              AND intents.status = 'completed'
                          )
                      )
                `).bind(submittedAt, submittedAt, submittedAt, academicTerm, applicationId, expectedLockVersion,
                    expectedLockVersion, ownerSessionId, ownerSessionId, submittedAt,
                    JSON.stringify(requiredDocumentCodes)),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, application_id, request_id, safe_metadata_json, created_at
                    ) SELECT ?, 'application.submitted', 'student', ?, ?, '{"applicationStatus":"under_review"}', ?
                    WHERE changes() = 1
                `).bind(auditEventId, applicationId, requestId, submittedAt)
                ]);
            } catch (error) {
                if (isTermEntitlementConflict(error)) throw toTermEntitlementError();
                throw error;
            }
            if (results[0]?.meta?.changes !== 1) return null;
            if (results[1]?.meta?.changes !== 1) throw new Error('Application submit audit did not complete.');
            return this.findById(applicationId);
        },
        async acceptDeclaration({ applicationId, version, acceptedAt, auditEventId, requestId }) {
            const results = await database.batch([
                database.prepare(`
                    UPDATE applications
                    SET declaration_version = ?, declaration_accepted_at = ?,
                        updated_at = ?, last_activity_at = ?
                    WHERE id = ? AND status = 'draft'
                `).bind(version, acceptedAt, acceptedAt, acceptedAt, applicationId),
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, application_id, request_id, safe_metadata_json, created_at
                    ) SELECT ?, 'application.declaration_accepted', 'student', ?, ?, ?, ?
                    WHERE changes() = 1
                `).bind(auditEventId, applicationId, requestId, JSON.stringify({ version }), acceptedAt)
            ]);
            if (results[0]?.meta?.changes !== 1) return null;
            if (results[1]?.meta?.changes !== 1) throw new Error('Declaration acceptance audit did not complete.');
            return this.findById(applicationId);
        },
        async findActiveByStudentNumber(studentNumber) {
            const normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            return database.prepare(`
                SELECT applications.id, applications.status, applications.application_type, applications.application_route
                FROM applications
                JOIN students ON students.id = applications.student_id
                WHERE students.normalized_student_number = ?
                  AND applications.status NOT IN ('migration_approved', 'completed', 'cancelled', 'rejected')
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                LIMIT 1
            `).bind(normalizedStudentNumber).first();
        },
        async findRecoverableByStudentNumber(studentNumber) {
            if (typeof studentNumber !== 'string') return null;
            let normalizedStudentNumber;
            try {
                normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            } catch {
                return null;
            }
            // Önce açık başvuru, yoksa en yeni migration_approved (kapalı sayılsa da erişim kurtarma için korunur).
            return database.prepare(`
                SELECT applications.id, applications.reference_number, applications.student_email,
                       applications.student_phone, applications.access_code_version,
                       applications.status, students.student_number,
                       notification_preferences.whatsapp_consent_language AS language
                FROM applications
                JOIN students ON students.id = applications.student_id
                LEFT JOIN notification_preferences ON notification_preferences.application_id = applications.id
                WHERE students.normalized_student_number = ?
                  AND applications.status NOT IN ('completed', 'cancelled', 'rejected')
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                ORDER BY
                    CASE WHEN applications.status = 'migration_approved' THEN 1 ELSE 0 END,
                    applications.updated_at DESC,
                    applications.created_at DESC,
                    applications.id DESC
                LIMIT 1
            `).bind(normalizedStudentNumber).first();
        },
        /**
         * Pasaport numarasına uyan, taslak olmayan ve silinmemiş başvuruların başvuru numaralarını döndürür.
         * @param {string} passportNumber Aday pasaport numarası.
         * @returns {Promise<string[]>} En çok 3 başvuru numarası.
         */
        async findTrackableReferenceNumbersByPassport(passportNumber) {
            if (typeof passportNumber !== 'string' || !passportNumber.trim()) return [];
            const result = await database.prepare(`
                SELECT applications.reference_number
                FROM applications
                WHERE upper(trim(applications.passport_number)) = ?
                  AND applications.reference_number IS NOT NULL
                  AND applications.status <> 'draft'
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_deletions.application_id = applications.id
                  )
                ORDER BY applications.updated_at DESC
                LIMIT 3
            `).bind(passportNumber.trim().toUpperCase()).all();
            return (result.results ?? []).map((row) => row.reference_number);
        },
        /**
         * Başvuruda kayıtlı öğrenci telefonunu yalnızca personel karşılaştırması için okur.
         * @param {string} referenceNumber ITU başvuru numarası.
         * @returns {Promise<string|null>} Kayıtlı telefon veya null.
         */
        async findStudentPhoneByReferenceNumber(referenceNumber) {
            if (typeof referenceNumber !== 'string') return null;
            const row = await database.prepare(
                'SELECT student_phone FROM applications WHERE upper(reference_number) = ? LIMIT 1'
            ).bind(referenceNumber.trim().toUpperCase()).first();
            return row?.student_phone ?? null;
        },
        async hasOtherActiveApplicationForPassportIdentity(passportNumber, dateOfBirth, applicationId) {
            if (typeof passportNumber !== 'string' || !passportNumber.trim() || !dateOfBirth) return false;
            const normalizedPassportNumber = passportNumber.trim().toUpperCase();
            const match = await database.prepare(`
                SELECT 1 AS found
                FROM applications
                WHERE upper(trim(passport_number)) = ?
                  AND date_of_birth = ?
                  AND id <> ?
                  AND status NOT IN ('completed', 'cancelled', 'rejected')
                  AND (
                      status <> 'migration_approved'
                      OR academic_term = (SELECT current.academic_term FROM applications AS current WHERE current.id = ?)
                  )
                LIMIT 1
            `).bind(normalizedPassportNumber, dateOfBirth, applicationId, applicationId).first();
            return Boolean(match);
        },
        async updateDraft(applicationId, changes, auditContext = null, expectedLockVersion = null) {
            const fields = Object.entries(changes)
                .filter(([key]) => Object.hasOwn(PUBLIC_APPLICATION_FIELDS, key));
            if (fields.length === 0) return this.findById(applicationId);

            const requestedType = changes.applicationType;
            const requestedRoute = changes.applicationRoute;
            const ownerSessionId = auditContext?.ownerSessionId || null;
            const writeAuthority = { expectedLockVersion, ownerSessionId };
            if (requestedType === undefined && requestedRoute === undefined) return this.updateDraftFields(applicationId, fields, writeAuthority);

            const currentApplication = await this.findById(applicationId);
            if (!currentApplication || currentApplication.status !== 'draft') return null;
            if (expectedLockVersion !== null && expectedLockVersion !== undefined && currentApplication.lock_version !== expectedLockVersion) {
                throw new ApplicationConflictError('APPLICATION_UPDATE_CONFLICT');
            }
            const targetType = requestedType ?? currentApplication.application_type;
            const targetRoute = requestedRoute ?? currentApplication.application_route ?? 'standard';
            const isTypeChanged = targetType !== currentApplication.application_type;
            const isRouteChanged = targetRoute !== (currentApplication.application_route ?? 'standard');
            if (!isTypeChanged && !isRouteChanged) {
                return this.updateDraftFields(applicationId, fields.filter(([key]) => !['applicationType', 'applicationRoute'].includes(key)), writeAuthority);
            }
            if (!auditContext?.auditEventId || !auditContext?.requestId) throw new TypeError('Application type changes require audit context.');

            const remaps = isTypeChanged ? await this.readDocumentRequirementRemaps(applicationId, targetType) : [];
            const expectedDocumentRecordCount = isTypeChanged
                ? remaps.length
                : (await database.prepare('SELECT COUNT(*) AS total FROM document_records WHERE application_id=?')
                    .bind(applicationId).first()).total;
            const assignments = fields.map(([key]) => `${PUBLIC_APPLICATION_FIELDS[key]} = ?`);
            assignments.push('lock_version = lock_version + 1');
            const values = fields.map(([, value]) => value);
            const applicationUpdateIndex = remaps.length + 1;
            const statements = [database.prepare('PRAGMA defer_foreign_keys = ON')];
            remaps.forEach((remap) => statements.push(database.prepare(`
                UPDATE document_records
                SET requirement_id = ?, application_type = ?
                WHERE id = ? AND application_id = ?
                  AND requirement_id = ? AND application_type = ?
                  AND EXISTS (SELECT 1 FROM applications WHERE id=? AND status='draft'
                    AND (? IS NULL OR lock_version=?) AND ${APPLICATION_OWNER_GUARD})
            `).bind(
                remap.targetRequirementId, targetType, remap.recordId, applicationId,
                remap.currentRequirementId, currentApplication.application_type, applicationId, expectedLockVersion, expectedLockVersion,
                ownerSessionId, ownerSessionId
            )));
            statements.push(database.prepare(`
                UPDATE applications
                SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP,
                    last_activity_at = CURRENT_TIMESTAMP,
                    retention_due_at = datetime('now', '+30 days')
                WHERE id = ? AND status = 'draft' AND application_type = ?
                  AND (? IS NULL OR lock_version=?)
                  AND ${APPLICATION_OWNER_GUARD}
                  AND (SELECT COUNT(*) FROM document_records WHERE application_id = ?) = ?
                  AND NOT EXISTS (
                      SELECT 1 FROM document_records AS records
                      JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                      WHERE records.application_id = ?
                        AND (records.application_type <> ? OR requirements.application_type <> ?)
                  )
            `).bind(
                ...values, applicationId, currentApplication.application_type, expectedLockVersion, expectedLockVersion,
                ownerSessionId, ownerSessionId,
                applicationId, expectedDocumentRecordCount, applicationId, targetType, targetType
            ));
            statements.push(database.prepare(`
                INSERT INTO audit_events (
                    id, event_type, actor_type, application_id, request_id, safe_metadata_json
                ) SELECT ?, 'application.application_type_changed', 'student', ?, ?, ?
                WHERE changes() = 1
            `).bind(
                auditContext.auditEventId,
                applicationId,
                auditContext.requestId,
                JSON.stringify({
                    previous_application_type: currentApplication.application_type,
                    new_application_type: targetType,
                    ...(isRouteChanged ? {
                        previous_application_route: currentApplication.application_route ?? 'standard',
                        new_application_route: targetRoute
                    } : {})
                })
            ));
            const results = await database.batch(statements);
            if (results[applicationUpdateIndex]?.meta?.changes !== 1 && expectedLockVersion !== null) {
                throw new ApplicationConflictError('APPLICATION_UPDATE_CONFLICT');
            }
            if (results[applicationUpdateIndex]?.meta?.changes !== 1) return null;
            if (results[applicationUpdateIndex + 1]?.meta?.changes !== 1) throw new Error('Application type change audit did not complete.');
            return this.findById(applicationId);
        },
        async updateDraftFields(applicationId, fields, { expectedLockVersion = null, ownerSessionId = null } = {}) {
            if (fields.length === 0) return this.findById(applicationId);

            const assignments = fields.map(([key]) => `${PUBLIC_APPLICATION_FIELDS[key]} = ?`);
            assignments.push('lock_version = lock_version + 1');
            const values = fields.map(([, value]) => value);
            let whereClause = `id = ? AND status = 'draft' AND ${APPLICATION_OWNER_GUARD}`;
            const whereValues = [applicationId, ownerSessionId, ownerSessionId];
            if (expectedLockVersion !== null && expectedLockVersion !== undefined) {
                whereClause += ' AND lock_version = ?';
                whereValues.push(expectedLockVersion);
            }
            const result = await database.prepare(`
                UPDATE applications
                SET ${assignments.join(', ')}, updated_at = CURRENT_TIMESTAMP,
                    last_activity_at = CURRENT_TIMESTAMP,
                    retention_due_at = datetime('now', '+30 days')
                WHERE ${whereClause}
            `).bind(...values, ...whereValues).run();
            if (result.meta.changes === 0 && expectedLockVersion !== null && expectedLockVersion !== undefined) {
                throw new ApplicationConflictError('APPLICATION_UPDATE_CONFLICT');
            }
            return result.meta.changes === 1 ? this.findById(applicationId) : null;
        },
        async changeDraftStudentNumber({ applicationId, studentId, studentNumber, expectedLockVersion = null, ownerSessionId = null }) {
            const normalizedStudentNumber = normalizeStudentNumber(studentNumber);
            const current = await this.findById(applicationId);
            if (!current || current.status !== 'draft') return null;
            if (expectedLockVersion !== null && expectedLockVersion !== undefined && current.lock_version !== expectedLockVersion) {
                throw new ApplicationConflictError('APPLICATION_UPDATE_CONFLICT');
            }
            const oldStudent = await database.prepare('SELECT id FROM students WHERE id = (SELECT student_id FROM applications WHERE id = ?)')
                .bind(applicationId).first();
            let lockClause = '';
            const lockValues = [];
            if (expectedLockVersion !== null && expectedLockVersion !== undefined) {
                lockClause = ' AND lock_version = ?';
                lockValues.push(expectedLockVersion);
            }
            const statements = [
                database.prepare(`
                    INSERT INTO students (id, student_number, normalized_student_number)
                    VALUES (?, ?, ?)
                    ON CONFLICT(normalized_student_number) DO NOTHING
                `).bind(studentId, studentNumber.trim(), normalizedStudentNumber),
                database.prepare(`
                    UPDATE applications
                    SET student_id = (SELECT id FROM students WHERE normalized_student_number = ?),
                        lock_version = lock_version + 1, updated_at = CURRENT_TIMESTAMP,
                        last_activity_at = CURRENT_TIMESTAMP,
                        retention_due_at = datetime('now', '+30 days')
                    WHERE id = ? AND status = 'draft'${lockClause} AND ${APPLICATION_OWNER_GUARD}
                `).bind(normalizedStudentNumber, applicationId, ...lockValues, ownerSessionId, ownerSessionId)
            ];
            if (oldStudent?.id) {
                // Remove the mistyped student record once nothing references it anymore.
                statements.push(database.prepare(`
                    DELETE FROM students
                    WHERE id = ? AND NOT EXISTS (SELECT 1 FROM applications WHERE student_id = students.id)
                `).bind(oldStudent.id));
            }
            let results;
            try {
                results = await database.batch(statements);
            } catch (error) {
                if (isActiveApplicationConflict(error)) throw new ApplicationConflictError();
                throw error;
            }
            if (results[1]?.meta?.changes !== 1) {
                if (expectedLockVersion !== null && expectedLockVersion !== undefined) {
                    throw new ApplicationConflictError('APPLICATION_UPDATE_CONFLICT');
                }
                return null;
            }
            return this.findById(applicationId);
        },
        async readDocumentRequirementRemaps(applicationId, targetApplicationType) {
            const records = await database.prepare(`
                SELECT records.id AS record_id, records.requirement_id, requirements.code
                FROM document_records AS records
                JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
                WHERE records.application_id = ?
                ORDER BY records.id
            `).bind(applicationId).all();
            const remaps = [];
            for (const record of records.results) {
                const targetCode = mapDocumentRequirementCodeForTypeSwitch(record.code);
                if (!targetCode) throw new ApplicationTypeChangeBlockedError();
                const targetRequirement = await database.prepare(`
                    SELECT id, application_type FROM document_requirements
                    WHERE code = ? AND application_type = ?
                `).bind(targetCode, targetApplicationType).first();
                if (!targetRequirement || targetRequirement.application_type !== targetApplicationType) {
                    throw new ApplicationTypeChangeBlockedError();
                }
                remaps.push({
                    recordId: record.record_id,
                    currentRequirementId: record.requirement_id,
                    targetRequirementId: targetRequirement.id
                });
            }
            return remaps;
        },
        async updateStaffEditableFields({
            applicationId,
            expectedLockVersion,
            expectedStatus,
            studentNumber = null,
            applicationChanges = {},
            changedFields = [],
            staffId,
            now,
            requestId,
            auditId
        }) {
            const changeEntries = Object.entries(applicationChanges)
                .filter(([column]) => STAFF_EDITABLE_APPLICATION_COLUMNS.has(column));
            if (changeEntries.length !== Object.keys(applicationChanges).length) {
                throw new TypeError('Unexpected column in staff editable field update.');
            }
            if (studentNumber === null && changeEntries.length === 0) {
                return this.findById(applicationId);
            }

            let normalizedStudentNumber = null;
            if (studentNumber !== null) {
                normalizedStudentNumber = normalizeStudentNumber(studentNumber);
                const currentApplicationRow = await database.prepare(
                    'SELECT student_id FROM applications WHERE id = ?'
                ).bind(applicationId).first();
                const existingStudent = await database.prepare(
                    'SELECT id FROM students WHERE normalized_student_number = ?'
                ).bind(normalizedStudentNumber).first();
                if (currentApplicationRow && existingStudent && existingStudent.id !== currentApplicationRow.student_id) {
                    throw new ApplicationConflictError('STUDENT_NUMBER_IN_USE');
                }
            }

            const termChange = changeEntries.find(([column]) => column === 'academic_term');
            if (termChange) {
                // The unique index covers online duplicates; physical records need an explicit cross-channel check.
                const owner = await this.findById(applicationId);
                if (owner && await this.hasConsumedAcademicTerm({
                    studentNumber: studentNumber ?? owner.student_number,
                    academicTerm: termChange[1],
                    excludeApplicationId: applicationId
                })) {
                    throw toTermEntitlementError();
                }
            }

            const assignments = changeEntries.map(([column]) => `${column} = ?`);
            assignments.push('lock_version = lock_version + 1', 'updated_at = ?', 'last_activity_at = ?');
            const values = [...changeEntries.map(([, value]) => value), now, now];

            const statements = [
                database.prepare(`
                    UPDATE applications
                    SET ${assignments.join(', ')}
                    WHERE id = ?
                      AND lock_version = ?
                      AND status = ?
                      AND status NOT IN ('draft', 'completed', 'cancelled', 'rejected')
                      AND NOT EXISTS (
                          SELECT 1 FROM application_deletions
                          WHERE application_id = applications.id
                      )
                `).bind(...values, applicationId, expectedLockVersion, expectedStatus)
            ];

            if (studentNumber !== null) {
                statements.push(
                    database.prepare(`
                        UPDATE students
                        SET student_number = ?, normalized_student_number = ?
                        WHERE id = (SELECT student_id FROM applications WHERE id = ?)
                          AND changes() = 1
                    `).bind(studentNumber, normalizedStudentNumber, applicationId)
                );
            }

            statements.push(
                database.prepare(`
                    INSERT INTO audit_events (
                        id, event_type, actor_type, actor_staff_id, application_id,
                        request_id, safe_metadata_json, created_at
                    )
                    SELECT ?, 'staff.application_fields_corrected', 'staff', ?, ?, ?, ?, ?
                    WHERE changes() = 1
                `).bind(
                    auditId,
                    staffId,
                    applicationId,
                    requestId,
                    JSON.stringify({ changedFields: changedFields.join(',') }),
                    now
                )
            );

            let results;
            try {
                results = await database.batch(statements);
            } catch (error) {
                if (isTermEntitlementConflict(error)) throw toTermEntitlementError();
                if (isStudentNumberConflict(error)) {
                    throw new ApplicationConflictError('STUDENT_NUMBER_IN_USE');
                }
                throw error;
            }

            if (results[0]?.meta?.changes !== 1) return null;
            if (studentNumber !== null && results[1]?.meta?.changes !== 1) {
                throw new Error('Student number update did not complete.');
            }
            const auditResultIndex = statements.length - 1;
            if (results[auditResultIndex]?.meta?.changes !== 1) {
                throw new Error('Staff application field correction audit did not complete.');
            }
            return this.findById(applicationId);
        },
        /**
         * Stores the staff-only document pre-review summary. Only the three pre_review columns change:
         * updated_at and lock_version are left alone so the annotation never reorders the queue or
         * conflicts with a concurrent staff edit.
         * @returns {Promise<object|null>} Refreshed application row, or null when the application is missing or deleted.
         */
        async savePreReview({ applicationId, level, summaryJson, updatedAt }) {
            if (!PRE_REVIEW_LEVEL_VALUES.includes(level)) throw new TypeError('Unexpected pre-review level.');
            if (typeof summaryJson !== 'string') throw new TypeError('Pre-review summary must be serialized JSON.');
            const result = await database.prepare(`
                UPDATE applications
                SET pre_review_level = ?, pre_review_summary_json = ?, pre_review_updated_at = ?
                WHERE id = ?
                  AND NOT EXISTS (
                      SELECT 1 FROM application_deletions
                      WHERE application_id = applications.id
                  )
            `).bind(level, summaryJson, updatedAt, applicationId).run();
            return result.meta.changes === 1 ? this.findById(applicationId) : null;
        },
        async listExpiredDrafts(cutoff, limit = 100) {
            const boundedLimit = Math.max(1, Math.min(500, Math.trunc(limit)));
            const result = await database.prepare(`
                SELECT id FROM applications
                WHERE status = 'draft'
                  AND COALESCE(retention_due_at, datetime(last_activity_at, '+30 days')) <= datetime(?)
                ORDER BY retention_due_at ASC LIMIT ?
            `).bind(cutoff, boundedLimit).all();
            return result.results;
        }
    });
}
