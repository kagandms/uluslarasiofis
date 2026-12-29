import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { readOfficeControls, sendOfficeCommand } from '../src/server/services/officeControl.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const [PC_1, PC_2] = ['okul-pc-runner-1', 'okul-pc-runner-2'];
const PIN = 'synthetic-pin-1';
const TOKEN = 's'.repeat(43);
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const control = (name, services = { scanner: { state: 'running' }, reader: { state: 'running' } }, connected = true) =>
    ({ name, connected, last_seen_at: ago(1000), reported_at: ago(1000), report: { services, program: 'e85299b', update: 'none' } });

async function createPortal({ role = 'admin', controls = [control(PC_1), control(PC_2)], readers = [], answer = { status: 'done' } } = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    database.prepare('INSERT INTO staff_users(id,username,normalized_username,password_hash,display_name,role) VALUES (?,?,?,?,?,?)')
        .bind('staff-1', 'ofis', 'ofis', 'test-hash', 'Ofis', role).run();
    database.prepare("INSERT INTO staff_sessions(id,staff_user_id,token_hash,expires_at) VALUES ('session','staff-1',?,?)")
        .bind(await hashSessionToken(TOKEN), ago(-3_600_000)).run();
    const sent = [];
    const relay = { status: async () => readers, controls: async () => controls,
        command: async (...values) => { sent.push(values); if (answer instanceof Error) throw answer; return answer; } };
    const environment = { DB: database, APP_ENV: 'test', STAFF_SHARED_USERNAME: 'ofis', STAFF_ROSTER_PIN: PIN, OFFICE_OCR_READ: 'only', OFFICE_OCR: relay };
    const post = async (body, { origin = 'https://portal.test', cookie = `staff_session=${TOKEN}`, method = 'POST' } = {}) => {
        const response = await worker.fetch(new Request('https://portal.test/api/staff/office-pcs/command', { method,
            headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
            ...(method === 'POST' ? { body: JSON.stringify({ pc: PC_2, service: 'scanner', action: 'start', pin: PIN, ...body }) } : {}) }), environment);
        const payload = await response.json();
        return [response.status, payload.error?.code ?? payload.status, payload];
    };
    const audit = () => database.prepare("SELECT event_type,actor_staff_id,safe_metadata_json FROM audit_events WHERE event_type LIKE 'office_pc.%' ORDER BY rowid").all().results
        .map((row) => [row.event_type, row.actor_staff_id, JSON.parse(row.safe_metadata_json)]);
    const beat = (id, seen = 10_000) => database.prepare(`INSERT OR REPLACE INTO scanner_heartbeats(runner_id,health,engine_version,signature_version,signature_updated_at,seen_at)
        VALUES (?,'ready','1','1',?,?)`).bind(id, ago(0), ago(seen)).run();
    return { database, environment, sent, post, audit, beat };
}

test('a command needs an admin, the management PIN and a fixed pair; the record holds no PIN', async () => {
    const portal = await createPortal();
    assert.deepEqual((await portal.post({})).slice(0, 2), [200, 'done']);
    assert.deepEqual(portal.sent, [[PC_2, 'scanner', 'start']]);
    const metadata = { officePc: PC_2, service: 'scanner', action: 'start' };
    assert.deepEqual(portal.audit(), [['office_pc.command_requested', 'staff-1', metadata], ['office_pc.command_finished', 'staff-1', { ...metadata, result: 'done' }]]);

    for (const [body, options, status] of [[{ service: 'cmd' }, {}, 400], [{ action: 'restart' }, {}, 400], [{ pc: '../x' }, {}, 400], [{ path: 'C:/x' }, {}, 400],
        [{ confirm_last: 'yes' }, {}, 400], [{}, { origin: 'https://other.test' }, 403], [{}, { cookie: '' }, 401], [{}, { method: 'GET' }, 405]]) {
        assert.equal((await portal.post(body, options))[0], status, JSON.stringify([body, options]));
    }
    assert.equal(portal.sent.length, 1);
    const reviewer = await createPortal({ role: 'reviewer' });
    assert.deepEqual((await reviewer.post({})).slice(0, 2), [403, 'FORBIDDEN']);
    assert.deepEqual([reviewer.sent, reviewer.audit()], [[], []]);
});

test('without the right PIN nothing is sent, recorded or logged, and guessing shares the timesheet\'s limit', async (context) => {
    const portal = await createPortal();
    const logs = [];
    for (const method of ['log', 'warn', 'error', 'info']) context.mock.method(console, method, (...values) => logs.push(JSON.stringify(values)));
    for (const pin of [undefined, '', null, 12]) assert.deepEqual((await portal.post({ pin })).slice(0, 2), [403, 'PIN_REQUIRED']);
    // The login password is no longer accepted, not even as a field.
    assert.equal((await portal.post({ password: PIN }))[0], 400);
    // Right answers give their attempt back.
    for (let index = 0; index < 7; index += 1) assert.equal((await portal.post({}))[1], 'done');
    portal.sent.length = 0;
    const recorded = portal.audit().length;
    for (let index = 0; index < 5; index += 1) assert.deepEqual((await portal.post({ pin: `wrong-${index}` })).slice(0, 2), [403, 'PIN_INVALID']);
    assert.deepEqual((await portal.post({})).slice(0, 2), [429, 'RATE_LIMITED']);
    assert.deepEqual([portal.sent, portal.audit().length], [[], recorded]);
    const people = await worker.fetch(new Request('https://portal.test/api/staff/work-hours/people/remove', { method: 'POST',
        headers: { Origin: 'https://portal.test', Cookie: `staff_session=${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: PIN }) }), portal.environment);
    assert.equal(people.status, 429);
    assert.doesNotMatch(logs.join() + JSON.stringify(portal.audit()), /synthetic-pin|wrong-/);

    portal.environment.STAFF_ROSTER_PIN = '';
    assert.deepEqual((await portal.post({})).slice(0, 2), [503, 'PIN_NOT_CONFIGURED']);
    assert.equal(portal.sent.length, 0);
});

test('closing the last scanner or reader needs a second yes', async () => {
    const portal = await createPortal();
    const stop = { action: 'stop' };
    portal.beat(PC_2);
    assert.deepEqual((await portal.post(stop)).slice(0, 2), [409, 'LAST_SERVICE']);
    portal.beat(PC_1, 200_000);
    assert.equal((await portal.post(stop))[1], 'LAST_SERVICE');
    assert.equal(portal.sent.length, 0);
    assert.equal((await portal.post({ ...stop, confirm_last: true }))[1], 'done');
    portal.beat(PC_1);
    assert.equal((await portal.post(stop))[1], 'done');

    // Closed a moment ago: its last heartbeat is still fresh.
    const closed = await createPortal({ controls: [control(PC_1, { scanner: { state: 'off' } }), control(PC_2)] });
    closed.beat(PC_1);
    assert.equal((await closed.post(stop))[1], 'LAST_SERVICE');

    const reader = (name, state) => ({ name, state, last_seen_at: ago(0) });
    const alone = await createPortal({ readers: [reader(PC_1, 'offline'), reader(PC_2, 'ready')] });
    assert.equal((await alone.post({ ...stop, service: 'reader' }))[1], 'LAST_SERVICE');
    const both = await createPortal({ readers: [reader(PC_1, 'reading'), reader(PC_2, 'ready')] });
    assert.equal((await both.post({ ...stop, service: 'reader' }))[1], 'done');
});

test('printing is not closed while a page is on its way', async () => {
    const portal = await createPortal({ controls: [control(PC_1, { printer: { state: 'running' } })] });
    const columns = portal.database.prepare('PRAGMA table_info(print_jobs)').all().results.filter((column) => column.notnull && column.dflt_value === null);
    const values = { media_type: 'application/pdf', byte_size: 10, status: 'submission_started' };
    const time = (name) => (/_at$/.test(name) ? ago(0) : `x-${name}`);
    const names = [...new Set([...columns.map(({ name }) => name), 'status', 'lease_until'])];
    portal.database.prepare(`INSERT INTO print_jobs(${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
        .bind(...names.map((name) => name === 'lease_until' ? ago(-60_000) : values[name] ?? time(name))).run();
    const stop = { pc: PC_1, service: 'printer', action: 'stop' };
    assert.deepEqual((await portal.post(stop)).slice(0, 2), [409, 'PRINTING']);
    portal.database.prepare("UPDATE print_jobs SET status='submitted',updated_at='2026-12-28T10:00:00.000Z'").run();
    assert.equal((await portal.post(stop))[1], 'done');
    assert.equal((await readOfficeControls(portal.environment))[0].report.services.printer.last_at, '2026-12-28T10:00:00.000Z');
});

test('no answer is never a success, and an unreachable PC gets nothing', async () => {
    for (const answer of [new Error('lost'), null, {}, { status: 'great' }, { status: 'unknown' }]) {
        const portal = await createPortal({ answer });
        assert.equal((await portal.post({}))[1], 'unknown');
        assert.equal(portal.audit()[1][2].result, 'unknown');
    }
    assert.equal(await sendOfficeCommand({ OFFICE_OCR: { command: () => new Promise(() => {}) } }, {}, { limitMs: 10 }), 'unknown');
    // An offline PC, an unknown PC, and a relay from before this change.
    for (const controls of [[control(PC_2, undefined, false)], [control(PC_1)], null]) {
        const portal = await createPortal({ controls });
        assert.equal((await portal.post({}))[1], 'offline');
        assert.deepEqual([portal.sent.length, portal.audit()[1][2].result], [0, 'offline']);
    }
});

test('the staff status tells who may press and passes on only a valid list', async () => {
    for (const role of ['admin', 'reviewer']) {
        const { environment } = await createPortal({ role });
        const response = await worker.fetch(new Request('https://portal.test/api/staff/scanner/status', { headers: { Cookie: `staff_session=${TOKEN}` } }), environment);
        const status = await response.json();
        assert.equal(status.can_control, role === 'admin');
        assert.deepEqual(status.controls.map(({ name, connected }) => [name, connected]), [[PC_1, true], [PC_2, true]]);
    }
    const read = (controls) => readOfficeControls({ OFFICE_OCR: { controls } }, { limitMs: 10 });
    for (const controls of [undefined, async () => ({}), async () => [null], async () => [{ name: 'a b', last_seen_at: ago(0) }],
        async () => Array(21).fill(control(PC_1)), async () => { throw new Error('no such method'); }, () => new Promise(() => {})]) {
        assert.equal(await read(controls), null);
    }
    const [entry] = await read(async () => [{ ...control(PC_1), secret: 'x', connected: 'yes', report: { x: 1 } }]);
    assert.deepEqual(Object.keys(entry), ['name', 'connected', 'last_seen_at', 'reported_at', 'report']);
    assert.deepEqual([entry.connected, entry.report], [false, null]);
    assert.equal(await readOfficeControls({}), null);
});
