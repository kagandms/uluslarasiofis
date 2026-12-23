import { computeMissingDocumentReminder } from '../../../shared/missingDocumentReminders.js';
import { searchTokens } from '../../../shared/searchFold.js';
import { hasFuzzyNameQuery, rankSimilarNameMatches } from '../../../shared/fuzzyNameMatch.js';
import { buildReminderDueSqlPredicate, hasMissingDocumentCasesTable } from './missingDocumentsReader.js';
import { buildNameSearchClause, buildReferenceSearchClause, escapeLikeTerm } from './search-fold-sql.js';
import { compareAcademicTermsDesc } from '../../../shared/academicTerm.js';

// Upper bound for the non-exact candidate scan; the scan reads only (id, name, updated_at) per staff search.
const FUZZY_CANDIDATE_LIMIT = 2500;

const INTAKE_COLUMNS = `physical_intakes.id,student_number,first_name,last_name,passport_number,
    CASE WHEN application_route='transition' THEN 'transition' ELSE application_type END AS application_type,
    application_route,status,
    linked_application_id,current_pdf_id,submitted_at,updated_at,lock_version,deleted_at,rejection_reason,legacy_status,tracking_reference,application_date,metadata_version,registration_body_hash,
    processing_closed_at,processing_closed_by_staff_id,processing_closure_reason,physical_intakes.academic_term AS academic_term,
    (SELECT state FROM physical_intake_receipts WHERE intake_id=physical_intakes.id ORDER BY document_version DESC LIMIT 1) AS receipt_state,
    (SELECT metadata_version FROM physical_intake_receipts WHERE intake_id=physical_intakes.id ORDER BY document_version DESC LIMIT 1) AS receipt_metadata_version,
    (SELECT template_version FROM physical_intake_receipts WHERE intake_id=physical_intakes.id ORDER BY document_version DESC LIMIT 1) AS receipt_template_version,
    (SELECT status FROM physical_receipt_print_attempts WHERE intake_id=physical_intakes.id ORDER BY created_at DESC,id DESC LIMIT 1) AS receipt_print_status,
    (SELECT state FROM migration_office_states WHERE record_kind='physical' AND record_id=physical_intakes.id) AS migration_office_state,
    (SELECT note FROM migration_office_states WHERE record_kind='physical' AND record_id=physical_intakes.id) AS migration_office_note,
    (SELECT deadline FROM migration_office_states WHERE record_kind='physical' AND record_id=physical_intakes.id) AS migration_office_deadline`;

const MISSING_DOCUMENT_COLUMNS = `,
    (SELECT id FROM missing_document_cases WHERE record_kind='physical' AND record_id=physical_intakes.id AND closed_at IS NULL LIMIT 1) AS missing_document_case_id,
    (SELECT opened_at FROM missing_document_cases WHERE record_kind='physical' AND record_id=physical_intakes.id AND closed_at IS NULL LIMIT 1) AS missing_document_opened_at,
    (SELECT last_message_at FROM missing_document_cases WHERE record_kind='physical' AND record_id=physical_intakes.id AND closed_at IS NULL LIMIT 1) AS missing_document_last_message_at`;

function buildWhere(query, nowMs) {
    const clauses = ['deleted_at IS NULL'];
    const bindings = [];
    if (query.statuses) {
        clauses.push(`status IN (${query.statuses.map(() => '?').join(',')})`);
        bindings.push(...query.statuses);
    }
    if (query.academicTerm && query.academicTerm !== 'all') {
        clauses.push('academic_term = ?');
        bindings.push(query.academicTerm);
    }
    if (query.migrationMissingDocuments) {
        clauses.push("status = 'sent_to_migration'");
        clauses.push(`EXISTS (
            SELECT 1 FROM migration_office_states AS mos
            WHERE mos.record_kind = 'physical'
              AND mos.record_id = physical_intakes.id
              AND mos.state = 'missing_documents'
        )`);
    }
    if (query.q) {
        const term = escapeLikeTerm(query.q);
        const referenceClause = buildReferenceSearchClause('tracking_reference', query.q, term);
        // Keep literal LIKE on the 3 code columns; fold only name columns (at most 9 bindings total, well under D1's 100-param limit).
        const searchClauses = [
            "student_number LIKE ? ESCAPE '\\'",
            referenceClause.sql,
            "passport_number LIKE ? ESCAPE '\\'"
        ];
        const searchBindings = [term, referenceClause.binding, term];
        const nameClause = buildNameSearchClause({
            firstNameColumn: 'first_name',
            lastNameColumn: 'last_name',
            tokens: searchTokens(query.q)
        });
        if (nameClause) {
            searchClauses.push(`(${nameClause.sql})`);
            searchBindings.push(...nameClause.bindings);
        }
        clauses.push(`(${searchClauses.join(' OR ')})`);
        bindings.push(...searchBindings);
    }
    const deliveryDate = "coalesce(nullif(application_date, ''), substr(submitted_at, 1, 10))";
    if (query.fromDate) {
        clauses.push(`${deliveryDate} >= ?`);
        bindings.push(query.fromDate);
    }
    if (query.toDate) {
        clauses.push(`${deliveryDate} <= ?`);
        bindings.push(query.toDate);
    }
    const noteExistsClause = "EXISTS (SELECT 1 FROM staff_record_notes AS notes WHERE notes.record_kind = 'physical' AND notes.record_id = physical_intakes.id)";
    if (query.hasNote === 'yes') {
        clauses.push(noteExistsClause);
    } else if (query.hasNote === 'no') {
        clauses.push(`NOT ${noteExistsClause}`);
    }
    if (query.reminder === 'due') {
        const reminderPredicate = buildReminderDueSqlPredicate('mdc', nowMs);
        clauses.push(`EXISTS (
            SELECT 1 FROM missing_document_cases AS mdc
            WHERE mdc.record_kind = 'physical'
              AND mdc.record_id = physical_intakes.id
              AND mdc.closed_at IS NULL
              AND ${reminderPredicate.sql}
        )`);
        bindings.push(...reminderPredicate.bindings);
    }
    return { sql: clauses.join(' AND '), bindings };
}

/**
 * Lists non-exact physical intakes whose names fuzzily match the search, best match first.
 * Exact matches are excluded in SQL so they are never listed twice.
 * @returns {Promise<Array<{ id: string, score: number, updated_at: string }>>} Ranked similar matches.
 */
async function readSimilarIntakeMatches(database, { baseWhere, where, rawQuery }) {
    const result = await database.prepare(`SELECT id, first_name, last_name, updated_at FROM physical_intakes
        WHERE ${baseWhere.sql}
          AND id NOT IN (SELECT id FROM physical_intakes WHERE ${where.sql})
        ORDER BY updated_at DESC LIMIT ${FUZZY_CANDIDATE_LIMIT}`)
        .bind(...baseWhere.bindings, ...where.bindings)
        .all();
    return rankSimilarNameMatches(result.results, rawQuery);
}

/**
 * Loads full list rows for the given intakes, keeping the order of `ids`.
 * @returns {Promise<object[]>} Rows in `ids` order.
 */
async function readIntakeRowsByIds(database, selectColumns, ids) {
    const placeholders = ids.map(() => '?').join(', ');
    const result = await database.prepare(`SELECT ${selectColumns} FROM physical_intakes WHERE id IN (${placeholders})`)
        .bind(...ids)
        .all();
    const rowsById = new Map((result.results ?? []).map((row) => [row.id, row]));
    return ids.map((id) => rowsById.get(id)).filter(Boolean);
}

/**
 * Counts non-deleted physical intakes per academic term, independent of the other list filters.
 * @returns {Promise<Array<{ academic_term: string, count: number }>>} Newest term first.
 */
async function readTermCounts(database) {
    const result = await database.prepare(`SELECT academic_term, count(*) AS total FROM physical_intakes
        WHERE deleted_at IS NULL AND academic_term IS NOT NULL GROUP BY academic_term`).all();
    return (result.results ?? [])
        .map(row => ({ academic_term: row.academic_term, count: Number(row.total) }))
        .sort((a, b) => compareAcademicTermsDesc(a.academic_term, b.academic_term));
}

async function listIntakes(database, query) {
    const nowMs = query.nowMs ?? Date.now();
    const hasMissingDocsTable = await hasMissingDocumentCasesTable(database);
    const termCounts = await readTermCounts(database);
    if (query.reminder === 'due' && !hasMissingDocsTable) {
        return {
            term_counts: termCounts,
            items: [],
            pagination: {
                page: query.page,
                page_size: query.pageSize,
                total: 0,
                total_pages: 0
            }
        };
    }
    const where = buildWhere(query, nowMs);
    const offset = (query.page - 1) * query.pageSize;
    const selectColumns = hasMissingDocsTable
        ? `${INTAKE_COLUMNS}${MISSING_DOCUMENT_COLUMNS}`
        : INTAKE_COLUMNS;
    // TestD1Database.batch() yalnızca run() çalıştırıp results döndürmediği için okuma sorguları .all() ve .first() ile çalıştırılır.
    const [itemsResult, countResult] = await Promise.all([
        // The inner query ranks only the narrow rows; INTAKE_COLUMNS' and missing-document correlated
        // lookups then run for the page rows alone.
        database.prepare(`SELECT ${selectColumns} FROM physical_intakes
            WHERE id IN (
                SELECT id FROM physical_intakes WHERE ${where.sql}
                ORDER BY updated_at DESC,submitted_at DESC,id DESC LIMIT ? OFFSET ?)
            ORDER BY updated_at DESC,submitted_at DESC,id DESC`)
            .bind(...where.bindings, query.pageSize, offset)
            .all(),
        database.prepare(`SELECT count(*) AS total FROM physical_intakes WHERE ${where.sql}`)
            .bind(...where.bindings)
            .first()
    ]);
    const exactTotal = countResult?.total ?? 0;
    const exactRows = itemsResult.results ?? [];
    // Similar matches follow the exact ones; the lightweight name scan only runs for letter-bearing searches.
    const similarMatches = hasFuzzyNameQuery(query.q)
        ? await readSimilarIntakeMatches(database, {
            baseWhere: buildWhere({ ...query, q: null }, nowMs),
            where,
            rawQuery: query.q
        })
        : [];
    let pageRows = exactRows;
    if (similarMatches.length > 0) {
        const similarStart = Math.max(0, offset - exactTotal);
        const similarSlots = query.pageSize - exactRows.length;
        const similarIds = similarMatches.slice(similarStart, similarStart + similarSlots).map((match) => match.id);
        const similarRows = similarIds.length > 0 ? await readIntakeRowsByIds(database, selectColumns, similarIds) : [];
        pageRows = [...exactRows, ...similarRows.map((row) => ({ ...row, search_match_type: 'similar' }))];
    }
    const total = exactTotal + similarMatches.length;
    const items = pageRows.map((row) => {
        const {
            missing_document_case_id: caseId,
            missing_document_opened_at: openedAt,
            missing_document_last_message_at: lastMessageAt,
            ...intakeRow
        } = row;
        const missingDocumentOpen = Boolean(caseId);
        const reminderInfo = missingDocumentOpen
            ? computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt, now: nowMs })
            : null;
        return {
            ...intakeRow,
            missingDocumentOpen,
            missingDocumentReminder: reminderInfo && reminderInfo.dueMark !== null
                ? {
                    dueMark: reminderInfo.dueMark,
                    daysSince: reminderInfo.daysSince,
                    lastMessageAt
                }
                : null
        };
    });
    return { items, term_counts: termCounts, pagination: { page: query.page, page_size: query.pageSize,
        total, total_pages: Math.ceil(total / query.pageSize) } };
}

async function updateStatus(database, input) {
    const hasMissingDocsTable = await hasMissingDocumentCasesTable(database);
    const missingDocumentsGuard = hasMissingDocsTable && input.status === 'sent_to_migration'
        ? ` AND NOT EXISTS (
            SELECT 1 FROM missing_document_cases
            WHERE record_kind = 'physical' AND record_id = physical_intakes.id AND closed_at IS NULL
        )`
        : '';
    const statements = [
        database.prepare(`UPDATE physical_intakes SET status=?,rejection_reason=?,legacy_status=NULL,lock_version=lock_version+1,updated_at=?
            WHERE id=? AND lock_version=? AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed' AND deleted_at IS NULL${missingDocumentsGuard}`)
            .bind(input.status, input.reason || '', input.now, input.id, input.version),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,actor_staff_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'physical_intake.status','staff',?,?,?,? WHERE changes()=1`)
            .bind(crypto.randomUUID(), input.staffId, input.requestId,
                JSON.stringify({ physicalIntakeId: input.id, status: input.status }), input.now)
    ];
    if (input.status !== 'sent_to_migration') {
        const nextVersion = input.version + 1;
        if (input.status === 'migration_approved') {
            statements.push(
                database.prepare(`
                    UPDATE migration_office_states
                    SET state = 'approved', note = '', deadline = NULL,
                        updated_by_staff_id = ?, updated_at = ?
                    WHERE record_kind = 'physical' AND record_id = ?
                      AND EXISTS (
                        SELECT 1 FROM physical_intakes
                        WHERE id = ? AND status = 'migration_approved' AND lock_version = ?
                      )
                `).bind(input.staffId, input.now, input.id, input.id, nextVersion)
            );
        } else {
            statements.push(
                database.prepare(`
                    DELETE FROM migration_office_states
                    WHERE record_kind = 'physical' AND record_id = ?
                      AND EXISTS (
                        SELECT 1 FROM physical_intakes
                        WHERE id = ? AND status = ? AND lock_version = ?
                      )
                `).bind(input.id, input.id, input.status, nextVersion)
            );
        }
        if (hasMissingDocsTable && (input.status === 'completed' || input.status === 'rejected')) {
            statements.push(
                database.prepare(`
                    UPDATE missing_document_cases
                    SET closed_at = ?, closed_by_staff_id = ?, close_reason = 'record_closed'
                    WHERE record_kind = 'physical' AND record_id = ? AND closed_at IS NULL
                      AND EXISTS (
                        SELECT 1 FROM physical_intakes
                        WHERE id = ? AND status = ? AND lock_version = ?
                      )
                `).bind(input.now, input.staffId, input.id, input.id, input.status, nextVersion)
            );
        }
    } else {
        const nextVersion = input.version + 1;
        statements.push(
            database.prepare(`
                DELETE FROM migration_office_states
                WHERE record_kind = 'physical' AND record_id = ?
                  AND state = 'approved'
                  AND EXISTS (
                    SELECT 1 FROM physical_intakes
                    WHERE id = ? AND status = 'sent_to_migration' AND lock_version = ?
                  )
            `).bind(input.id, input.id, nextVersion)
        );
    }
    const result = await database.batch(statements);
    return result[0].meta.changes === 1;
}

async function reserveFile(database, input) {
    return database.prepare(`INSERT INTO physical_intake_files
        (id,intake_id,revision_number,storage_key,original_filename,byte_size,sha256,upload_status,uploaded_at,created_by_staff_id)
        SELECT ?,id,(SELECT coalesce(max(revision_number),0)+1 FROM physical_intake_files WHERE intake_id=?),
            ?,?,?,?,'uploading',?,? FROM physical_intakes
        WHERE id=? AND lock_version=? AND deleted_at IS NULL AND status IN ('under_review','approved_for_processing') AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed' RETURNING *`)
        .bind(input.fileId, input.id, input.storageKey, input.filename, input.byteSize, input.sha256,
            input.now, input.staffId, input.id, input.version).first();
}

async function finalizeFile(database, input) {
    const result = await database.batch([
        database.prepare(`UPDATE physical_intakes SET current_pdf_id=?,lock_version=lock_version+1,updated_at=?
            WHERE id=? AND lock_version=? AND deleted_at IS NULL AND status IN ('under_review','approved_for_processing') AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed'
              AND EXISTS(SELECT 1 FROM physical_intake_files WHERE id=? AND intake_id=physical_intakes.id AND upload_status='uploading')`)
            .bind(input.fileId, input.now, input.id, input.version, input.fileId),
        database.prepare(`UPDATE physical_intake_files SET upload_status='finalized' WHERE id=? AND changes()=1`).bind(input.fileId),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,actor_staff_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'physical_intake.pdf_saved','staff',?,?,?,? WHERE changes()=1`)
            .bind(crypto.randomUUID(), input.staffId, input.requestId,
                JSON.stringify({ physicalIntakeId: input.id, fileId: input.fileId }), input.now)
    ]);
    return result[0].meta.changes === 1;
}

async function removeCurrentPdf(database, input) {
    const result = await database.batch([
        database.prepare(`UPDATE physical_intakes SET current_pdf_id=NULL,lock_version=lock_version+1,updated_at=?
            WHERE id=? AND lock_version=? AND current_pdf_id=? AND deleted_at IS NULL AND status IN ('under_review','approved_for_processing') AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed'`)
            .bind(input.now, input.id, input.version, input.fileId),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,actor_staff_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'physical_intake.pdf_removed','staff',?,?,?,? WHERE changes()=1`)
            .bind(crypto.randomUUID(), input.staffId, input.requestId,
                JSON.stringify({ physicalIntakeId: input.id, fileId: input.fileId }), input.now)
    ]);
    return result[0].meta.changes === 1;
}

/** Creates staff-only physical receipt persistence. @param {D1Database} database D1 binding. @returns {object} Repository operations. */
export function createPhysicalIntakeRepository(database) {
    return Object.freeze({
        list: query => listIntakes(database, query),
        find: id => database.prepare(`SELECT ${INTAKE_COLUMNS} FROM physical_intakes WHERE id=?`).bind(id).first(),
        hasOpenMissingCase: async (id) => {
            if (!await hasMissingDocumentCasesTable(database)) return false;
            try {
                return Boolean(await database.prepare(
                    "SELECT 1 AS found FROM missing_document_cases WHERE record_kind = 'physical' AND record_id = ? AND closed_at IS NULL LIMIT 1"
                ).bind(id).first());
            } catch (error) {
                if (String(error?.message || '').includes('no such table')) return false;
                throw error;
            }
        },
        lookup: (studentNumber, applicationType) => database.prepare(`SELECT applications.id,applications.first_name,
            applications.last_name,applications.passport_number,
            CASE WHEN applications.application_route='transition' THEN 'transition' ELSE applications.application_type END AS application_type,
            applications.application_route,applications.status
            FROM applications JOIN students ON students.id=applications.student_id
            WHERE upper(trim(students.student_number))=?
              AND applications.application_type=? AND applications.application_route=?
              AND applications.status NOT IN ('draft','completed','cancelled','rejected')
              AND NOT EXISTS(SELECT 1 FROM application_deletions WHERE application_id=applications.id)
            ORDER BY applications.updated_at DESC LIMIT 1`).bind(studentNumber,
                applicationType === 'transition' ? 'renewal' : applicationType,
                applicationType === 'transition' ? 'transition' : 'standard').first(),
        findLinked: id => database.prepare(`SELECT applications.id,students.student_number,
            applications.application_type,applications.application_route
            FROM applications JOIN students ON students.id=applications.student_id WHERE applications.id=?`).bind(id).first(),
        update: input => updateStatus(database, input),
        receipts: id => database.prepare('SELECT * FROM physical_intake_receipts WHERE intake_id=? ORDER BY document_version DESC').bind(id).all(),
        files: id => database.prepare(`SELECT id,revision_number,original_filename,byte_size,scan_status,upload_status,uploaded_at
            FROM physical_intake_files WHERE intake_id=? AND upload_status='finalized' ORDER BY revision_number DESC`).bind(id).all(),
        file: id => database.prepare('SELECT * FROM physical_intake_files WHERE id=?').bind(id).first(),
        reserveFile: input => reserveFile(database, input),
        finalizeFile: input => finalizeFile(database, input),
        removeCurrentPdf: input => removeCurrentPdf(database, input),
        failFile: id => database.prepare("UPDATE physical_intake_files SET upload_status='failed' WHERE id=? AND upload_status='uploading'").bind(id).run()
    });
}
