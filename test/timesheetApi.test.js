import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/server/worker.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { deriveStaffPasswordHash } from '../src/server/auth/passwordHash.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const SESSION_TOKEN = 'timesheet-api-session-token-0123456789012345';
const PASSWORD_HASH = await deriveStaffPasswordHash('Timesheet API test password 2026');
const PIN = '2468';
const BASE = '/api/staff/work-hours';
const NOW = '2026-10-15T10:00:00.000Z';

const MUTATIONS = [
    ['POST', BASE], ['PUT', `${BASE}/month`], ['POST', `${BASE}/people`], ['POST', `${BASE}/people/remove`],
    ['PUT', `${BASE}/people/info`], ['PUT', `${BASE}/signatories`]
];

/** Creates a signed-in fixture whose clock stands at `clock.now` for the length of the test. */
async function createFixture(context, { pin = PIN } = {}) {
    const clock = { now: NOW };
    const NativeDate = globalThis.Date;
    globalThis.Date = class extends NativeDate {
        constructor(...args) { super(...(args.length ? args : [clock.now])); }
        static now() { return new NativeDate(clock.now).valueOf(); }
    };
    context.after(() => { globalThis.Date = NativeDate; });

    const database = new TestD1Database();
    applyAllMigrations(database);
    await database.prepare(`INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('staff-1', 'test.staff', 'test.staff', ?, 'Test Staff', 'admin')`).bind(PASSWORD_HASH).run();
    await database.prepare(`INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, last_seen_at)
        VALUES ('session-1', 'staff-1', ?, '2099-01-01T00:00:00.000Z', ?)`).bind(await hashSessionToken(SESSION_TOKEN), NOW).run();
    const environment = { DB: database, STAFF_SHARED_USERNAME: 'test.staff', STAFF_ROSTER_PIN: pin };

    async function call(method, path, body, { hasSession = true, origin = 'https://portal.test' } = {}) {
        // Moving the clock must not expire the session.
        database.prepare('UPDATE staff_sessions SET last_seen_at = ?').bind(clock.now).run();
        const headers = new Headers({ Origin: origin });
        if (hasSession) headers.set('Cookie', `staff_session=${SESSION_TOKEN}`);
        if (body !== undefined) headers.set('Content-Type', 'application/json');
        const response = await worker.fetch(new Request(`https://portal.test${path}`, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        }), environment, {});
        const { requestId, ...payload } = await response.json();
        const { 'x-request-id': requestIdHeader, ...responseHeaders } = Object.fromEntries(response.headers);
        // The random request id may contain the PIN digits by chance, so only its exact shape is checked.
        assert.match(requestId, /^req_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
        assert.equal(requestIdHeader, requestId);
        assert.equal(JSON.stringify([payload, responseHeaders]).includes(PIN), false, 'The PIN must never be returned.');
        return { status: response.status, payload, code: payload.error?.code ?? payload.code };
    }

    const all = (sql) => database.prepare(sql).all().results.map((row) => ({ ...row }));
    return {
        call, clock, database, environment,
        saveMonth: (days, extra = {}) => call('PUT', `${BASE}/month`, { person: 'asaf', month: '2026-10', days, ...extra }),
        hours: () => all('SELECT staff_key, work_date, minutes, source FROM staff_work_hours ORDER BY work_date, staff_key'),
        changes: () => all(`SELECT staff_key, work_date, old_minutes, new_minutes, old_source, new_source, changed_by
            FROM staff_work_hour_changes ORDER BY rowid`)
    };
}

test('every timesheet endpoint needs a session, and every mutation needs the same origin', async (context) => {
    const { call, hours } = await createFixture(context);
    assert.equal((await call('GET', BASE, undefined, { hasSession: false })).status, 401);
    for (const [method, path] of MUTATIONS) {
        assert.equal((await call(method, path, {}, { hasSession: false })).status, 401, path);
        assert.equal((await call(method, path, { pin: PIN }, { origin: 'https://other.example' })).status, 403, path);
    }
    assert.equal((await call('GET', `${BASE}/month`)).status, 405);
    assert.equal((await call('GET', `${BASE}/unknown`)).status, 404);
    assert.deepEqual(hours(), []);
});

test('month edit rejects invalid months, days, durations and people without writing', async (context) => {
    const { call, saveMonth, hours, changes } = await createFixture(context);
    const day = (date, minutes = 60) => ({ date, minutes });
    const invalid = [
        { days: [day('2026-10-32')] }, { days: [day('2026-10-00')] }, { days: [day('not-a-date')] }, { days: [null] },
        { month: '2026-11', days: [day('2026-11-31')] },
        { days: [day('2026-10-20'), day('2026-10-20', 90)] },
        { days: [day('2026-11-01')] },
        { days: [day('2026-10-20', 15)] }, { days: [day('2026-10-20', -30)] }, { days: [day('2026-10-20', 1470)] },
        { days: [day('2026-10-20', '60')] }, { days: [{ date: '2026-10-20' }] },
        { month: '2026-12', days: [day('2026-12-01')] }, { month: '2026-13', days: [] }, { month: undefined, days: [] },
        { days: 'all' }, { days: Array.from({ length: 32 }, () => day('2026-10-20')) },
        { person: 'unknown', days: [day('2026-10-20')] }, { person: ['asaf'], days: [day('2026-10-20')] }
    ];
    for (const extra of invalid) {
        const response = await saveMonth(extra.days, { pin: PIN, ...extra });
        assert.equal(response.status, 400, JSON.stringify(extra).slice(0, 120));
    }
    assert.deepEqual(hours(), []);
    assert.deepEqual(changes(), []);

    const nextMonth = await call('PUT', `${BASE}/month`, { person: 'asaf', month: '2026-11', days: [day('2026-11-30')] });
    assert.deepEqual(nextMonth.payload, { person: 'asaf', month: '2026-11', changed: 1 });
});

test('the month limit crosses the year boundary', async (context) => {
    const { call, clock } = await createFixture(context);
    clock.now = '2026-12-20T10:00:00.000Z';
    const save = (month) => call('PUT', `${BASE}/month`, { person: 'asaf', month, days: [{ date: `${month}-04`, minutes: 540 }] });
    assert.equal((await save('2027-01')).status, 200);
    assert.equal((await save('2027-02')).status, 400);
});

test('a past correction needs the PIN, is atomic with other days, and is audited', async (context) => {
    const { call, saveMonth, hours, changes, database } = await createFixture(context);
    await database.prepare(`INSERT INTO staff_work_hours (id, staff_key, work_date, minutes, created_at, updated_at)
        VALUES ('old', 'asaf', '2026-10-01', 300, 'c', 'u')`).run();
    const days = [
        { date: '2026-10-01', minutes: 540 }, { date: '2026-10-02', minutes: 0 },
        { date: '2026-10-15', minutes: 480 }, { date: '2026-10-16', minutes: 450 }
    ];
    const missing = await saveMonth(days);
    assert.deepEqual([missing.status, missing.code], [403, 'PIN_REQUIRED']);
    const wrong = await saveMonth(days, { pin: '1357' });
    assert.deepEqual([wrong.status, wrong.code], [403, 'PIN_INVALID']);
    assert.equal(hours().length, 1);

    assert.equal((await saveMonth(days, { pin: PIN })).payload.changed, 4);
    assert.deepEqual(hours().map((row) => [row.work_date, row.minutes, row.source]), [
        ['2026-10-01', 540, 'corrected'], ['2026-10-02', 0, 'corrected'],
        ['2026-10-15', 480, 'recorded'], ['2026-10-16', 450, 'planned']
    ]);
    const audit = changes();
    assert.equal(audit.length, 4);
    assert.deepEqual(audit[0], {
        staff_key: 'asaf', work_date: '2026-10-01', old_minutes: 300, new_minutes: 540,
        old_source: 'recorded', new_source: 'corrected', changed_by: 'staff-1'
    });
    assert.deepEqual([audit[1].old_minutes, audit[1].old_source], [null, null]);

    const month = await call('GET', `${BASE}?date=2026-10-15`);
    assert.deepEqual(month.payload.records[0], { staff_key: 'asaf', work_date: '2026-10-16', minutes: 450, source: 'planned' });
});

test('a failing write leaves neither hours nor audit rows', async (context) => {
    const { saveMonth, hours, database } = await createFixture(context);
    database.exec("CREATE TRIGGER fail_hours BEFORE INSERT ON staff_work_hours BEGIN SELECT RAISE(ABORT, 'stop'); END;");
    assert.equal((await saveMonth([{ date: '2026-10-20', minutes: 60 }])).status, 500);
    assert.deepEqual(hours(), []);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM staff_work_hour_changes').first().count, 0);
});

test('a planned day becomes a normal record when the real hours are saved on that day', async (context) => {
    const { call, clock, saveMonth, hours } = await createFixture(context);
    await saveMonth([{ date: '2026-10-16', minutes: 540 }, { date: '2026-10-19', minutes: 540 }]);
    assert.deepEqual(hours().map((row) => row.source), ['planned', 'planned']);

    clock.now = '2026-10-16T10:00:00.000Z';
    const saved = await call('POST', BASE, { person: 'asaf', minutes: 420 });
    assert.deepEqual(saved.payload, { person: 'asaf', workDate: '2026-10-16', minutes: 420 });
    clock.now = '2026-10-19T10:00:00.000Z';
    assert.equal((await saveMonth([{ date: '2026-10-19', minutes: 540 }])).payload.changed, 1);
    assert.deepEqual(hours().map((row) => [row.minutes, row.source]), [[420, 'recorded'], [540, 'recorded']]);
});

test('month edit refuses weekend hours before the PIN, but an old weekend record can be read and removed', async (context) => {
    const { call, saveMonth, hours, changes, database } = await createFixture(context);
    await database.prepare(`INSERT INTO staff_work_hours (id, staff_key, work_date, minutes, created_at, updated_at)
        VALUES ('old', 'asaf', '2026-10-03', 300, 'c', 'u')`).run();
    for (const date of ['2026-10-03', '2026-10-04', '2026-10-17', '2026-10-18']) {
        for (const minutes of [0, 60]) {
            const response = await saveMonth([{ date: '2026-10-19', minutes: 60 }, { date, minutes }], { pin: '1357' });
            assert.deepEqual([response.status, response.code], [400, 'WEEKEND_NOT_ALLOWED'], date);
        }
    }
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM public_rate_limits').first().count, 0);
    assert.deepEqual(hours(), [{ staff_key: 'asaf', work_date: '2026-10-03', minutes: 300, source: 'recorded' }]);
    assert.equal((await call('GET', `${BASE}?date=2026-10-15`)).payload.records.length, 1);

    const removal = [{ date: '2026-10-03', minutes: null }];
    assert.equal((await saveMonth(removal)).code, 'PIN_REQUIRED');
    assert.equal((await saveMonth(removal, { pin: PIN })).payload.changed, 1);
    assert.deepEqual(hours(), []);
    assert.equal(changes().length, 1);
});

test('null removes a record once, and unchanged values write nothing', async (context) => {
    const { saveMonth, hours, changes, database } = await createFixture(context);
    await saveMonth([{ date: '2026-10-20', minutes: 540 }, { date: '2026-10-21', minutes: 540 }]);
    database.exec("UPDATE staff_work_hours SET updated_at = 'marker'");

    assert.equal((await saveMonth([{ date: '2026-10-20', minutes: 540 }, { date: '2026-10-22', minutes: null }])).payload.changed, 0);
    assert.equal((await saveMonth([])).payload.changed, 0);
    assert.equal(changes().length, 2);
    assert.equal(database.prepare("SELECT COUNT(*) AS count FROM staff_work_hours WHERE updated_at = 'marker'").first().count, 2);

    assert.equal((await saveMonth([{ date: '2026-10-20', minutes: null }])).payload.changed, 1);
    assert.deepEqual(hours().map((row) => row.work_date), ['2026-10-21']);
    assert.deepEqual(changes().at(-1), {
        staff_key: 'asaf', work_date: '2026-10-20', old_minutes: 540, new_minutes: null,
        old_source: 'planned', new_source: null, changed_by: 'staff-1'
    });
});

test('an unconfigured PIN closes protected actions but not planning', async (context) => {
    for (const pin of [undefined, '', '   ']) {
        const { call, environment, saveMonth } = await createFixture(context);
        environment.STAFF_ROSTER_PIN = pin;
        for (const response of [
            await saveMonth([{ date: '2026-10-01', minutes: 60 }], { pin: PIN }),
            await call('POST', `${BASE}/people`, { pin: '', name: 'Deniz' }),
            await call('POST', `${BASE}/people/remove`, { pin: PIN, person: 'asaf' })
        ]) assert.deepEqual([response.status, response.code], [503, 'PIN_NOT_CONFIGURED']);
        assert.equal((await saveMonth([{ date: '2026-10-20', minutes: 60 }])).status, 200);
    }
});

test('five wrong PINs block even the correct one for 15 minutes, and correct PINs do not use up the limit', async (context) => {
    const { call, clock, database } = await createFixture(context);
    const correct = () => call('POST', `${BASE}/people/remove`, { pin: PIN, person: 'unknown' });
    const wrong = (pin = '1357') => call('POST', `${BASE}/people/remove`, { pin, person: 'asaf' });
    for (let attempt = 0; attempt < 8; attempt += 1) assert.equal((await correct()).status, 404);

    for (let attempt = 0; attempt < 4; attempt += 1) assert.equal((await wrong()).code, 'PIN_INVALID');
    assert.equal((await correct()).status, 404);
    assert.equal((await wrong(`${PIN}0`)).code, 'PIN_INVALID');
    assert.equal((await correct()).status, 429);
    assert.equal((await wrong()).status, 429);

    const stored = JSON.stringify(database.prepare('SELECT * FROM public_rate_limits').all().results);
    assert.equal(stored.includes('1357') || stored.includes('staff-1'), false);
    clock.now = '2026-10-15T10:15:01.000Z';
    assert.equal((await correct()).status, 404);
});

test('parallel wrong PINs cannot pass the limit', async (context) => {
    const { call } = await createFixture(context);
    const responses = await Promise.all(Array.from({ length: 12 }, () => (
        call('POST', `${BASE}/people/remove`, { pin: '1357', person: 'asaf' })
    )));
    assert.ok(responses.filter(({ code }) => code === 'PIN_INVALID').length <= 5);
    assert.ok(responses.some(({ status }) => status === 429));
});

test('people can be added, refused as duplicates, removed with their history kept, and reactivated', async (context) => {
    const { call, hours } = await createFixture(context);
    const add = (body) => call('POST', `${BASE}/people`, { pin: PIN, ...body });
    assert.equal((await call('POST', `${BASE}/people`, { name: 'Deniz' })).code, 'PIN_REQUIRED');

    const added = await add({ name: '  Işık Çağ ', fullName: 'Işık Çağ Örnek', department: 'Örnek Bölüm', classYear: '2' });
    assert.equal(added.status, 201);
    assert.deepEqual(added.payload.person, {
        key: 'isik_cag', name: 'Işık Çağ', fullName: 'Işık Çağ Örnek', unit: 'Uluslararası Ofis',
        department: 'Örnek Bölüm', classYear: '2', active: true
    });
    assert.equal((await add({ name: 'ışık çağ' })).status, 409);
    assert.equal((await call('POST', BASE, { person: 'isik_cag', minutes: 300 })).status, 200);

    const remove = () => call('POST', `${BASE}/people/remove`, { pin: PIN, person: 'isik_cag' });
    assert.deepEqual((await remove()).payload, { person: 'isik_cag', active: false });
    assert.equal((await remove()).status, 404);
    assert.equal((await call('POST', BASE, { person: 'isik_cag', minutes: 330 })).status, 400);
    assert.deepEqual(hours().map((row) => row.minutes), [300]);

    const monthPeople = async (date) => (await call('GET', `${BASE}?date=${date}`)).payload.people;
    assert.deepEqual((await monthPeople('2026-10-15')).at(-1).active, false);
    assert.equal((await monthPeople('2026-09-15')).some(({ key }) => key === 'isik_cag'), false);
    assert.deepEqual((await monthPeople('2026-09-15')).map(({ key }) => key), ['kagan_samet', 'asaf', 'eyup', 'eray']);

    const reactivated = await add({ name: 'Işık Çağ', unit: 'Başka Birim' });
    assert.equal(reactivated.status, 201);
    assert.deepEqual([reactivated.payload.person.unit, reactivated.payload.person.fullName], ['Başka Birim', '']);
});

test('a removed person keeps correctable history but gets no new hours', async (context) => {
    const { saveMonth } = await createFixture(context);
    const save = (date, minutes) => saveMonth([{ date, minutes }], { person: 'oguz', pin: PIN });
    assert.equal((await save('2026-10-01', 60)).payload.changed, 1);
    assert.equal((await save('2026-10-15', 60)).status, 400);
    assert.equal((await save('2026-10-20', 60)).status, 400);
    assert.equal((await save('2026-10-20', null)).status, 200);
});

test('new people need a usable short name and safe text', async (context) => {
    const { call, database } = await createFixture(context);
    const before = database.prepare('SELECT COUNT(*) AS count FROM staff_timesheet_people').first().count;
    for (const body of [
        {}, { name: '   ' }, { name: 'a'.repeat(41) }, { name: '***' }, { name: 5 }, { name: 'De\nniz' },
        { name: 'Deniz', fullName: 'x'.repeat(121) }, { name: 'Deniz', department: 'a\u0000b' },
        { name: 'Deniz', unit: 'a\u202eb' }, { name: 'Deniz', classYear: 2 }
    ]) assert.equal((await call('POST', `${BASE}/people`, { pin: PIN, ...body })).status, 400, JSON.stringify(body).slice(0, 80));
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM staff_timesheet_people').first().count, before);
});

test('injection-like names are stored as plain text', async (context) => {
    const { call, database } = await createFixture(context);
    const name = "x'); DROP TABLE staff_users;--";
    const fullName = '<img src=x onerror=alert(1)> "%_\\';
    const added = await call('POST', `${BASE}/people`, { pin: PIN, name, fullName });
    assert.equal(added.status, 201);
    assert.equal(added.payload.person.key, 'x_drop_table_staff_users');
    const row = database.prepare("SELECT name, full_name FROM staff_timesheet_people WHERE staff_key='x_drop_table_staff_users'").first();
    assert.deepEqual({ ...row }, { name, full_name: fullName });
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM staff_users').first().count, 1);
});

test('form details and signatories are saved without a PIN and returned by the month read', async (context) => {
    const { call } = await createFixture(context);
    const details = { fullName: ' Asaf Örnek ', unit: 'Örnek Birim', department: '', classYear: '3' };
    const saved = await call('PUT', `${BASE}/people/info`, { person: 'asaf', ...details });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.payload.person, {
        key: 'asaf', name: 'Asaf', fullName: 'Asaf Örnek', unit: 'Örnek Birim', department: '', classYear: '3', active: true
    });
    assert.equal((await call('PUT', `${BASE}/people/info`, { person: 'unknown', ...details })).status, 404);
    assert.equal((await call('PUT', `${BASE}/people/info`, { person: 'asaf', fullName: 'Eksik' })).status, 400);

    const signatories = { headName: 'Örnek Yetkili', secretaryName: 'Örnek Sekreter' };
    assert.deepEqual((await call('PUT', `${BASE}/signatories`, signatories)).payload, { signatories });
    assert.equal((await call('PUT', `${BASE}/signatories`, { headName: 'Tek' })).status, 400);

    const month = (await call('GET', `${BASE}?date=2026-10-15`)).payload;
    assert.deepEqual(month.signatories, signatories);
    assert.deepEqual(month.people.find(({ key }) => key === 'asaf'), saved.payload.person);
    assert.deepEqual([month.month, month.selectedDate, month.today], ['2026-10', '2026-10-15', '2026-10-15']);
});
