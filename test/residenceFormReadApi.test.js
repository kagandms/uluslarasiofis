import assert from 'node:assert/strict';
import test from 'node:test';
import { readJpegSize } from '../src/server/domain/jpeg-size.js';
import { sanitizePageCells } from '../src/server/routes/residenceFormReadRoutes.js';
import { RESIDENCE_FORM_READ_ADDRESS_LIMIT, RESIDENCE_FORM_READ_BROWSER_LIMIT, RESIDENCE_FORM_READ_GLOBAL_LIMIT,
    RESIDENCE_FORM_READ_PAGE_LIMIT } from '../src/server/security/application-rate-limits.js';
import { hashRateLimitIdentity } from '../src/server/security/requestRateLimit.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';
import { readOnOfficePc } from '../src/server/services/officeOcrReader.js';
import { createOffice, readId } from './simulations/office-ocr-helpers.mjs';

const BASE = '/api/public/residence-form-reads';
const SECRET_TEXT = 'GIZLI-METIN-123';
/** Waits for a state, not for a number of turns: hashing runs beside the test. Works with mocked timers, too. */
async function until(check) {
    for (const end = Date.now() + 10_000; !check();) {
        assert.ok(Date.now() < end, 'condition not reached');
        await new Promise((resolve) => setImmediate(resolve));
    }
}
const settle = async () => { for (let count = 0; count < 20; count += 1) await new Promise((resolve) => setImmediate(resolve)); };

/** A JPEG header with the given size; enough for the portal, which never decodes the page. */
function createJpeg(width = 1600, height = 2263, length = 200) {
    const bytes = new Uint8Array(length);
    bytes.set([0xFF, 0xD8, 0xFF, 0xE0, 0, 4, 1, 1, 0xFF, 0xC0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3]);
    return bytes;
}

const createReader = (overrides = {}) => ({
    read: async () => ({ status: 'ok', lines: [[SECRET_TEXT, 10, 10, 400, 40]] }),
    estimate: async () => ({ status: 'ok', pageMs: 8_200, waitMs: 0 }),
    cancel: async () => {}, ...overrides });

/** One portal with a real database and a browser that keeps its cookies. */
function createPortal(office = createReader(), options = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const environment = { DB: database, APP_ENV: 'test', OFFICE_OCR_READ: 'only', OFFICE_OCR: office, ...options };
    const createBrowser = (address = '198.51.100.10') => {
        const cookies = new Map();
        const send = async (path, { method = 'POST', body, headers = {}, origin = 'https://portal.test' } = {}) => {
            const response = await worker.fetch(new Request(`https://portal.test${path}`, { method, body, headers: {
                'CF-Connecting-IP': address, ...(origin ? { Origin: origin } : {}),
                Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), ...headers } }), environment, {});
            for (const cookie of response.headers.getSetCookie()) {
                const [name, value] = cookie.split(';')[0].split('=');
                cookies.set(name, value);
            }
            assert.equal(response.headers.get('Cache-Control'), 'no-store');
            return { status: response.status, body: await response.json(), setCookies: response.headers.getSetCookie() };
        };
        return { cookies, send,
            start: () => send(BASE, { body: '{}', headers: { 'Content-Type': 'application/json' } }),
            async grant() {
                const { status, body } = await this.start();
                assert.equal(status, 201);
                return body.read.id;
            },
            page: (id, number = 1, body = createJpeg(), headers = {}) => send(`${BASE}/${id}/pages/${number}`,
                { body, headers: { 'Content-Type': 'image/jpeg', ...headers } }),
            end: (id) => send(`${BASE}/${id}`, { method: 'DELETE' }) };
    };
    return { database, environment, createBrowser };
}

const outcome = ({ status, body }) => [status, body.error?.code ?? null];
/** Hides the outcome lines; their content is checked in its own test. */
const quiet = (context) => ['log', 'error'].forEach((method) => context.mock.method(console, method, () => {}));

test('a grant reads page 1 and page 2 once each and answers only with fields', async (context) => {
    quiet(context);
    const calls = [];
    const { database, createBrowser } = createPortal(createReader({
        read: async (...values) => { calls.push(values); return { status: 'ok', lines: [[SECRET_TEXT, 10, 10, 400, 40]] }; } }));
    const browser = createBrowser();
    const started = await browser.start();
    const { id, ...read } = started.body.read;
    assert.equal(started.status, 201);
    assert.deepEqual(read, { expires_in_seconds: 180, estimated_page_seconds: 9, estimated_wait_seconds: 0 });
    assert.equal(started.setCookies.length, 2);
    for (const cookie of started.setCookies) {
        assert.match(cookie, /; HttpOnly; Secure; SameSite=Strict; Path=\/api\/public\/residence-form-reads; Max-Age=(180|86400)$/);
    }
    const token = browser.cookies.get(`residence_form_read_${id}`);
    assert.ok(!JSON.stringify(started.body).includes(token));

    for (const number of [1, 2]) {
        const { status, body } = await browser.page(id, number);
        assert.equal(status, 200);
        assert.deepEqual(Object.keys(body.page).sort(), ['cells', 'code_is_handwritten', 'fields', 'is_form']);
        assert.equal(body.page.is_form, false);
        assert.equal(body.page.cells, null);
        assert.ok(!JSON.stringify(body).includes(SECRET_TEXT));
        assert.deepEqual(outcome(await browser.page(id, number)), [409, 'FORM_READ_PAGE_USED']);
    }
    for (const number of [0, 3, '01', '1/x']) assert.deepEqual(outcome(await browser.page(id, number)), [404, 'NOT_FOUND']);

    assert.equal(calls.length, 2);
    const [first, second] = calls.map(([, options]) => options);
    assert.deepEqual(Object.keys(first).sort(), ['id', 'priority', 'source']);
    assert.equal(first.priority, 'other');
    assert.match(first.id, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.notEqual(first.id, second.id);
    assert.notEqual(first.id, id);
    assert.equal(first.source, second.source);
    assert.ok(!first.source.includes('198.51'));
    // The database holds only hashes.
    const stored = JSON.stringify(database.prepare('SELECT * FROM public_rate_limits').all().results);
    for (const value of [id, token, first.id, '198.51.100.10', SECRET_TEXT]) assert.ok(!stored.includes(value));
});

test('the page is stored nowhere and nothing about it is logged, also when something breaks', async (context) => {
    const logs = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug']) context.mock.method(console, method, (...values) => logs.push(JSON.stringify(values)));
    const reads = [async () => ({ status: 'ok', lines: [[SECRET_TEXT, 0, 0, 9, 9]] }), async () => { throw new Error(SECRET_TEXT); }];
    const { database, createBrowser } = createPortal(createReader({ read: (...values) => reads.shift()(...values) }));
    const browser = createBrowser();
    const id = await browser.grant();
    assert.equal((await browser.page(id, 1)).status, 200);
    assert.deepEqual(outcome(await browser.page(id, 2)), [503, 'FORM_READ_UNAVAILABLE']);
    assert.ok(logs.length >= 2);
    for (const secret of [SECRET_TEXT, id, browser.cookies.get(`residence_form_read_${id}`), '198.51.100.10']) {
        assert.ok(logs.every((line) => !line.includes(secret)));
    }
    const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().results;
    const filled = tables.map(({ name }) => name).filter((name) => /^(applications|application_documents|audit_events|chat_)/.test(name)
        && database.prepare(`SELECT COUNT(*) AS count FROM "${name}"`).first().count > 0);
    assert.deepEqual(filled, []);
});

test('a missing, forged, foreign or expired grant reads nothing and never becomes one', async (context) => {
    quiet(context);
    context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 28, 9) });
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [] }));
    const { database, createBrowser } = createPortal(createReader({ read }));
    const [owner, other] = [createBrowser(), createBrowser('198.51.100.11')];
    const [id, otherId] = [await owner.grant(), await other.grant()];
    const refused = [401, 'FORM_READ_GRANT_REQUIRED'];
    const rows = () => database.prepare('SELECT COUNT(*) AS count FROM public_rate_limits').first().count;
    const before = rows();

    assert.deepEqual(outcome(await other.page(id)), refused);
    assert.deepEqual(outcome(await other.end(id)), refused);
    // The right shape, but another grant's token, an invented token, or a malformed one.
    for (const token of [other.cookies.get(`residence_form_read_${otherId}`), 'x'.repeat(43), 'short', '%']) {
        other.cookies.set(`residence_form_read_${id}`, token);
        for (let count = 0; count < 2; count += 1) assert.deepEqual(outcome(await other.page(id)), refused);
        assert.deepEqual(outcome(await other.end(id)), refused);
    }
    const unknown = crypto.randomUUID();
    other.cookies.set(`residence_form_read_${unknown}`, 'x'.repeat(43));
    assert.deepEqual(outcome(await other.page(unknown)), refused);
    assert.equal(rows(), before);
    assert.equal(read.mock.callCount(), 0);

    context.mock.timers.tick(179_000);
    assert.equal((await owner.page(id, 1)).status, 200);
    context.mock.timers.tick(1_000);
    assert.deepEqual(outcome(await owner.page(id, 2)), refused);
    assert.equal(read.mock.callCount(), 1);
});

test('two parallel requests for one page start one reading', async (context) => {
    quiet(context);
    const read = context.mock.fn(async () => { await settle(); return { status: 'ok', lines: [] }; });
    const browser = createPortal(createReader({ read })).createBrowser();
    const id = await browser.grant();
    const answers = await Promise.all([browser.page(id), browser.page(id), browser.page(id)]);
    assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 409, 409]);
    assert.equal(read.mock.callCount(), 1);
});

test('only same-origin requests with the right method are accepted', async () => {
    const browser = createPortal().createBrowser();
    const id = await browser.grant();
    const json = { body: '{}', headers: { 'Content-Type': 'application/json' } };
    for (const origin of [null, 'https://evil.test']) {
        assert.deepEqual(outcome(await browser.send(BASE, { ...json, origin })), [403, 'CROSS_ORIGIN_REQUEST']);
        assert.deepEqual(outcome(await browser.send(`${BASE}/${id}`, { method: 'DELETE', origin })), [403, 'CROSS_ORIGIN_REQUEST']);
        assert.deepEqual(outcome(await browser.send(`${BASE}/${id}/pages/1`, { body: createJpeg(), origin })), [403, 'CROSS_ORIGIN_REQUEST']);
    }
    for (const [path, method] of [[BASE, 'GET'], [BASE, 'DELETE'], [`${BASE}/${id}`, 'GET'], [`${BASE}/${id}/pages/1`, 'DELETE']]) {
        assert.deepEqual(outcome(await browser.send(path, { method })), [405, 'METHOD_NOT_ALLOWED']);
    }
    assert.equal((await browser.send(BASE, { body: 'x' })).status, 400);
    assert.equal((await browser.send(`${BASE}/`, json)).status, 404);
});

test('one browser gets its hourly number of forms and starts again after the window', async (context) => {
    context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 28, 9) });
    const { createBrowser } = createPortal();
    const browser = createBrowser();
    for (let count = 0; count < RESIDENCE_FORM_READ_BROWSER_LIMIT.maxRequests; count += 1) assert.equal((await browser.start()).status, 201);
    assert.deepEqual(outcome(await browser.start()), [429, 'RATE_LIMITED']);
    assert.equal((await createBrowser().start()).status, 201);
    context.mock.timers.tick(RESIDENCE_FORM_READ_BROWSER_LIMIT.windowSeconds * 1000);
    assert.equal((await browser.start()).status, 201);
});

/** Fills a counter up to one place below its limit, as the earlier requests would have done. */
async function fillCounter(database, { endpoint, maxRequests, identity }, address = identity) {
    await database.prepare(`INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count) VALUES (?, ?, ?, ?)`)
        .bind(endpoint, await hashRateLimitIdentity(address), Math.floor(Date.now() / 1000), maxRequests - 1).run();
}

test('address and overall limits accept the last allowed request, refuse the next and clear with their window', async (context) => {
    quiet(context);
    context.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 28, 9) });
    const { database, createBrowser } = createPortal();
    const address = '198.51.100.10';
    await fillCounter(database, RESIDENCE_FORM_READ_ADDRESS_LIMIT, address);
    const [campus, neighbour] = [createBrowser(address), createBrowser('198.51.100.11')];
    const id = await campus.grant();
    assert.deepEqual(outcome(await createBrowser(address).start()), [429, 'RATE_LIMITED']);
    const otherId = await neighbour.grant();

    await fillCounter(database, RESIDENCE_FORM_READ_PAGE_LIMIT, address);
    assert.equal((await campus.page(id, 1)).status, 200);
    assert.deepEqual(outcome(await campus.page(id, 2)), [429, 'RATE_LIMITED']);
    assert.equal((await neighbour.page(otherId, 1)).status, 200);
    context.mock.timers.tick(RESIDENCE_FORM_READ_ADDRESS_LIMIT.windowSeconds * 1000);
    const nextId = await createBrowser(address).start();
    assert.equal(nextId.status, 201);

    database.exec(`UPDATE public_rate_limits SET request_count = ${RESIDENCE_FORM_READ_GLOBAL_LIMIT.maxRequests - 1}
        WHERE endpoint = '${RESIDENCE_FORM_READ_GLOBAL_LIMIT.endpoint}'`);
    const last = await neighbour.grant();
    // An invalid image does not use up a place of all students.
    assert.equal((await neighbour.page(last, 1, new Uint8Array(200))).status, 422);
    assert.equal((await neighbour.page(last, 2)).status, 200);
    const late = await neighbour.grant();
    assert.deepEqual(outcome(await neighbour.page(late, 1)), [503, 'FORM_READ_UNAVAILABLE']);
    context.mock.timers.tick(RESIDENCE_FORM_READ_GLOBAL_LIMIT.windowSeconds * 1000);
    assert.equal((await neighbour.page(await neighbour.grant(), 1)).status, 200);
});

test('addresses of one IPv6 network count as one sender', async () => {
    const { database, createBrowser } = createPortal();
    for (const address of ['2001:db8:0:1::5', '2001:DB8:0:1:aaaa:bbbb:cccc:dddd', '2001:db8::1:0:0:0:9', '2001:db8:0:2::5']) {
        assert.equal((await createBrowser(address).start()).status, 201);
    }
    const counts = database.prepare('SELECT request_count FROM public_rate_limits WHERE endpoint = ? ORDER BY request_count')
        .bind(RESIDENCE_FORM_READ_ADDRESS_LIMIT.endpoint).all().results.map((row) => row.request_count);
    assert.deepEqual(counts, [1, 3]);
});

test('a failing database refuses instead of reading without a limit', async (context) => {
    const errors = context.mock.method(console, 'error', () => {});
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [] }));
    const { environment, database, createBrowser } = createPortal(createReader({ read }));
    const browser = createBrowser();
    const id = await browser.grant();
    environment.DB = { prepare() { throw new Error(SECRET_TEXT); } };
    assert.deepEqual(outcome(await browser.start()), [503, 'FORM_READ_UNAVAILABLE']);
    assert.deepEqual(outcome(await browser.page(id)), [503, 'FORM_READ_UNAVAILABLE']);
    // Only the limiter fails; the grant itself is valid.
    environment.DB = { prepare: (sql) => { if (sql.includes('blocked_until')) throw new Error(SECRET_TEXT); return database.prepare(sql); } };
    assert.deepEqual(outcome(await browser.page(id)), [503, 'FORM_READ_UNAVAILABLE']);
    assert.equal(read.mock.callCount(), 0);
    assert.ok(errors.mock.calls.every(({ arguments: values }) => !JSON.stringify(values).includes(SECRET_TEXT)));
});

test('only a JPEG of a sensible size reaches the PC', async (context) => {
    quiet(context);
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [] }));
    const { createBrowser } = createPortal(createReader({ read }));
    const attempt = async (body, headers) => {
        const browser = createBrowser(`10.0.0.${read.mock.callCount()}`);
        return outcome(await browser.page(await browser.grant(), 1, body, headers));
    };
    for (const type of ['image/png', 'application/pdf', '']) assert.deepEqual(await attempt(createJpeg(), { 'Content-Type': type }), [415, 'UNSUPPORTED_MEDIA_TYPE']);
    const invalid = [422, 'INVALID_IMAGE'];
    const png = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 13, 10, 26, 10]);
    for (const body of [new Uint8Array(), png, createJpeg().subarray(0, 12), createJpeg(599, 2000), createJpeg(2000, 599),
        createJpeg(2601, 1000), createJpeg(1000, 2601), createJpeg(2500, 2500), createJpeg(0, 0)]) assert.deepEqual(await attempt(body), invalid);
    const tooLarge = [413, 'REQUEST_TOO_LARGE'];
    assert.deepEqual(await attempt(createJpeg(), { 'Content-Length': '3000001' }), tooLarge);
    assert.deepEqual(await attempt(createJpeg(1600, 2263, 3_000_001)), tooLarge);
    assert.equal(read.mock.callCount(), 0);
    for (const body of [createJpeg(600, 600), createJpeg(2300, 2600), createJpeg(1600, 2263, 3_000_000)]) assert.deepEqual(await attempt(body), [200, null]);
});

test('an endless body is cut off at the limit even without a declared length', async (context) => {
    quiet(context);
    const { environment, createBrowser } = createPortal();
    const browser = createBrowser();
    const id = await browser.grant();
    let sent = 0;
    const body = new ReadableStream({ pull(controller) { sent += 1; controller.enqueue(new Uint8Array(100_000)); } });
    const response = await worker.fetch(new Request(`https://portal.test${BASE}/${id}/pages/1`, { method: 'POST', body, duplex: 'half', headers: {
        Origin: 'https://portal.test', 'Content-Type': 'image/jpeg', Cookie: `residence_form_read_${id}=${browser.cookies.get(`residence_form_read_${id}`)}` } }), environment, {});
    assert.equal(response.status, 413);
    assert.ok(sent < 40);
});

test('the JPEG size is found behind other segments and broken headers give none', () => {
    const at = (...bytes) => readJpegSize(new Uint8Array(bytes));
    assert.deepEqual(readJpegSize(createJpeg(1200, 1700)), { width: 1200, height: 1700 });
    // Padding, a table segment (C4) that is no frame header, then a progressive frame (C2).
    assert.deepEqual(at(0xFF, 0xD8, 0xFF, 0xFF, 0xC4, 0, 3, 9, 0xFF, 0xC2, 0, 17, 8, 1, 2, 3, 4), { width: 772, height: 258 });
    for (const bytes of [[], [0xFF, 0xD8], [0xFF, 0xD8, 0xFF, 0xDA, 0, 8, 0, 0], [0xFF, 0xD8, 0xFF, 0xE0, 0, 0, 0, 0], [0xFF, 0xD8, 0, 0, 0, 0],
        [0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF, 0, 0], [0xFF, 0xD8, 0xFF, 0xC0, 0, 17, 8, 1]]) assert.equal(at(...bytes), null);
});

test('student reading can be switched off alone; staff keep reading', async (context) => {
    quiet(context);
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [['a', 0, 0, 9, 9]] }));
    const { environment, createBrowser } = createPortal(createReader({ read }));
    const browser = createBrowser();
    const id = await browser.grant();
    environment.OFFICE_OCR_READ = 'staff';
    assert.deepEqual(outcome(await browser.page(id)), [503, 'FORM_READ_UNAVAILABLE'], 'also for a read that has started');
    assert.deepEqual(outcome(await createBrowser().start()), [503, 'FORM_READ_UNAVAILABLE']);
    assert.equal(read.mock.callCount(), 0);
    assert.ok(await readOnOfficePc(new Uint8Array([1]), environment));
    assert.equal(read.mock.callCount(), 1);
});

test('without a PC that can read there is no grant, and retrying costs the student nothing', async (context) => {
    quiet(context);
    const unavailable = [503, 'FORM_READ_UNAVAILABLE'];
    for (const options of [{ OFFICE_OCR_READ: 'off' }, { OFFICE_OCR: undefined }]) {
        const browser = createPortal(undefined, options).createBrowser();
        assert.deepEqual(outcome(await browser.start()), unavailable);
        assert.equal(browser.cookies.size, 0);
    }
    let status = 'offline';
    const { createBrowser } = createPortal(createReader({ estimate: async () => ({ status, pageMs: 9_000, waitMs: 1 }) }));
    const browser = createBrowser();
    for (let count = 0; count < 12; count += 1) assert.deepEqual(outcome(await browser.start()), unavailable);
    status = 'busy';
    assert.deepEqual(outcome(await browser.start()), unavailable);
    status = 'ok';
    assert.equal((await browser.start()).status, 201);
});

test('every reading without an answer is the same quiet 503', async (context) => {
    quiet(context);
    for (const answer of [{ status: 'offline' }, { status: 'busy' }, { status: 'failed' }, { status: 'timeout' }, null, { status: 'ok', lines: 'x' }]) {
        const browser = createPortal(createReader({ read: async () => answer })).createBrowser();
        const { status, body } = await browser.page(await browser.grant());
        assert.deepEqual([status, body.error.code], [503, 'FORM_READ_UNAVAILABLE']);
        assert.doesNotMatch(body.error.message, /offline|busy|failed/);
    }
    const empty = createPortal(createReader({ read: async () => ({ status: 'ok', lines: [] }) })).createBrowser();
    assert.equal((await empty.page(await empty.grant())).body.page.is_form, false);
    const titled = createPortal(createReader({ read: async () => ({ status: 'ok', lines: [['İKAMET İZNİ ÖĞRENCİ KAYIT FORMU', 400, 60, 900, 90]] }) })).createBrowser();
    const { page } = (await titled.page(await titled.grant())).body;
    assert.deepEqual([page.is_form, page.code_is_handwritten, page.fields.passport_number, page.cells], [true, false, null, null]);
});

test('page.cells passthrough keeps only bounded anchors and allowed candidate items', () => {
    const quad = [[10, 20], [300, 20], [300, 60], [10, 60]];
    const valid = {
        anchors: Array.from({ length: 24 }, (_, index) => [index, index + 1, index + 10, index + 20]),
        items: [
            { field: 'first_name', text: 'DENİZ', quad, extra: 'drop-me' },
            { field: 'last_name', text: 'ÖRNEK', quad },
            { field: 'student_email', text: 'deniz@example.test', quad }
        ],
        extra: 'ignored'
    };
    const sanitized = sanitizePageCells(valid);
    assert.equal(sanitized.anchors.length, 24);
    assert.deepEqual(Object.keys(sanitized), ['anchors', 'items']);
    assert.deepEqual(sanitized.items, [
        { field: 'first_name', text: 'DENİZ', quad },
        { field: 'last_name', text: 'ÖRNEK', quad },
        { field: 'student_email', text: 'deniz@example.test', quad }
    ]);

    const item = { field: 'first_name', text: 'ALİ', quad };
    const invalidCases = [
        null,
        undefined,
        [],
        { anchors: Array.from({ length: 25 }, () => [0, 0, 1, 1]), items: [] },
        { anchors: [[0, 0, 1]], items: [] },
        { anchors: [[0, 0, Number.NaN, 1]], items: [] },
        { anchors: 'bad', items: [] },
        { anchors: [], items: Array.from({ length: 13 }, () => item) },
        { anchors: [], items: [{ ...item, field: 'passport_number' }] },
        { anchors: [], items: [{ ...item, field: 'toString' }] },
        { anchors: [], items: [{ ...item, text: '' }] },
        { anchors: [], items: [{ ...item, text: 'x'.repeat(201) }] },
        { anchors: [], items: [{ ...item, text: 123 }] },
        { anchors: [], items: [{ ...item, quad: quad.slice(0, 3) }] },
        { anchors: [], items: [{ ...item, quad: [[10, 20], [300, 20], [300, 60], [10, Number.POSITIVE_INFINITY]] }] }
    ];
    for (const candidate of invalidCases) {
        assert.equal(sanitizePageCells(candidate), null);
    }
});

test('a silent relay is given up after 45 seconds and its page is withdrawn', async (context) => {
    quiet(context);
    const ids = [];
    const cancelled = [];
    const browser = createPortal(createReader({ read: (page, { id }) => { ids.push(id); return new Promise(() => {}); },
        cancel: async (id) => { cancelled.push(id); } })).createBrowser();
    const id = await browser.grant();
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const answer = browser.page(id);
    await until(() => ids.length === 1);
    context.mock.timers.tick(44_999);
    await settle();
    assert.deepEqual(cancelled, []);
    context.mock.timers.tick(1);
    assert.deepEqual(outcome(await answer), [503, 'FORM_READ_UNAVAILABLE']);
    assert.deepEqual(cancelled, ids);
});

test('an older relay without estimate and cancel still reads', async (context) => {
    quiet(context);
    const browser = createPortal({ read: async () => ({ status: 'ok', lines: [] }) }).createBrowser();
    const { status, body } = await browser.start();
    assert.equal(status, 201);
    assert.deepEqual([body.read.estimated_page_seconds, body.read.estimated_wait_seconds], [null, null]);
    assert.equal((await browser.page(body.read.id)).status, 200);
    assert.equal((await browser.end(body.read.id)).status, 200);
});

test('ending a grant is repeatable, final and leaves other grants alone', async (context) => {
    quiet(context);
    const cancelled = [];
    const { createBrowser } = createPortal(createReader({ cancel: async (id) => { cancelled.push(id); } }));
    const browser = createBrowser();
    const [first, second] = [await browser.grant(), await browser.grant()];
    for (let count = 0; count < 2; count += 1) assert.deepEqual(outcome(await browser.end(first)), [200, null]);
    assert.equal(new Set(cancelled).size, 2);
    assert.deepEqual(outcome(await browser.page(first)), [409, 'FORM_READ_CANCELLED']);
    assert.equal((await browser.page(second)).status, 200);
});

test('cancelling during a slow upload starts no reading', async (context) => {
    quiet(context);
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [] }));
    const { environment, createBrowser } = createPortal(createReader({ read }));
    const browser = createBrowser();
    const id = await browser.grant();
    let finish;
    const body = new ReadableStream({ start(controller) { finish = () => { controller.enqueue(createJpeg()); controller.close(); }; } });
    const answer = worker.fetch(new Request(`https://portal.test${BASE}/${id}/pages/1`, { method: 'POST', body, duplex: 'half', headers: {
        Origin: 'https://portal.test', 'Content-Type': 'image/jpeg', Cookie: `residence_form_read_${id}=${browser.cookies.get(`residence_form_read_${id}`)}` } }), environment, {});
    await settle();
    await browser.end(id);
    finish();
    assert.equal((await answer).status, 409);
    assert.equal(read.mock.callCount(), 0);
});

test('with the real queue: cancel frees the place, a late answer is ignored and staff go first', async (context) => {
    quiet(context);
    const office = createOffice();
    const pc = office.connect();
    const { createBrowser } = createPortal(office.link);
    const students = await Promise.all(['198.51.100.1', '198.51.100.2', '198.51.100.3'].map(async (address) => {
        const browser = createBrowser(address);
        return { browser, id: await browser.grant() };
    }));
    const pages = [];
    for (const { browser, id } of students) { pages.push(browser.page(id)); await until(() => office.link.jobs.size === pages.length); }
    const staff = office.link.read(new Uint8Array([7]));
    assert.equal(pc.sent.length, 1);

    // The first page is on the PC, the second waits.
    for (const index of [0, 1]) {
        assert.equal((await students[index].browser.end(students[index].id)).status, 200);
        assert.deepEqual(outcome(await pages[index]), [409, 'FORM_READ_CANCELLED']);
    }
    assert.equal(pc.sent.length, 1);
    office.answer(pc, pc.sent[0], SECRET_TEXT);
    assert.equal(pc.sent[1][36], 7);
    office.answer(pc);
    assert.equal((await staff).status, 'ok');
    assert.equal(pc.sent.length, 3);
    office.answer(pc);
    assert.equal((await pages[2]).status, 200);
    assert.equal(new Set(pc.sent.map(readId)).size, 3);
});

test('with the real queue: one address leaves two places free', async (context) => {
    quiet(context);
    const office = createOffice();
    office.connect();
    const { createBrowser } = createPortal(office.link);
    const open = async (address) => { const browser = createBrowser(address); return { browser, id: await browser.grant() }; };
    const agency = [];
    for (let count = 0; count < 4; count += 1) agency.push(await open('203.0.113.5'));
    const student = await open('203.0.113.6');
    const waiting = [];
    const hold = async (browser, id) => {
        waiting.push(browser.page(id));
        await until(() => office.link.jobs.size === waiting.length);
    };
    for (const { browser, id } of agency.slice(0, 3)) await hold(browser, id);
    assert.deepEqual(outcome(await agency[3].browser.page(agency[3].id)), [503, 'FORM_READ_UNAVAILABLE']);
    // The agency is told before the next upload, too.
    assert.deepEqual(outcome(await createBrowser('203.0.113.5').start()), [503, 'FORM_READ_UNAVAILABLE']);
    await hold(student.browser, student.id);
    for (const { browser, id } of [...agency.slice(0, 3), student]) await browser.end(id);
    await Promise.all(waiting);
});

test('the staff reading address stays closed to students, with or without a grant', async (context) => {
    const read = context.mock.fn(async () => ({ status: 'ok', lines: [] }));
    const browser = createPortal(createReader({ read })).createBrowser();
    const send = () => browser.send('/api/ocr', { body: createJpeg(), headers: { 'Content-Type': 'application/octet-stream' } });
    assert.ok([401, 403].includes((await send()).status));
    await browser.grant();
    browser.cookies.set('application_session', 'x'.repeat(43));
    assert.ok([401, 403].includes((await send()).status));
    assert.equal(read.mock.callCount(), 0);
});
