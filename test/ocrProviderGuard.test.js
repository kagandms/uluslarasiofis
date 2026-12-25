import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deriveStaffPasswordHash } from '../src/server/auth/passwordHash.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { hashRateLimitIdentity } from '../src/server/security/requestRateLimit.js';
import worker from '../src/server/worker.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const migrationSql = readFileSync(new URL('../migrations/0001_backend_foundation.sql', import.meta.url), 'utf8');
const PASSWORD_HASH = await deriveStaffPasswordHash('test-only secure staff password');
const TOKEN = 'o'.repeat(43);
const FAKE_KEY = 'synthetic-ocr-key';
const DAILY_LIMIT = 500;
const OCR_RESULT = { responses: [{ textAnnotations: [{ description: 'SYNTHETIC' }] }] };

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
    return { DB: database, STAFF_SHARED_USERNAME: 'test.staff', GOOGLE_VISION_API_KEY: FAKE_KEY, ...options };
}

async function seedReadCount(database, count, startedAt = Math.floor(Date.now() / 1000)) {
    await database.prepare(`
        INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count)
        VALUES ('ocr-google-global-daily', ?, ?, ?)
    `).bind(await hashRateLimitIdentity('global'), startedAt, count).run();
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

function mockProviders(context, respond = () => Response.json(OCR_RESULT)) {
    const calls = [];
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push({ url: String(url), headers: new Headers(options.headers) });
        return respond(String(url));
    });
    return calls;
}

test('Google OCR receives its credential in a header and never in the URL', async (context) => {
    const calls = mockProviders(context);
    const response = await postOcr(await createEnvironment());

    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).responses, OCR_RESULT.responses);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://eu-vision.googleapis.com/v1/images:annotate');
    assert.equal(calls[0].headers.get('X-Goog-Api-Key'), FAKE_KEY);
});

test('the daily cap allows the last read and blocks the next one before calling Google', async (context) => {
    const calls = mockProviders(context);
    const environment = await createEnvironment();
    await seedReadCount(environment.DB, DAILY_LIMIT - 1);

    assert.equal((await postOcr(environment)).status, 200);
    const blocked = await postOcr(environment);
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error.code, 'RATE_LIMITED');
    assert.equal(calls.length, 1);
});

test('reads resume once the previous daily window has ended', async (context) => {
    const calls = mockProviders(context);
    const environment = await createEnvironment();
    await seedReadCount(environment.DB, DAILY_LIMIT + 20, Math.floor(Date.now() / 1000) - 86_400);

    assert.equal((await postOcr(environment)).status, 200);
    assert.equal(calls.length, 1);
});

test('a failing usage counter stops the paid call', async (context) => {
    const calls = mockProviders(context);
    const environment = await createEnvironment();
    environment.DB.exec('DROP TABLE public_rate_limits');

    assert.equal((await postOcr(environment)).status, 503);
    assert.equal(calls.length, 0);
});

test('a successful Azure read does not use the Google allowance', async (context) => {
    const calls = mockProviders(context, () => Response.json({ readResult: { blocks: [] } }));
    const environment = await createEnvironment({
        AZURE_VISION_KEY: 'synthetic', AZURE_VISION_ENDPOINT: 'https://azure.test'
    });
    await seedReadCount(environment.DB, DAILY_LIMIT + 1);

    assert.equal((await postOcr(environment)).status, 200);
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).hostname, 'azure.test');
});

test('the office PC is asked first; Google is used only when it cannot answer', async (context) => {
    const calls = mockProviders(context);
    context.mock.method(console, 'log', () => {});
    const answers = [{ status: 'ok', lines: [['YEREL', 0, 0, 50, 10]] }, { status: 'offline' }];
    const environment = await createEnvironment({ OFFICE_OCR_READ: 'first', OFFICE_OCR: { read: async () => answers.shift() } });

    const local = await (await postOcr(environment)).json();
    assert.equal(local.responses[0].textAnnotations[0].description, 'YEREL');
    assert.equal(calls.length, 0);
    assert.deepEqual((await (await postOcr(environment)).json()).responses, OCR_RESULT.responses);
    assert.equal(calls.length, 1);
});

test('office-only mode never calls Google, and an unset mode never calls the office PC', async (context) => {
    const calls = mockProviders(context);
    context.mock.method(console, 'log', () => {});
    let officeReads = 0;
    const OFFICE_OCR = { read: async () => { officeReads += 1; return { status: 'offline' }; } };
    const blocked = await postOcr(await createEnvironment({ OFFICE_OCR_READ: 'only', OFFICE_OCR }));
    assert.equal(blocked.status, 503);
    assert.equal(calls.length, 0);
    assert.equal(officeReads, 1);
    assert.equal((await postOcr(await createEnvironment({ OFFICE_OCR }))).status, 200);
    assert.equal(officeReads, 1);
});
