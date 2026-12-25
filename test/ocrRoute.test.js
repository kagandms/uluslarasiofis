import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deriveStaffPasswordHash } from '../src/server/auth/passwordHash.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import worker from '../src/server/worker.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const migrationSql = readFileSync(new URL('../migrations/0001_backend_foundation.sql', import.meta.url), 'utf8');
const PASSWORD_HASH = await deriveStaffPasswordHash('test-only secure staff password');
const TOKEN = 'o'.repeat(43);

async function createEnvironment(options = {}) {
    const database = new TestD1Database();
    database.exec(migrationSql);
    await database.prepare(`
        INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('staff-1', 'test.staff', 'test.staff', ?, 'Test Staff', 'admin')
    `).bind(PASSWORD_HASH).run();
    await database.prepare(`
        INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at) VALUES ('session-1', 'staff-1', ?, ?)
    `).bind(await hashSessionToken(TOKEN), new Date(Date.now() + 60_000).toISOString()).run();
    return { DB: database, STAFF_SHARED_USERNAME: 'test.staff', ...options };
}

function postOcr(environment) {
    return worker.fetch(new Request('https://portal.test/api/ocr', {
        method: 'POST',
        headers: {
            Origin: 'https://portal.test', Cookie: `staff_session=${TOKEN}`, 'Content-Type': 'application/octet-stream'
        },
        body: new Uint8Array([1, 2, 3])
    }), environment, {});
}

const createOffice = (read) => createEnvironment({ OFFICE_OCR_READ: 'only', OFFICE_OCR: { read } });

test('the page is read on the office PC and nothing is sent to an outside service', async (context) => {
    const outside = context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected outside call'); });
    context.mock.method(console, 'log', () => {});
    const pages = [];
    const response = await postOcr(await createOffice(async (page) => {
        pages.push([...page]);
        return { status: 'ok', lines: [['YEREL', 0, 0, 50, 10]] };
    }));

    assert.equal(response.status, 200);
    assert.equal((await response.json()).responses[0].textAnnotations[0].description, 'YEREL');
    assert.deepEqual(pages, [[1, 2, 3]]);
    assert.equal(outside.mock.callCount(), 0);
});

test('staff get an explanation when the office PC cannot answer or reading is switched off', async (context) => {
    const outside = context.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected outside call'); });
    context.mock.method(console, 'log', () => {});
    const OFFICE_OCR = { read: async () => ({ status: 'offline' }) };
    for (const options of [{ OFFICE_OCR_READ: 'only', OFFICE_OCR }, { OFFICE_OCR }, { OFFICE_OCR_READ: 'only' }]) {
        const response = await postOcr(await createEnvironment(options));
        assert.equal(response.status, 503);
        assert.match((await response.json()).error.message, /elle girin/);
    }
    assert.equal(outside.mock.callCount(), 0);
});

test('a visitor without a staff session never reaches the office PC', async () => {
    let reads = 0;
    const environment = await createOffice(async () => { reads += 1; return { status: 'offline' }; });
    const response = await worker.fetch(new Request('https://portal.test/api/ocr', {
        method: 'POST', headers: { Origin: 'https://portal.test' }, body: new Uint8Array([1])
    }), environment, {});
    assert.equal(response.status, 401);
    assert.equal(reads, 0);
});
