import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import worker from '../src/server/worker.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { RUNNING_LEASES_SQL } from '../src/server/repositories/d1/scanner-repository.js';
import { readOfficeReaders } from '../src/server/services/officeOcrReader.js';
import { initializeScannerManager } from '../src/staff/scanner-manager.js';
import { createScanQueue } from './simulations/scan-lease-peak.mjs';

const [PC_1, PC_2] = ['okul-pc-runner-1', 'okul-pc-runner-2'];
const [MINUTE, HOUR, DAY] = [60_000, 3_600_000, 86_400_000];
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const flush = () => new Promise((resolve) => setImmediate(resolve));

const runner = (id, { seen = 10_000, signature = 5 * HOUR, ...rest } = {}) => ({ runner_id: id, health: 'ready', engine_version: '1.5.4',
    seen_at: ago(seen), signature_updated_at: signature === null ? null : ago(signature), scanning: false, ...rest });
const switchedOff = (id, seen = 5 * HOUR) => runner(id, { seen, signature: null, health: 'engine_unavailable', engine_version: 'switched-off' });
const reader = (name, state = 'ready', seen = 5_000) => ({ name, state, last_seen_at: seen === null ? null : ago(seen) });

async function show(context, status) {
    const { window } = new JSDOM('<section></section>');
    context.after(() => window.close());
    window.setTimeout = () => 0;
    const root = window.document.querySelector('section');
    const current = { jobs: [], failed_jobs: [], last_successful_scan: null, runners: [], readers: null, ...status };
    initializeScannerManager(root, { readStatus: async () => { if (current.error) throw current.error; return structuredClone(current); } });
    await flush();
    const badge = root.querySelector('.staff-scanner-badge');
    return {
        root, current,
        async poll(change) {
            Object.assign(current, change);
            root.querySelector('[data-action="refresh-scanner"]').click();
            await flush();
        },
        get badge() { return badge.textContent; },
        get color() { return /badge-(\w+)/.exec(badge.className)[1]; },
        get warnings() { return [...root.querySelectorAll('.staff-scanner-warning')].map((item) => item.textContent); },
        get cards() { return [...root.querySelectorAll('.staff-scanner-pc')].map((card) => card.textContent); }
    };
}

test('both PCs get a card with merged scanner and reader state, contact and signature age', async (context) => {
    const page = await show(context, { runners: [runner(PC_2, { scanning: true }), runner(PC_1, { seen: 90_000, signature: 26 * HOUR })],
        readers: [reader(PC_1, 'reading', 70_000), reader(PC_2)] });

    assert.equal(page.cards.length, 2);
    assert.match(page.cards[0], /^Ofis Bilgisayarı 1okul-pc-runner-1Belge tarama: HazırBelge okuma: OkuyorSon bağlantı: 1 dk önceVirüs veritabanı: 1 gün önce$/);
    assert.match(page.cards[1], /^Ofis Bilgisayarı 2.*Belge tarama: TarıyorBelge okuma: BağlıSon bağlantı: az önceVirüs veritabanı: 5 saat önce$/);
    assert.ok(page.root.querySelector('.staff-scanner-pc dd[title]').title);
    assert.deepEqual(page.warnings, []);
    assert.equal(page.color, 'success');
});

test('a stopped PC is named outside the collapsed details and before the backlog, while the other continues', async (context) => {
    const page = await show(context, { jobs: [{ status: 'queued', count: 4 }], runners: [runner(PC_1), runner(PC_2, { seen: 3 * MINUTE })] });

    assert.equal(page.color, 'amber');
    assert.equal(page.badge, '⚠️ Ofis Bilgisayarı 2: belge taraması durdu');
    assert.match(page.warnings[0], /^Ofis Bilgisayarı 2: Belge taraması durdu\. Bilgisayarı açın.*Diğer bilgisayar çalışmaya devam ediyor\.$/);
    assert.match(page.cards[1], /Belge tarama: DurduBelge okuma: BilinmiyorSon bağlantı: 3 dk önce/);
    const region = page.root.querySelector('[role="status"]');
    assert.equal(region.closest('.staff-scanner-details-collapse'), null);
    assert.equal(region.contains(page.root.querySelector('.staff-scanner-warning')), true);
});

test('a long scan is not a stopped PC', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), runner(PC_2, { seen: 4 * MINUTE, scanning: true })] });
    assert.equal(page.color, 'success');
    assert.match(page.cards[1], /Belge tarama: Tarıyor/);
});

test('the overall state is offline only when no PC can scan, and nobody is said to continue', async (context) => {
    const page = await show(context, { runners: [runner(PC_1, { seen: HOUR }), runner(PC_2, { health: 'engine_unavailable', signature: null })] });
    assert.equal(page.color, 'danger');
    assert.equal(page.badge, '⚠️ Tarama Servisi Çevrimdışı');
    assert.equal(page.warnings.length, 2);
    assert.match(page.warnings[1], /Tarama motoru hazır değil; bu bilgisayar tarama yapmıyor/);
    assert.doesNotMatch(page.warnings.join(), /Diğer bilgisayar/);
});

test('signature age warns after 2 days and stops counting as scanning after 7', async (context) => {
    const late = await show(context, { runners: [runner(PC_1), runner(PC_2, { signature: 3 * DAY })] });
    assert.equal(late.badge, '⚠️ Ofis Bilgisayarı 2: Virüs veritabanı 2 günden eski');
    assert.match(late.warnings[0], /güncelleme gecikiyor, tarama sürüyor/);
    assert.match(late.cards[1], /Belge tarama: Hazır.*Virüs veritabanı: 3 gün önce/);

    const stale = await show(context, { runners: [runner(PC_1), runner(PC_2, { signature: 8 * DAY, health: 'signature_stale' })] });
    assert.equal(stale.color, 'amber');
    assert.match(stale.warnings[0], /Virüs veritabanı 7 günden eski; bu bilgisayar tarama yapmıyor.*Diğer bilgisayar çalışmaya devam ediyor/);
    assert.match(stale.cards[1], /Belge tarama: Hazır değil/);
});

test('a lost reading link is amber and never called a scanning outage', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), runner(PC_2)], readers: [reader(PC_1), reader(PC_2, 'offline', HOUR)] });
    assert.equal(page.color, 'amber');
    assert.equal(page.badge, '⚠️ Ofis Bilgisayarı 2: belge okuma bağlantısı kesildi');
    assert.match(page.warnings[0], /bu bilgisayarda tarama sürüyor.*Diğer bilgisayar çalışmaya devam ediyor/);
    assert.doesNotMatch(page.root.textContent, /çevrimdışı/i);

    const alone = await show(context, { runners: [runner(PC_1)], readers: [reader(PC_1, 'offline', HOUR)] });
    assert.doesNotMatch(alone.warnings[0], /Diğer/);
    const reconnecting = await show(context, { runners: [runner(PC_1)], readers: [reader(PC_1, 'offline', 60_000)] });
    assert.deepEqual([reconnecting.color, reconnecting.warnings], ['success', []]);
});

test('a PC that is off entirely gives one warning that states exactly what continues', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), runner(PC_2, { seen: HOUR })], readers: [reader(PC_2, 'offline', HOUR)] });
    assert.equal(page.warnings.length, 1);
    assert.match(page.warnings[0], /Belge tarama ve okuma durdu.*Diğer bilgisayarda yalnız belge tarama sürüyor\.$/);
    assert.match(page.cards[0], /Belge okuma: Kurulu değil/);
});

test('old and unknown names appear only while active and never warn', async (context) => {
    const old = [runner('eski-macbook', { seen: 3 * MINUTE }), runner('okul-pc-runner-3', { seen: 31 * DAY })];
    const page = await show(context, { runners: [runner(PC_1), ...old] });
    assert.equal(page.cards.length, 1);
    assert.equal(page.color, 'success');

    await page.poll({ runners: [runner(PC_1), runner('eski-macbook', { signature: 3 * DAY })] });
    assert.match(page.cards[1], /^eski-macbookBelge tarama: Hazır/);
    assert.deepEqual(page.warnings, []);

    await page.poll({ runners: old });
    assert.deepEqual([page.cards.length, page.color, page.warnings.length], [0, 'danger', 0]);
});

test('a reader without a scanner row gets a card, and no scanner at all stays as before', async (context) => {
    const page = await show(context, { runners: [runner(PC_1)], readers: [reader(PC_1), reader(PC_2)] });
    assert.match(page.cards[1], /^Ofis Bilgisayarı 2.*Belge tarama: KapalıBelge okuma: BağlıSon bağlantı: az önce$/);
    assert.equal(page.color, 'success');

    await page.poll({ runners: [], readers: [] });
    assert.equal(page.color, 'success');
    assert.match(page.root.textContent, /henüz sinyal alınmadı/);
});

test('a scanner switched off on purpose is no fault, but its reading link is still watched', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), switchedOff(PC_2)], readers: [reader(PC_1), reader(PC_2)] });
    assert.equal(page.color, 'success');
    assert.deepEqual(page.warnings, []);
    assert.match(page.cards[1], /Belge tarama: Bilerek kapalıBelge okuma: BağlıSon bağlantı: az önce$/);

    await page.poll({ readers: [reader(PC_1), reader(PC_2, 'offline', HOUR)] });
    assert.equal(page.badge, '⚠️ Ofis Bilgisayarı 2: belge okuma bağlantısı kesildi');
    assert.doesNotMatch(page.warnings[0], /tarama/i);
    assert.match(page.cards[1], /Son bağlantı: 1 saat önce/);

    // The scanner row is old, but the reader keeps the card.
    await page.poll({ runners: [runner(PC_1), switchedOff(PC_2, 90 * DAY)], readers: [reader(PC_1), reader(PC_2)] });
    assert.deepEqual([page.cards.length, page.color], [2, 'success']);
    for (const seen of [31 * DAY, null]) {
        await page.poll({ readers: [reader(PC_1), reader(PC_2, 'offline', seen)] });
        assert.deepEqual([page.cards.length, page.color], [1, 'success']);
    }
});

test('a switched-off spare is offered when no other PC can scan', async (context) => {
    const page = await show(context, { runners: [runner(PC_1, { seen: HOUR }), switchedOff(PC_2)], readers: [reader(PC_1, 'offline', HOUR), reader(PC_2)] });
    assert.equal(page.color, 'danger');
    assert.equal(page.warnings.length, 2);
    assert.match(page.warnings[0], /^Ofis Bilgisayarı 1: .*Diğer bilgisayarda yalnız belge okuma sürüyor\.$/);
    assert.match(page.warnings[1], /^Ofis Bilgisayarı 2: Yedek tarayıcısı kapalı; açma adımı kurulum rehberinde\.$/);
});

test('an unchanged warning is not rewritten by a poll, and is cleared when the state is unknown', async (context) => {
    const page = await show(context, { runners: [runner(PC_1), runner(PC_2, { seen: 3 * MINUTE })] });
    const [before] = page.root.querySelectorAll('.staff-scanner-warning');
    await page.poll({ runners: [runner(PC_1), runner(PC_2, { seen: 9 * MINUTE })] });
    assert.equal(page.root.querySelector('.staff-scanner-warning'), before);
    assert.match(page.cards[1], /9 dk önce/);

    await page.poll({ error: new Error('offline') });
    assert.deepEqual([page.warnings.length, page.cards.length], [0, 0]);
    assert.match(page.root.textContent, /Tarama durumu alınamadı\. Yenileyin/);
});

test('reader list is passed on only when valid; an old, slow or failing relay means unknown', async () => {
    const read = (status, mode = 'only') => readOfficeReaders({ OFFICE_OCR_READ: mode, OFFICE_OCR: { status } }, { limitMs: 20 });
    const valid = [reader(PC_1), reader(PC_2, 'offline', null)];
    assert.deepEqual(await read(async () => valid.map((entry) => ({ ...entry, extra: 'x' }))), valid);
    assert.deepEqual(await read(async () => []), []);

    const invalid = [null, {}, [null], [{ ...valid[0], name: 'a b' }], [{ ...valid[0], name: 'a'.repeat(65) }], [{ ...valid[0], state: 'busy' }],
        [{ ...valid[0], last_seen_at: 'soon' }], [{ ...valid[0], last_seen_at: undefined }], Array(21).fill(valid[0])];
    for (const answer of invalid) assert.equal(await read(async () => answer), null);
    assert.equal(await read(async () => { throw new Error('no such method'); }), null);
    assert.equal(await read(undefined), null);
    assert.equal(await read(() => new Promise(() => {})), null);
    assert.equal(await read(async () => valid, 'off'), null);
    assert.equal(await readOfficeReaders({ OFFICE_OCR_READ: 'only' }), null);
});

test('staff status marks the PC with a live lease through the lease index; the machine route never calls the relay', async () => {
    const { database, queue } = await createScanQueue({ documents: 2 });
    const now = new Date().toISOString();
    for (const runner_id of [PC_1, PC_2]) {
        await queue.heartbeat({ runner_id, health: 'ready', engine_version: '1', signature_version: '1', signature_updated_at: now, now });
    }
    // The queue's synthetic arrival time lies in the future, so the leases are written directly.
    const [live, expired] = database.prepare('SELECT id FROM document_scan_jobs').all().results;
    for (const [{ id }, runnerId, until] of [[live, PC_1, ago(-MINUTE)], [expired, PC_2, ago(MINUTE)]]) {
        database.prepare("UPDATE document_scan_jobs SET status='leased',runner_id=?,lease_until=? WHERE id=?").bind(runnerId, until, id).run();
    }
    const token = 'synthetic-staff-token-000000000000000000';
    database.exec(`INSERT INTO staff_users(id,username,normalized_username,password_hash,display_name,role)
        VALUES ('reviewer-1','reviewer-1','reviewer-1','test-hash','Reviewer','reviewer')`);
    database.prepare("INSERT INTO staff_sessions(id,staff_user_id,token_hash,expires_at) VALUES ('session','reviewer-1',?,?)")
        .bind(await hashSessionToken(token), ago(-HOUR)).run();
    let relayCalls = 0;
    const secret = 's'.repeat(43);
    const environment = { DB: database, DOCUMENTS: {}, APP_ENV: 'local', STAFF_SHARED_USERNAME: 'reviewer-1', SCANNER_SECRET: secret,
        OFFICE_OCR_READ: 'only', OFFICE_OCR: { status: async () => { relayCalls += 1; return [reader(PC_1)]; } } };
    const get = async (path, headers) => {
        const response = await worker.fetch(new Request(`https://portal.test${path}`, { headers }), environment);
        assert.equal(response.status, 200);
        return response.json();
    };

    const machine = await get('/api/scanner/status', { Authorization: `Bearer ${secret}` });
    assert.equal(relayCalls, 0);
    assert.equal('readers' in machine, false);
    const staff = await get('/api/staff/scanner/status', { Cookie: `staff_session=${token}` });
    assert.equal(relayCalls, 1);
    assert.equal(staff.readers[0].name, PC_1);
    assert.deepEqual(Object.fromEntries(staff.runners.map((row) => [row.runner_id, row.scanning])), { [PC_1]: true, [PC_2]: false });

    const plan = database.prepare(`EXPLAIN QUERY PLAN ${RUNNING_LEASES_SQL}`).bind(now).all().results.map((row) => row.detail);
    assert.deepEqual(plan, ['SEARCH document_scan_jobs USING INDEX document_scan_jobs_lease (status=? AND lease_until>?)']);
});
