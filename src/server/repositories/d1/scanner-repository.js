const CURRENT_JOB = `EXISTS (
    SELECT 1 FROM document_revision_files AS files
    JOIN document_revisions AS revisions ON revisions.id = files.revision_id
    JOIN upload_intents AS intents ON intents.revision_file_id = files.id
    WHERE files.id = document_scan_jobs.file_id AND files.revision_id = document_scan_jobs.revision_id
      AND files.storage_key = document_scan_jobs.storage_key AND files.byte_size = document_scan_jobs.byte_size
      AND files.media_type = document_scan_jobs.media_type AND files.upload_status = 'finalized'
      AND files.scan_status = 'pending' AND files.cleanup_status = 'none'
      AND revisions.is_current = 1 AND intents.status = 'completed'
)`;
const RECONCILE_INSERT = `INSERT OR IGNORE INTO document_scan_jobs
    (id,file_id,revision_id,storage_key,byte_size,media_type,available_at,created_at,updated_at)
    SELECT lower(hex(randomblob(16))), files.id, files.revision_id, files.storage_key, files.byte_size, files.media_type,
      strftime('%Y-%m-%dT%H:%M:%fZ', ?), ?, ?
    FROM document_revision_files AS files
    JOIN document_revisions AS revisions ON revisions.id=files.revision_id
    JOIN upload_intents AS intents ON intents.revision_file_id=files.id AND intents.status='completed'
    WHERE files.upload_status='finalized' AND files.scan_status='pending'
      AND files.cleanup_status='none' AND revisions.is_current=1
      AND NOT EXISTS (SELECT 1 FROM document_scan_jobs WHERE file_id=files.id)`;
const NON_RETRYABLE_FAILURE_CODES = new Set(['unsupported_content', 'policy_blocked']);

/** @param {D1Database} database Binding. @param {string} now UTC time. @returns {Promise<void>} Repairs queue state without assigning clean. */
async function reconcile(database, now) {
    await database.batch([
        database.prepare(RECONCILE_INSERT).bind(now, now, now),
        database.prepare(`UPDATE document_scan_jobs SET available_at=?
            WHERE status='queued' AND available_at > ? AND ${CURRENT_JOB}`).bind(now, now),
        database.prepare(`UPDATE document_scan_jobs SET status='stale',updated_at=?
            WHERE status IN ('queued','leased') AND NOT ${CURRENT_JOB}`).bind(now),
        database.prepare(`UPDATE document_scan_jobs SET status=CASE WHEN attempts>=3 THEN 'failed' ELSE 'queued' END,
            result_code='lease_expired',available_at=?,updated_at=?,lease_token_hash=NULL
            WHERE status='leased' AND lease_until<=?`).bind(now, now, now),
        database.prepare(`UPDATE document_revision_files SET scan_status='failed'
            WHERE id IN (SELECT file_id FROM document_scan_jobs WHERE status='failed') AND +scan_status='pending'`)
    ]);
}

/** @param {D1Database} database Binding. @param {object} input Runner identity and time. @returns {Promise<object|null>} Atomically leased job. */
async function claim(database, input) {
    const leaseUntil = new Date(new Date(input.now).valueOf() + 300_000).toISOString();
    const applicationScope = input.applicationIds?.length
        ? `AND EXISTS (SELECT 1 FROM document_revisions AS scoped_revisions
            JOIN document_records AS scoped_records ON scoped_records.id=scoped_revisions.document_record_id
            WHERE scoped_revisions.id=document_scan_jobs.revision_id
              AND scoped_records.application_id IN (${input.applicationIds.map(() => '?').join(',')}))`
        : '';
    return database.prepare(`UPDATE document_scan_jobs SET status='leased',attempts=attempts+1,
        runner_id=?,lease_token_hash=?,lease_until=?,updated_at=?,object_etag=NULL,content_sha256=NULL
        WHERE id=(SELECT id FROM document_scan_jobs WHERE status='queued' AND available_at<=?
            AND attempts<3 AND ${CURRENT_JOB} ${applicationScope}
            ORDER BY CASE
                WHEN EXISTS (
                    SELECT 1 FROM document_revision_files AS priority_files
                    JOIN document_revisions AS priority_revisions ON priority_revisions.id=priority_files.revision_id
                    JOIN document_records AS priority_records ON priority_records.id=priority_revisions.document_record_id
                    JOIN applications AS priority_applications ON priority_applications.id=priority_records.application_id
                    WHERE priority_files.id=document_scan_jobs.file_id
                      AND priority_applications.status='resubmission_required'
                ) THEN 0
                WHEN result_code='staff_scan_requested' THEN 0
                ELSE 1
            END, available_at, id LIMIT 1)
          AND status='queued' RETURNING *
    `).bind(input.runnerId, input.tokenHash, leaseUntil, input.now, input.now, ...(input.applicationIds || [])).first();
}

/** @param {D1Database} database Binding. @param {object} input Staff authority and job. @returns {Promise<boolean>} Audited retry. */
async function retry(database, input) {
    const results = await database.batch([
        database.prepare(`UPDATE document_scan_jobs SET status='queued',attempts=0,available_at=?,updated_at=?,
            lease_token_hash=NULL,content_sha256=NULL,object_etag=NULL,outcome=NULL,result_code='operator_retry'
            WHERE id=? AND status='failed' AND result_code NOT IN ('unsupported_content','policy_blocked') AND EXISTS (
                SELECT 1 FROM document_revision_files AS files JOIN document_revisions AS revisions ON revisions.id=files.revision_id
                WHERE files.id=document_scan_jobs.file_id AND files.scan_status='failed'
                  AND files.upload_status='finalized' AND files.cleanup_status='none' AND revisions.is_current=1)`)
            .bind(input.now, input.now, input.jobId),
        database.prepare(`UPDATE document_revision_files SET scan_status='pending'
            WHERE id=(SELECT file_id FROM document_scan_jobs WHERE id=? AND status='queued') AND changes()=1`).bind(input.jobId),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,actor_staff_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'scanner.retry_requested','staff',?,?,'{"result":"requeued"}',? WHERE changes()=1`)
            .bind(crypto.randomUUID(), input.staffId, input.requestId, input.now)
    ]);
    // D1 counts the status-count trigger writes in meta.changes, so a successful retry reports more than 1.
    return results[0].meta.changes >= 1;
}

async function prioritizePendingDocument(database, input) {
    const result = await database.batch([
        database.prepare(`UPDATE document_scan_jobs SET available_at=?,updated_at=?,result_code='staff_scan_requested'
            WHERE file_id=(SELECT files.id FROM applications
                JOIN document_records AS records ON records.application_id=applications.id
                JOIN document_requirements AS requirements ON requirements.id=records.requirement_id
                JOIN document_revisions AS revisions ON revisions.document_record_id=records.id AND revisions.is_current=1
                JOIN document_revision_files AS files ON files.revision_id=revisions.id AND files.page_order=0
                JOIN upload_intents AS intents ON intents.revision_file_id=files.id AND intents.status='completed'
                WHERE applications.id=? AND requirements.code=? AND applications.status<>'draft'
                  AND revisions.status='submitted' AND files.upload_status='finalized'
                  AND files.scan_status='pending' AND files.cleanup_status='none' LIMIT 1)
              AND status='queued'`)
            .bind(input.now,input.now,input.applicationId,input.code),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,actor_staff_id,document_record_id,
            request_id,safe_metadata_json,created_at)
            SELECT ?, 'scanner.manual_scan_requested','staff',?,records.id,?,'{}',?
            FROM document_scan_jobs AS jobs
            JOIN document_revisions AS revisions ON revisions.id=jobs.revision_id
            JOIN document_records AS records ON records.id=revisions.document_record_id
            WHERE jobs.file_id=(SELECT files.id FROM applications
                JOIN document_records AS matching_records ON matching_records.application_id=applications.id
                JOIN document_requirements AS requirements ON requirements.id=matching_records.requirement_id
                JOIN document_revisions AS current_revisions ON current_revisions.document_record_id=matching_records.id AND current_revisions.is_current=1
                JOIN document_revision_files AS files ON files.revision_id=current_revisions.id AND files.page_order=0
                WHERE applications.id=? AND requirements.code=? LIMIT 1)
              AND changes()=1`)
            .bind(crypto.randomUUID(),input.staffId,input.requestId,input.now,input.applicationId,input.code)
    ]);
    return result[0]?.meta?.changes === 1;
}

/** Builds the guarded transition after requested replacements have passed security scans. @returns {D1PreparedStatement} */
function prepareResubmissionReview(database, revisionId, now, outcome) {
    return database.prepare(`UPDATE applications SET status='under_review',updated_at=?,last_activity_at=?
        WHERE id=(SELECT records.application_id FROM document_records AS records
            JOIN document_revisions AS revisions ON revisions.document_record_id=records.id WHERE revisions.id=?)
          AND status='resubmission_required' AND changes()=1 AND ?='clean'
          AND EXISTS (SELECT 1 FROM document_records WHERE application_id=applications.id)
          AND NOT EXISTS (
            SELECT 1 FROM document_records AS records
            LEFT JOIN document_revisions AS revisions ON revisions.document_record_id=records.id AND revisions.is_current=1
            LEFT JOIN document_revision_files AS files ON files.revision_id=revisions.id
            WHERE records.application_id=applications.id
              AND (records.review_status='resubmission_required' OR revisions.status='resubmission_required'
                OR (EXISTS (SELECT 1 FROM application_notes AS notes
                      WHERE notes.document_record_id=records.id AND notes.visibility='student')
                    AND (revisions.id IS NULL OR files.id IS NULL
                      OR files.upload_status<>'finalized' OR files.scan_status<>'clean')))
          )`).bind(now,now,revisionId,outcome);
}

/** @param {D1Database} database Binding. @param {object} input Exact leased job evidence. @returns {Promise<boolean>} Durable result CAS. */
async function persistResult(database, input) {
    const { job, result, now, tokenHash } = input;
    const isRetry = result.outcome === 'failed' && job.attempts < 3
        && !NON_RETRYABLE_FAILURE_CODES.has(result.result_code);
    const availableAt = new Date(new Date(now).valueOf() + job.attempts * 60_000).toISOString();
    const results = await database.batch([
        database.prepare(`UPDATE document_scan_jobs SET status=?,outcome=?,result_code=?,engine_version=?,signature_version=?,
            signature_updated_at=?,scanned_at=?,updated_at=?,available_at=?
            WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_until>?
              AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND object_etag IS ? AND content_sha256 IS ? AND ${CURRENT_JOB}`)
            .bind(isRetry ? 'queued' : result.outcome === 'failed' ? 'failed' : 'complete', result.outcome, result.result_code,
                result.engine_version, result.signature_version, result.signature_updated_at, result.scanned_at, now,
                availableAt, job.id, tokenHash, now, job.object_etag, job.content_sha256),
        database.prepare(`UPDATE document_revision_files SET scan_status=? WHERE id=? AND revision_id=? AND scan_status='pending'
            AND changes()=1`).bind(isRetry ? 'pending' : result.outcome, job.file_id, job.revision_id),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,document_record_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'scanner.result_recorded','system',document_record_id,?,?,? FROM document_revisions
            WHERE id=? AND changes()=1`).bind(crypto.randomUUID(), `scanner_${crypto.randomUUID()}`, JSON.stringify({ outcome: result.outcome,
                resultCode: result.result_code, attempt: job.attempts }), now, job.revision_id),
        prepareResubmissionReview(database, job.revision_id, now, result.outcome),
        database.prepare(`INSERT INTO audit_events(id,event_type,actor_type,application_id,request_id,safe_metadata_json,created_at)
            SELECT ?,'application.resubmission_review_resumed','system',records.application_id,?,
              '{"applicationStatus":"under_review"}',? FROM document_records AS records
            JOIN document_revisions AS revisions ON revisions.document_record_id=records.id
            WHERE revisions.id=? AND changes()=1`).bind(crypto.randomUUID(), `scanner_${crypto.randomUUID()}`, now, job.revision_id)
    ]);
    return (results[0]?.meta?.changes || 0) >= 1;
}

/** @param {D1Database} database Binding. @param {object} input Current job and digest. @returns {Promise<boolean>} Whether content was pinned. */
async function bindContent(database, { job, tokenHash, now, etag, sha256 }) {
    const changed = await database.prepare(`UPDATE document_scan_jobs SET object_etag=?,content_sha256=?
        WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_until>? AND ${CURRENT_JOB}
          AND lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (object_etag IS NULL OR object_etag=?)
          AND (content_sha256 IS NULL OR content_sha256=?)`)
        .bind(etag, sha256, job.id, tokenHash, now, etag, sha256).run();
    return changed.meta.changes === 1;
}

/** @param {D1Database} database Binding. @param {object} input Bounded engine metadata. @returns {Promise<void>} Persisted health. */
async function recordHeartbeat(database, input) {
    await database.prepare(`INSERT INTO scanner_heartbeats(runner_id,health,engine_version,signature_version,signature_updated_at,seen_at)
        VALUES(?,?,?,?,?,?) ON CONFLICT(runner_id) DO UPDATE SET health=excluded.health,engine_version=excluded.engine_version,
        signature_version=excluded.signature_version,signature_updated_at=excluded.signature_updated_at,seen_at=excluded.seen_at`)
        .bind(input.runner_id,input.health,input.engine_version,input.signature_version,input.signature_updated_at,input.now).run();
}

const ACCEPTED_MEDIA_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
// CROSS JOIN locks the SQLite join order so the outer loop uses idx_revision_files_scan_pending on files, not a scan of completed upload_intents.
export const FAILED_JOBS_FROM = `
    FROM document_revision_files AS files
    CROSS JOIN document_revisions AS revisions
    CROSS JOIN document_records AS records
    CROSS JOIN document_requirements AS requirements
    CROSS JOIN applications
    CROSS JOIN students
    CROSS JOIN upload_intents AS intents
`;
// Join conditions moved here from the former JOIN ... ON clauses (CROSS JOIN cannot take ON); semantics are unchanged.
export const FAILED_JOBS_WHERE = `
    WHERE revisions.id = files.revision_id
      AND records.id = revisions.document_record_id
      AND requirements.id = records.requirement_id
      AND applications.id = records.application_id
      AND students.id = applications.student_id
      AND intents.revision_file_id = files.id
      AND intents.status = 'completed'
      AND revisions.is_current = 1
      AND files.upload_status = 'finalized'
      AND files.cleanup_status = 'none'
      AND files.scan_status IN ('failed', 'unsafe')
      AND files.media_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')
      AND NOT EXISTS (SELECT 1 FROM application_deletions AS deletions WHERE deletions.application_id = applications.id)
`;

// Range read on document_scan_jobs_lease: only live leases (about one per running PC) are touched.
export const RUNNING_LEASES_SQL = "SELECT runner_id FROM document_scan_jobs WHERE status='leased' AND lease_until>?";

/** @param {D1Database} database Binding. @param {{includeApplicantDetails?: boolean, now?: string}} [options] Output options. @returns {Promise<object>} Counts and safe health metadata. */
async function readStatus(database, { includeApplicantDetails = true, now = new Date().toISOString() } = {}) {
    const [counts, runners, leases, latest, failures, actionableTotal] = await Promise.all([
        database.prepare(`SELECT status,job_count AS count FROM document_scan_job_status_counts
            WHERE job_count > 0 ORDER BY status`).all(),
        database.prepare('SELECT * FROM scanner_heartbeats ORDER BY seen_at DESC LIMIT 10').all(),
        database.prepare(RUNNING_LEASES_SQL).bind(now).all(),
        database.prepare("SELECT max(scanned_at) AS last_successful_scan FROM document_scan_jobs WHERE outcome='clean'").first(),
        database.prepare(`
            SELECT COALESCE(jobs.id, files.id) AS id,
                   jobs.id AS job_id,
                   COALESCE(jobs.attempts, 0) AS attempts,
                   COALESCE(jobs.result_code, files.scan_status) AS result_code,
                   COALESCE(jobs.updated_at, files.created_at, revisions.uploaded_at) AS updated_at,
                   files.scan_status AS scan_status,
                   files.upload_status AS upload_status,
                   files.cleanup_status AS cleanup_status,
                   files.media_type AS media_type,
                   intents.status AS upload_intent_status,
                   applications.id AS application_id,
                   students.student_number AS student_number,
                   applications.first_name AS first_name,
                   applications.last_name AS last_name,
                   requirements.code AS document_code,
                   revisions.revision_number AS revision_number,
                   revisions.status AS revision_status,
                   records.review_status AS review_status,
                   applications.status AS application_status,
                   applications.updated_at AS application_updated_at
            ${FAILED_JOBS_FROM}
            LEFT JOIN document_scan_jobs AS jobs ON jobs.id = (
                SELECT latest_job.id FROM document_scan_jobs AS latest_job
                WHERE latest_job.file_id = files.id
                ORDER BY latest_job.updated_at DESC, latest_job.id DESC
                LIMIT 1
            )
            ${FAILED_JOBS_WHERE}
            ORDER BY COALESCE(jobs.updated_at, files.created_at, revisions.uploaded_at) DESC, files.id DESC
            LIMIT 50
        `).all(),
        database.prepare(`SELECT COUNT(*) AS total ${FAILED_JOBS_FROM} ${FAILED_JOBS_WHERE}`).first()
    ]);
    const scanningIds = new Set((leases.results || []).map((lease) => lease.runner_id));
    const failedJobs = (failures.results || []).map((row) => {
        const base = {
            id: row.id,
            has_scan_job: row.job_id !== null && row.job_id !== undefined,
            attempts: row.attempts,
            result_code: row.result_code,
            updated_at: row.updated_at,
            scan_status: row.scan_status
        };
        if (!includeApplicantDetails) return base;
        return {
            ...base,
            application_id: row.application_id,
            student_number: row.student_number,
            first_name: row.first_name,
            last_name: row.last_name,
            document_code: row.document_code,
            revision_number: row.revision_number,
            application_status: row.application_status,
            application_updated_at: row.application_updated_at,
            can_request_resubmission: ['submitted', 'under_review', 'resubmission_required'].includes(row.application_status)
                && row.revision_status === 'submitted'
                && ['pending', 'under_review'].includes(row.review_status)
                && row.upload_status === 'finalized'
                && row.cleanup_status === 'none'
                && row.upload_intent_status === 'completed'
                && ACCEPTED_MEDIA_TYPES.has(row.media_type)
        };
    });
    return {
        jobs: counts.results,
        runners: (runners.results || []).map((runner) => ({ ...runner, scanning: scanningIds.has(runner.runner_id) })),
        ...latest,
        failed_jobs: failedJobs,
        actionable_failed_total: Number(actionableTotal?.total ?? failedJobs.length)
    };
}

/** @param {D1Database} database Binding. @param {object} input Runner evidence. @returns {Promise<object|null>} Current clean file scanned by this runner. */
function findCleanDocument(database, { jobId, runnerId, sha256 }) {
    return database.prepare(`SELECT jobs.file_id,requirements.code,applications.application_type
        FROM document_scan_jobs AS jobs
        JOIN document_revision_files AS files ON files.id=jobs.file_id
        JOIN document_revisions AS revisions ON revisions.id=files.revision_id
        JOIN document_records AS records ON records.id=revisions.document_record_id
        JOIN document_requirements AS requirements ON requirements.id=records.requirement_id
        JOIN applications ON applications.id=records.application_id
        WHERE jobs.id=? AND jobs.runner_id=? AND jobs.content_sha256=? AND jobs.status='complete' AND jobs.outcome='clean'
          AND files.scan_status='clean' AND files.cleanup_status='none' AND revisions.is_current=1`)
        .bind(jobId, runnerId, sha256).first();
}

/** @param {D1Database} database Binding. @param {object} input Facts without document text. @returns {Promise<void>} Latest facts per file. */
async function saveOcrFacts(database, { fileId, engine, hasText, detectedKind, flagCodes, now }) {
    await database.prepare(`INSERT INTO document_ocr_facts(file_id,engine,has_text,detected_kind,flag_codes_json,created_at)
        VALUES (?,?,?,?,?,?) ON CONFLICT(file_id) DO UPDATE SET engine=excluded.engine,has_text=excluded.has_text,
        detected_kind=excluded.detected_kind,flag_codes_json=excluded.flag_codes_json,created_at=excluded.created_at`)
        .bind(fileId, engine, hasText ? 1 : 0, detectedKind, JSON.stringify(flagCodes), now).run();
}

/** Creates durable scanner operations. @param {D1Database} database D1 binding. @returns {object} Scanner repository. */
export function createScannerRepository(database) {
    return Object.freeze({
        reconcile: (now) => reconcile(database, now),
        claim: (input) => claim(database, input),
        retry: (input) => retry(database, input),
        prioritizePendingDocument: (input) => prioritizePendingDocument(database, input),
        persistResult: (input) => persistResult(database, input),
        findLease: ({ jobId, tokenHash, now }) => database.prepare(`SELECT * FROM document_scan_jobs
            WHERE id=? AND status='leased' AND lease_token_hash=? AND lease_until>? AND ${CURRENT_JOB}`)
            .bind(jobId, tokenHash, now).first(),
        bindContent: (input) => bindContent(database,input),
        findCleanDocument: (input) => findCleanDocument(database,input),
        saveOcrFacts: (input) => saveOcrFacts(database,input),
        heartbeat: (input) => recordHeartbeat(database,input),
        readStatus: (options) => readStatus(database, options)
    });
}
