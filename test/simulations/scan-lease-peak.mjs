/**
 * Peak load of the scan queue: 50 applications x 9 synthetic documents finalized at the same moment, scanned by one or two PCs.
 * Run from the repository root: node --disable-warning=ExperimentalWarning test/simulations/scan-lease-peak.mjs
 *
 * Only time is simulated (virtual clock). Claims, the 5-minute lease, results and the return of expired leases are the real
 * repository code on the real migrations. As in production, reconcile runs only from the five-minute cron, and the PC follows
 * scripts/scanner/runner.py: the next claim comes right after a result; an empty claim waits 3 s, or 10 s once no job
 * came for 180 s. One document takes 15 s from claim to recorded result. Network failures and engine errors are not modelled.
 */
import { pathToFileURL } from 'node:url';
import { TestD1Database } from '../helpers/d1-test-binding.js';
import { applyAllMigrations } from '../helpers/apply-migrations.js';
import { createScannerRepository } from '../../src/server/repositories/d1/scanner-repository.js';
import { createScanJobStatement } from '../../src/server/repositories/d1/scanner-job-statement.js';

// The repository also compares leases with the real clock, so virtual time has to lie in the future.
const START_MS = Date.parse('2099-01-01T12:00:00.000Z');
const CRON_SECONDS = 300;
const SECONDS_PER_DOCUMENT = 15;
const PC_1 = 'okul-pc-runner-1';
const PC_2 = 'okul-pc-runner-2';
export const toIso = (seconds) => new Date(START_MS + seconds * 1000).toISOString();

/** Creates a migrated database with synthetic, finalized and queued documents. */
export async function createScanQueue({ applications = 1, documents = 1, arrivedAt = 0 } = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const requirements = database.prepare("SELECT id FROM document_requirements WHERE application_type='initial' ORDER BY id LIMIT ?")
        .bind(documents).all().results;
    if (requirements.length !== documents) throw new Error('not enough document requirements');
    const insert = (table, row) => database.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')})
        VALUES (${Object.keys(row).map(() => '?').join(',')})`).bind(...Object.values(row)).run();
    const at = toIso(arrivedAt);
    for (let application = 1; application <= applications; application += 1) {
        const [studentId, applicationId] = [`student-${application}`, `application-${application}`];
        insert('students', { id: studentId, student_number: `SYN-${application}`, normalized_student_number: `SYN-${application}` });
        insert('applications', { id: applicationId, student_id: studentId, application_type: 'initial', status: 'submitted' });
        for (const [index, requirement] of requirements.entries()) {
            const key = `${application}-${index + 1}`;
            insert('document_records', { id: `record-${key}`, application_id: applicationId, requirement_id: requirement.id, application_type: 'initial' });
            insert('document_revisions', { id: `revision-${key}`, document_record_id: `record-${key}`, revision_number: 1,
                status: 'submitted', is_current: 1, submitted_by_type: 'student' });
            insert('document_revision_files', { id: `file-${key}`, revision_id: `revision-${key}`, page_order: 0,
                storage_key: `quarantine/synthetic-${key}`, original_filename: 'synthetic.pdf', media_type: 'application/pdf',
                byte_size: 128, upload_status: 'finalized', scan_status: 'pending' });
            insert('upload_intents', { id: `intent-${key}`, revision_file_id: `file-${key}`, idempotency_key: `ik-${key}`,
                expires_at: at, status: 'completed', completed_at: at });
            createScanJobStatement(database, { fileId: `file-${key}`, finalizedAt: at }).run();
        }
    }
    return { database, queue: createScannerRepository(database) };
}

/** Reports a clean scan like the content and result routes do. @returns {Promise<boolean>} Whether the result was accepted. */
export async function finishScan(queue, { job, tokenHash, now }) {
    const pinned = { object_etag: `etag-${job.id}`, content_sha256: 'a'.repeat(64) };
    await queue.bindContent({ job, tokenHash, now, etag: pinned.object_etag, sha256: pinned.content_sha256 });
    return queue.persistResult({ job: { ...job, ...pinned }, tokenHash, now, result: { outcome: 'clean', result_code: 'scanned',
        engine_version: '1.5.4', signature_version: '1', signature_updated_at: now, scanned_at: now } });
}

async function simulate({ pcs, applications = 50, documents = 9 }) {
    const { database, queue } = await createScanQueue({ applications, documents });
    const total = applications * documents;
    const machines = pcs.map((pc) => ({ secondsPerDocument: SECONDS_PER_DOCUMENT, stopsAt: Infinity, ...pc,
        nextAt: 0, lastJobAt: -Infinity, current: null, scanned: 0 }));
    const leases = new Map();
    const waits = [];
    let [duplicates, returned, claims, nextCron] = [0, 0, 0, CRON_SECONDS];
    while (waits.length < total) {
        const pc = machines.reduce((first, other) => (other.nextAt < first.nextAt ? other : first));
        if (nextCron <= pc.nextAt) {
            if (nextCron > 24 * 3600) break;
            await queue.reconcile(toIso(nextCron));
            nextCron += CRON_SECONDS;
            continue;
        }
        const second = pc.nextAt;
        if (second >= pc.stopsAt) { pc.nextAt = Infinity; continue; }
        const now = toIso(second);
        if (pc.current) {
            if (await finishScan(queue, { ...pc.current, now })) { waits.push(second); pc.scanned += 1; }
            leases.delete(pc.current.job.id);
            pc.lastJobAt = second;
            pc.current = null;
        }
        const tokenHash = `token-${claims += 1}`;
        const job = await queue.claim({ runnerId: pc.id, tokenHash, now });
        if (!job) { pc.nextAt = second + (second - pc.lastJobAt < 180 ? 3 : 10); continue; }
        // The same document in two PCs' hands at once would be a duplicate.
        if (leases.get(job.id) > now) duplicates += 1;
        if (job.attempts > 1) returned += 1;
        leases.set(job.id, job.lease_until);
        pc.current = { job, tokenHash };
        pc.nextAt = second + pc.secondsPerDocument;
    }
    const recorded = database.prepare("SELECT count(*) AS total, count(DISTINCT document_record_id) AS unique_documents FROM audit_events WHERE event_type='scanner.result_recorded'").first();
    const clean = database.prepare("SELECT count(*) AS total FROM document_revision_files WHERE scan_status='clean'").first().total;
    return { waits: waits.sort((left, right) => left - right), scanned: machines.map((pc) => pc.scanned), returned,
        duplicates: duplicates + recorded.total - recorded.unique_documents, lost: total - clean };
}

const SCENARIOS = [
    ['One PC', [{ id: PC_1 }]],
    ['Two equal PCs', [{ id: PC_1 }, { id: PC_2 }]],
    ['PC 2 at half speed', [{ id: PC_1 }, { id: PC_2, secondsPerDocument: 2 * SECONDS_PER_DOCUMENT }]],
    ['PC 2 stops midway, mid-scan', [{ id: PC_1 }, { id: PC_2, stopsAt: 1700 }]],
    ['PC 2 stops on its last scan', [{ id: PC_1 }, { id: PC_2, stopsAt: 3370 }]]
];

async function main() {
    const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`;
    const rows = [];
    for (const [name, pcs] of SCENARIOS) {
        const { waits, scanned, returned, duplicates, lost } = await simulate({ pcs });
        const percentile = (share) => minutes(waits[Math.ceil(waits.length * share) - 1]);
        rows.push([name, minutes(waits.at(-1)), percentile(0.5), percentile(0.95), percentile(1), scanned.join(' / '), returned, duplicates, lost]);
        if (duplicates || lost) process.exitCode = 1;
    }
    const table = [['Scenario', 'All done', 'Wait median', 'Wait p95', 'Wait max', 'Docs per PC', 'Returned', 'Duplicates', 'Lost'], ...rows]
        .map((row) => row.map(String));
    const widths = table[0].map((_, column) => Math.max(...table.map((row) => row[column].length)));
    for (const row of table) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join('  '));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();
