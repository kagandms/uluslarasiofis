import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { createScannerRepository } from '../src/server/repositories/d1/scanner-repository.js';
import { createScanQueue, finishScan, toIso } from './simulations/scan-lease-peak.mjs';

const PCS = ['okul-pc-runner-1', 'okul-pc-runner-2'];

test('interleaved claims by two PCs give every document to exactly one of them and record who scanned it', async () => {
    const { database, queue } = await createScanQueue({ applications: 3, documents: 3 });
    const claimedBy = new Map();
    for (let turn = 0; turn < 9; turn += 2) {
        const now = toIso(turn);
        const jobs = await Promise.all(PCS.map((runnerId) => queue.claim({ runnerId, tokenHash: `${runnerId}-${turn}`, now })));
        for (const [index, job] of jobs.entries()) {
            if (!job) continue;
            assert.equal(claimedBy.has(job.file_id), false);
            claimedBy.set(job.file_id, PCS[index]);
            assert.equal(await finishScan(queue, { job, tokenHash: `${PCS[index]}-${turn}`, now: toIso(turn + 1) }), true);
        }
    }

    assert.equal(claimedBy.size, 9);
    const stored = database.prepare("SELECT file_id,runner_id FROM document_scan_jobs WHERE status='complete' AND attempts=1").all().results;
    assert.deepEqual(new Map(stored.map((row) => [row.file_id, row.runner_id])), claimedBy);
    assert.deepEqual([...new Set(claimedBy.values())].sort(), PCS);
});

test('a document left by a PC that died mid-scan is finished by the other PC and the late result is refused', async () => {
    const { database, queue } = await createScanQueue();
    const lost = { job: await queue.claim({ runnerId: PCS[1], tokenHash: 'dead', now: toIso(0) }), tokenHash: 'dead' };
    assert.equal(lost.job.runner_id, PCS[1]);
    const claimByOther = (seconds) => queue.claim({ runnerId: PCS[0], tokenHash: 'alive', now: toIso(seconds) });

    await queue.reconcile(toIso(299));
    assert.equal(await claimByOther(299), null, 'a live lease is never taken over');
    await queue.reconcile(toIso(300));
    assert.equal(await finishScan(queue, { ...lost, now: toIso(301) }), false, 'expired lease');
    const job = await claimByOther(302);
    assert.equal(job.id, lost.job.id);
    assert.equal(job.runner_id, PCS[0]);
    assert.equal(job.attempts, 2);

    assert.equal(await finishScan(queue, { ...lost, now: toIso(303) }), false, 'late result while the other PC scans');
    assert.equal(await finishScan(queue, { job, tokenHash: 'alive', now: toIso(310) }), true);
    assert.equal(await finishScan(queue, { ...lost, now: toIso(311) }), false, 'late result after completion');
    const stored = database.prepare('SELECT status,outcome,runner_id FROM document_scan_jobs').first();
    assert.deepEqual({ ...stored }, { status: 'complete', outcome: 'clean', runner_id: PCS[0] });
    assert.equal(database.prepare("SELECT count(*) AS total FROM audit_events WHERE event_type='scanner.result_recorded'").first().total, 1);
});

test('truly parallel claims on a real local D1 never share a document', { timeout: 60_000 }, async (context) => {
    // Miniflare comes with the pinned Wrangler; the schema is the one all migrations produce.
    const { Miniflare, convertV4MiniflareOptions } = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'))('miniflare');
    const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: 'export default { fetch: () => new Response() };',
        compatibilityDate: '2026-09-28', d1Databases: ['DB'] }));
    context.after(() => runtime.dispose());
    const d1 = await runtime.getD1Database('DB');
    const { database: source } = await createScanQueue({ applications: 4, documents: 5 });
    const schema = source.prepare(`SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
        ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`).all().results;
    const tables = schema.filter(({ type }) => type === 'table').map(({ name }) => name);
    const copies = tables.flatMap((table) => source.prepare(`SELECT * FROM "${table}"`).all().results.map((row) =>
        d1.prepare(`INSERT INTO "${table}"(${Object.keys(row).map((key) => `"${key}"`).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`)
            .bind(...Object.values(row))));
    const triggers = schema.filter(({ type }) => type === 'trigger');
    await d1.batch([d1.prepare('PRAGMA defer_foreign_keys=ON'),
        ...schema.filter((entry) => !triggers.includes(entry)).map(({ sql }) => d1.prepare(sql)), ...copies,
        ...triggers.map(({ sql }) => d1.prepare(sql))]);

    const queues = PCS.map(() => createScannerRepository(d1));
    const claims = await Promise.all(Array.from({ length: 30 }, (_, index) => queues[index % 2]
        .claim({ runnerId: PCS[index % 2], tokenHash: `token-${index}`, now: toIso(1) })));

    const claimed = claims.filter(Boolean);
    assert.equal(claimed.length, 20);
    assert.equal(new Set(claimed.map((job) => job.id)).size, 20);
    assert.deepEqual([...new Set(claimed.map((job) => job.runner_id))].sort(), PCS);
});

test('two PCs with their own secrets never get the same document from the portal', async () => {
    const { database } = await createScanQueue({ applications: 3, documents: 4 });
    database.exec("UPDATE document_scan_jobs SET available_at='2026-01-01T00:00:00.000Z'");
    const secrets = ['a'.repeat(64), 'b'.repeat(64)];
    const environment = { DB: database, DOCUMENTS: {}, APP_ENV: 'test', SCANNER_SECRET: secrets[0], SCANNER_SECRET_2: secrets[1] };
    const claim = async (index, runnerId = PCS[index]) => {
        const response = await worker.fetch(new Request('https://portal.test/api/scanner/claim', { method: 'POST',
            headers: { Authorization: `Bearer ${secrets[index]}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ runner_id: runnerId }) }), environment);
        return [response.status, (await response.json()).job];
    };
    const answers = await Promise.all(Array.from({ length: 14 }, (_, turn) => claim(turn % 2)));
    assert.ok(answers.every(([status]) => status === 200));
    const jobs = answers.map(([, job]) => job).filter(Boolean);
    assert.equal(jobs.length, 12);
    assert.equal(new Set(jobs.map(({ file_id }) => file_id)).size, 12);
    assert.equal(new Set(jobs.map(({ lease_token }) => lease_token)).size, 12);
    const owners = database.prepare("SELECT runner_id,count(*) AS total FROM document_scan_jobs WHERE status='leased' GROUP BY runner_id ORDER BY runner_id").all().results;
    assert.deepEqual(owners.map((row) => [row.runner_id, row.total]), [[PCS[0], 6], [PCS[1], 6]]);
    // Neither secret can take work under the other PC's name.
    assert.equal((await claim(0, PCS[1]))[0], 401);
    assert.equal((await claim(1, PCS[0]))[0], 401);
});
