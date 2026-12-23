import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { generateApplicationReference } from '../src/server/auth/applicationAccessCode.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import worker from '../src/server/worker.js';
import { createTebligatEventsPanel } from '../src/staff/tebligatEvents.js';
import { openTebligatDialog } from '../src/ui/tebligatDialog.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const PATH = '/api/staff/tebligat-events';

function createEnvironment() {
    const database = new TestD1Database();
    applyAllMigrations(database);
    return { database, environment: {
        DB: database,
        DOCUMENTS: { async head() { return null; }, async put() {}, async get() { return null; }, async delete() {} },
        APP_ENV: 'production', PHYSICAL_INTAKE_MODE: 'on', STAFF_SHARED_USERNAME: 'reviewer-1'
    } };
}

function createRequest(path, { method = 'GET', body, cookie, origin = 'https://portal.test' } = {}) {
    const headers = new Headers();
    if (origin !== null) headers.set('Origin', origin);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    return new Request(`https://portal.test${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
}

async function seedStaff(environment, database, {
    id = 'reviewer-1',
    username = id,
    token = 'reviewer-session-token-000000000000000000',
    role = 'reviewer',
    displayName = 'Ayşe Görevli',
    lastSeenAt = new Date().toISOString()
} = {}) {
    environment.STAFF_SHARED_USERNAME = username;
    await database.prepare(`
        INSERT OR IGNORE INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES (?, ?, ?, 'test-hash', ?, ?)
    `).bind(id, username, username.toLowerCase(), displayName, role).run();
    await database.prepare(`
        INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, last_seen_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', ?)
    `).bind(crypto.randomUUID(), id, await hashSessionToken(token), lastSeenAt).run();
    return `staff_session=${token}`;
}

let seedCounter = 0;

async function seedOnlineApplication(database, {
    id = crypto.randomUUID(),
    studentNumber = `260000${String(++seedCounter).padStart(4, '0')}`,
    status = 'under_review',
    applicationType = 'initial',
    firstName = 'Ayşe',
    lastName = 'Yılmaz',
    phone = '+905551112233',
    nationality = 'Türkmenistan',
    referenceNumber = generateApplicationReference(),
    createdAt = '2026-11-10T09:00:00.000Z',
    updatedAt = '2026-11-10T09:00:00.000Z'
} = {}) {
    const studentId = `student-${id}`;
    await database.prepare(`
        INSERT INTO students (id, student_number, normalized_student_number)
        VALUES (?, ?, ?)
    `).bind(studentId, studentNumber, studentNumber.toUpperCase()).run();
    await database.prepare(`
        INSERT INTO applications (
            id, student_id, application_type, status, first_name, last_name,
            student_phone, nationality, is_under_18, address_evidence_type,
            document_policy_version, reference_number, created_at, updated_at, submitted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 'rental_contract', 1, ?, ?, ?, ?)
    `).bind(
        id, studentId, applicationType, status, firstName, lastName,
        phone, nationality, referenceNumber, createdAt, updatedAt, createdAt
    ).run();
    return { id, studentNumber, referenceNumber, updatedAt };
}

function post(environment, cookie, recordId, type, { id = crypto.randomUUID(), recordKind = 'online', origin } = {}) {
    return worker.fetch(createRequest(PATH, { method: 'POST', cookie, origin, body: { id, recordKind, recordId, type } }), environment);
}

test('prints and one delivery are stored with the staff account and server time', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    const { id } = await seedOnlineApplication(database, { status: 'sent_to_migration' });

    const eventId = crypto.randomUUID();
    assert.equal((await post(environment, cookie, id, 'printed', { id: eventId })).status, 200);
    assert.equal((await post(environment, cookie, id, 'printed', { id: eventId })).status, 200, 'a retry is safe');
    assert.equal((await post(environment, cookie, id, 'printed')).status, 200);
    assert.equal((await post(environment, cookie, id, 'delivered')).status, 200);
    assert.equal((await post(environment, cookie, id, 'delivered')).status, 200);

    const response = await worker.fetch(createRequest(`${PATH}?recordKind=online&recordId=${id}`, { cookie }), environment);
    const { available, events } = await response.json();
    assert.equal(available, true);
    assert.deepEqual(events.map(({ type }) => type).sort(), ['delivered', 'printed', 'printed']);
    assert.ok(events.every(({ staffName, at }) => staffName === 'Ayşe Görevli' && Math.abs(Date.now() - Date.parse(at)) < 60_000));
});

test('tebligat events need a staff session, the same origin, a real record and a suitable status', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    const { id } = await seedOnlineApplication(database, { status: 'under_review' });

    assert.equal((await post(environment, undefined, id, 'printed')).status, 401);
    assert.equal((await post(environment, cookie, id, 'printed', { origin: 'https://other.test' })).status, 403);
    assert.equal((await post(environment, cookie, id, 'printed')).status, 409);
    assert.equal((await post(environment, cookie, id, 'delivered')).status, 409);
    assert.equal((await post(environment, cookie, crypto.randomUUID(), 'printed')).status, 404);
    assert.equal((await post(environment, cookie, id, 'other')).status, 400);
    assert.equal((await post(environment, cookie, id, 'printed', { id: 'x' })).status, 400);
    assert.equal((await worker.fetch(createRequest(PATH, { method: 'DELETE', cookie }), environment)).status, 405);
    assert.equal(database.prepare('SELECT count(*) AS n FROM tebligat_events').bind().first().n, 0);
});

test('a printed tebligat can be handed over after the record has moved on', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    const { id } = await seedOnlineApplication(database, { status: 'sent_to_migration' });
    await post(environment, cookie, id, 'printed');
    await database.prepare("UPDATE applications SET status='completed' WHERE id=?").bind(id).run();
    assert.equal((await post(environment, cookie, id, 'delivered')).status, 200);
    assert.equal((await post(environment, cookie, id, 'printed')).status, 409);
});

test('the detail keeps working before the tebligat_events migration is applied', async () => {
    const { environment, database } = createEnvironment();
    database.exec('DROP TABLE tebligat_events');
    const cookie = await seedStaff(environment, database);
    const { id } = await seedOnlineApplication(database, { status: 'sent_to_migration' });
    const response = await worker.fetch(createRequest(`${PATH}?recordKind=online&recordId=${id}`, { cookie }), environment);
    const { available, events } = await response.json();
    assert.deepEqual([response.status, available, events], [200, false, []]);
    assert.equal((await post(environment, cookie, id, 'printed')).status, 503);
});

function createPanelDom(context, fetcher) {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://portal.test/yetkili/' });
    context.after(() => dom.window.close());
    dom.window.fetch = fetcher;
    return dom.window.document;
}
const reply = (body, ok = true) => ({ ok, json: async () => body });
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const PRINT = { type: 'printed', at: '2026-12-23T11:30:00.000Z', staffName: 'Ofis' };

test('the detail lists earlier prints and the dialog warns without blocking', async (context) => {
    const document = createPanelDom(context, async () => reply({ available: true, events: [PRINT] }));
    const { element, dialogOptions } = createTebligatEventsPanel(document, { recordKind: 'online', recordId: 'a' });
    document.body.append(element);
    assert.equal(element.hidden, true);
    await settle();
    assert.equal(element.hidden, false);
    assert.match(element.textContent, /Tebligat yazdırıldı · 23\.12\.2026 14:30 · Ofis/);

    const dialog = openTebligatDialog(document, { firstName: 'Ada' }, null, dialogOptions);
    assert.match(dialog.querySelector('.tebligat-dialog-print-notice').textContent, /daha önce 1 kez yazdırıldı\. Son yazdırma: 23\.12\.2026 14:30/);
    assert.equal(dialog.querySelector('[data-action="submit-tebligat"]').disabled, false);
});

test('a record without prints shows no panel and no warning', async (context) => {
    const document = createPanelDom(context, async () => reply({ available: true, events: [] }));
    const { element, dialogOptions } = createTebligatEventsPanel(document, { recordKind: 'physical', recordId: 'b' });
    document.body.append(element);
    await settle();
    assert.equal(element.hidden, true);
    assert.equal(openTebligatDialog(document, {}, null, dialogOptions).querySelector('.tebligat-dialog-print-notice'), null);
});

test('delivery is asked once more, then saved; re-rendering keeps the history without another request', async (context) => {
    const requests = [];
    const document = createPanelDom(context, async (url, init = {}) => {
        requests.push(init.method || 'GET');
        return reply({ available: true, events: init.method === 'POST' ? [{ ...PRINT, type: 'delivered' }, PRINT] : [PRINT] });
    });
    const target = { recordKind: 'online', recordId: 'c' };
    document.body.append(createTebligatEventsPanel(document, target).element);
    await settle();
    const second = createTebligatEventsPanel(document, target).element;
    document.body.replaceChildren(second);
    assert.match(second.textContent, /Tebligat yazdırıldı/);
    second.querySelector('[data-action="tebligat-delivered"]').click();
    assert.deepEqual(requests, ['GET']);
    second.querySelector('[data-action="confirm-tebligat-delivered"]').click();
    await settle();
    assert.deepEqual(requests, ['GET', 'POST']);
    assert.match(second.textContent, /Tebligat teslim edildi · 23\.12\.2026 14:30/);
    assert.equal(second.querySelector('[data-action="tebligat-delivered"]'), null);
});

test('a print that could not be saved is reported and retried with the same event ID', async (context) => {
    const ids = [];
    const document = createPanelDom(context, async (url, init = {}) => {
        if (init.method !== 'POST') return reply({ available: true, events: [] });
        ids.push(JSON.parse(init.body).id);
        return ids.length === 1 ? reply({}, false) : reply({ available: true, events: [PRINT] });
    });
    const { element, dialogOptions } = createTebligatEventsPanel(document, { recordKind: 'online', recordId: 'd' });
    document.body.append(element);
    await settle();
    await dialogOptions.onPrinted();
    assert.match(element.querySelector('[role="alert"]').textContent, /yazdırma kaydı tutulamadı/);
    element.querySelector('[data-action="retry-tebligat-event"]').click();
    await settle();
    assert.equal(element.querySelector('[role="alert"]'), null);
    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1]);
});
