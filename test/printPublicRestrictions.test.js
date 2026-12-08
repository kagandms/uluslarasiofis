import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import {
    PUBLIC_PRINT_MAX_PAGE_COPIES, PUBLIC_PRINT_MAX_PENDING_JOBS, isPublicPrintScheduleOpen, isWithinPublicPrintHours,
    PUBLIC_PRINT_UPLOADS_PER_FIVE_MINUTES as BURST, PUBLIC_PRINT_UPLOADS_PER_HOUR,
    readPrintLimits, readPublicPrintLimits
} from '../src/server/domain/printPolicy.js';
import { createPrintRepository } from '../src/server/repositories/d1/printRepository.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

// Europe/Istanbul is UTC+03:00 year-round, so explicit offsets pin the wall-clock time.
// 2026-12-01 is a Tuesday, which makes 2026-11-30 a Monday and 2026-12-05 a Saturday.
const MONDAY_10 = '2026-11-30T10:00:00+03:00';
const SATURDAY_12 = '2026-12-05T12:00:00+03:00';
const PRINTER_SECRET = 'A'.repeat(48);
const STAFF_TOKEN = 's'.repeat(43);
const STAFF_USERNAME = 'admin@test';
const PUBLIC_IP = '198.51.100.30';
const PDF = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);

async function createEnvironment(settings = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const objects = new Map();
    const bucket = {
        async put(key, body, options) {
            if (objects.has(key) && options?.onlyIf?.etagDoesNotMatch === '*') return null;
            const chunks = [];
            const reader = body.getReader();
            while (true) {
                const result = await reader.read();
                if (result.done) break;
                chunks.push(result.value);
            }
            const stored = new Blob(chunks, { type: options?.httpMetadata?.contentType });
            const object = { size: stored.size, type: stored.type, etag: `etag-${key}`, get body() { return stored.stream(); },
                async arrayBuffer() { return stored.arrayBuffer(); } };
            objects.set(key, object);
            return object;
        },
        async head(key) {
            const object = objects.get(key);
            return object ? { key, size: object.size, etag: object.etag, httpMetadata: { contentType: object.type } } : null;
        },
        async get(key) { return objects.get(key) || null; },
        async delete(key) { objects.delete(key); }
    };
    database.prepare(`INSERT INTO staff_users (id,username,normalized_username,password_hash,display_name,role,is_active)
        VALUES(?,?,?,?,?,?,?)`).bind('staff-admin', STAFF_USERNAME, STAFF_USERNAME, 'test-hash', 'admin', 'admin', 1).run();
    const tokenHash = await hashSessionToken(STAFF_TOKEN);
    database.prepare(`INSERT INTO staff_sessions(id,staff_user_id,token_hash,expires_at,last_seen_at)
        VALUES(?,?,?,?,?)`).bind('session-admin', 'staff-admin', tokenHash,
        new Date(Date.now() + 60 * 60 * 1000).toISOString(), new Date().toISOString()).run();
    const environment = {
        DB: database, PRINT_FILES: bucket, PRINT_BUCKET_NAME: 'test-print', R2_ACCOUNT_ID: 'account',
        PRINT_R2_ACCESS_KEY_ID: 'access', PRINT_R2_SECRET_ACCESS_KEY: 'secret', PRINT_ENABLED: 'true',
        STAFF_SHARED_USERNAME: STAFF_USERNAME, PRINTER_SECRET, APP_ENV: 'test', ...settings
    };
    return { database, objects, environment, cookie: `staff_session=${STAFF_TOKEN}` };
}

/** Deterministic, valid 64-digit hex tokens: distinct per index, never reused across jobs in one test. */
function tokens(index) {
    const digits = (offset) => String(index * 3 + offset).padStart(64, '0');
    return { idempotency_key: digits(1), tracking_token: digits(2), upload_token: digits(3) };
}

function intentBody(index, overrides = {}) {
    return { byte_size: PDF.length, copies: 1, media_type: 'application/pdf', paper_size: 'A4',
        color_mode: 'monochrome', duplex: 'simplex', orientation: 'portrait', ...tokens(index), ...overrides };
}

function request(path, { method = 'GET', body, cookie, headers = {} } = {}) {
    const requestHeaders = new Headers({ Origin: 'https://portal.test', 'CF-Connecting-IP': PUBLIC_IP, ...headers });
    if (cookie) requestHeaders.set('Cookie', cookie);
    if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');
    return new Request(`https://portal.test${path}`, { method, headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body) });
}

function uploadRequest(path, uploadToken, { cookie } = {}) {
    const headers = new Headers({ Origin: 'https://portal.test', 'CF-Connecting-IP': PUBLIC_IP,
        'Content-Type': 'application/pdf', 'X-Print-Upload-Token': uploadToken, 'Content-Length': String(PDF.length) });
    if (cookie) headers.set('Cookie', cookie);
    return new Request(`https://portal.test${path}`, { method: 'PUT', headers, body: PDF });
}

function createPublicIntent(environment, index, overrides = {}, ip = PUBLIC_IP) {
    return worker.fetch(request('/api/public/print/upload-intents', { method: 'POST', body: intentBody(index, overrides),
        headers: { 'CF-Connecting-IP': ip } }), environment);
}

/** One address per four jobs, so the queue cap is reached without hitting the per-address budget. */
const otherIp = (index) => `203.0.113.${Math.ceil(index / 4)}`;

function createStaffIntent(fixture, index, overrides = {}) {
    return worker.fetch(request('/api/staff/print/upload-intents', { method: 'POST', cookie: fixture.cookie,
        body: intentBody(index, overrides) }), fixture.environment);
}

async function readyPrinter(database, settingsProtocol = 3) {
    await createPrintRepository(database).heartbeat({ printerId: 'office-printer', runnerId: 'runner-1', health: 'ready',
        printerName: 'Office Printer', settingsProtocol, now: new Date().toISOString() });
}

function countJobs(database) {
    return database.prepare('SELECT count(*) AS count FROM print_jobs').first().count;
}

function seedPdf(objects, key) {
    const blob = new Blob([PDF], { type: 'application/pdf' });
    objects.set(key, { size: blob.size, type: blob.type, etag: `etag-${key}`, body: blob.stream(),
        arrayBuffer: () => blob.arrayBuffer() });
}

function storageKeyOf(database, jobId) {
    return database.prepare('SELECT storage_key FROM print_jobs WHERE id=?').bind(jobId).first().storage_key;
}

test('public hours open Monday through Friday from 09:00 and close at 18:00 Istanbul time', () => {
    const at = (iso) => isWithinPublicPrintHours(new Date(iso));

    assert.equal(at('2026-11-30T08:59:00+03:00'), false); // Mon 08:59
    assert.equal(at('2026-11-30T09:00:00+03:00'), true); // Mon 09:00
    assert.equal(at('2026-12-04T17:59:00+03:00'), true); // Fri 17:59
    assert.equal(at('2026-12-04T18:00:00+03:00'), false); // Fri 18:00
    assert.equal(at('2026-12-05T12:00:00+03:00'), false); // Sat 12:00
    assert.equal(at('2026-12-06T12:00:00+03:00'), false); // Sun 12:00
    // The same instants in UTC must resolve to Istanbul wall-clock time, not the server's zone.
    assert.equal(at('2026-11-30T05:59:59Z'), false); // 08:59:59 Istanbul
    assert.equal(at('2026-11-30T06:00:00Z'), true); // 09:00 Istanbul
    assert.equal(at('2026-12-04T15:00:00Z'), false); // 18:00 Istanbul
    assert.equal(at('not a date'), false);
});

test('public hours are enforced only in production or when explicitly requested', () => {
    const saturday = new Date(SATURDAY_12);

    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'test' }, saturday), true);
    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'local' }, saturday), true);
    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'production' }, saturday), false);
    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'test', PRINT_HOURS_ENFORCED: 'true' }, saturday), false);
    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'production', PRINT_NOW_ISO: MONDAY_10 }, saturday), true);
    assert.equal(isPublicPrintScheduleOpen({ APP_ENV: 'production', PRINT_NOW_ISO: 'not-a-date' }, saturday), false);
});

test('public limits cap the staff configuration to three copies and twenty page-copies without raising it', () => {
    assert.deepEqual({ ...readPublicPrintLimits({}) }, { maxCopies: 3, maxPageCopies: 20, isValid: true });
    assert.deepEqual({ ...readPublicPrintLimits({ PRINT_MAX_COPIES_PER_JOB: '2', PRINT_MAX_PAGE_COPIES: '10' }) },
        { maxCopies: 2, maxPageCopies: 10, isValid: true });
    assert.equal(readPublicPrintLimits({ PRINT_MAX_COPIES_PER_JOB: '50', PRINT_MAX_PAGE_COPIES: '200' }).maxPageCopies,
        PUBLIC_PRINT_MAX_PAGE_COPIES);
    assert.equal(readPrintLimits({ PRINT_MAX_COPIES_PER_JOB: '50' }).maxCopies, 50, 'staff limits are untouched');
});

test('public status reports the closed schedule with public caps outside Istanbul hours in production', async () => {
    const { environment, database } = await createEnvironment({ APP_ENV: 'production', PRINT_NOW_ISO: SATURDAY_12 });
    await readyPrinter(database);

    const response = await worker.fetch(request('/api/public/print/status'), environment);

    assert.equal(response.status, 200);
    const status = await response.json();
    assert.equal(status.available, false);
    assert.equal(status.outside_hours, true);
    assert.deepEqual(status.limits, { max_copies: 3, max_page_copies: 20 });
    assert.deepEqual(status.options.limits, { max_copies: 3, max_page_copies: 20 });
});

test('public status and intents are open during Istanbul business hours in production', async () => {
    const { environment, database } = await createEnvironment({ APP_ENV: 'production', PRINT_NOW_ISO: MONDAY_10 });
    await readyPrinter(database);

    const status = await (await worker.fetch(request('/api/public/print/status'), environment)).json();
    assert.equal(status.available, true);
    assert.equal(status.outside_hours, undefined);

    const intent = await createPublicIntent(environment, 1, { copies: 3 });
    assert.equal(intent.status, 200);
});

test('public upload intents are refused outside hours while staff intents still accept more than three copies', async () => {
    const fixture = await createEnvironment({ APP_ENV: 'production', PRINT_NOW_ISO: SATURDAY_12 });
    await readyPrinter(fixture.database);

    const publicResponse = await createPublicIntent(fixture.environment, 1);
    assert.equal(publicResponse.status, 503);
    assert.equal((await publicResponse.json()).error.code, 'PRINT_OUTSIDE_HOURS');
    assert.equal(countJobs(fixture.database), 0);

    const staffResponse = await createStaffIntent(fixture, 2, { copies: 20 });
    assert.equal(staffResponse.status, 200);
    assert.equal((await staffResponse.json()).status, 'uploading');
    assert.deepEqual({ ...fixture.database.prepare('SELECT source,copies FROM print_jobs').first() },
        { source: 'staff', copies: 20 });
});

test('public print accepts three copies and rejects four', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);

    assert.equal((await createPublicIntent(fixture.environment, 1, { copies: 4 })).status, 400);
    assert.equal(countJobs(fixture.database), 0);
    assert.equal((await createPublicIntent(fixture.environment, 2, { copies: 3 })).status, 200);
    assert.equal(countJobs(fixture.database), 1);
});

test('public queue closes after thirty pending student jobs while staff submissions remain open', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    for (let index = 1; index <= PUBLIC_PRINT_MAX_PENDING_JOBS; index += 1) {
        assert.equal((await createPublicIntent(fixture.environment, index, {}, otherIp(index))).status, 200);
    }

    const rejected = await createPublicIntent(fixture.environment, PUBLIC_PRINT_MAX_PENDING_JOBS + 1);
    assert.equal(rejected.status, 503);
    assert.equal((await rejected.json()).error.code, 'PRINT_UNAVAILABLE');
    const status = await (await worker.fetch(request('/api/public/print/status'), fixture.environment)).json();
    assert.equal(status.available, false);
    assert.equal(status.queue_full, true);

    const staffResponse = await createStaffIntent(fixture, PUBLIC_PRINT_MAX_PENDING_JOBS + 2);
    assert.equal(staffResponse.status, 200);
    assert.equal(countJobs(fixture.database), PUBLIC_PRINT_MAX_PENDING_JOBS + 1);
});

test('repository readiness applies the public cap only when requested, so receipts ignore it', async () => {
    const { database } = await createEnvironment();
    await readyPrinter(database);
    const repository = createPrintRepository(database);
    const limits = readPrintLimits({});
    const intent = (index, source) => ({ id: crypto.randomUUID(), idempotencyHash: `idem-${source}-${index}`,
        uploadTokenHash: `upload-${source}-${index}`, trackingTokenHash: `track-${source}-${index}`,
        storageKey: `print/${source}-${index}`, mediaType: 'application/pdf', byteSize: PDF.length, copies: 1,
        paperSize: 'A4', colorMode: 'monochrome', duplex: 'simplex', orientation: 'portrait', source,
        now: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString(),
        purgeAfter: new Date(Date.now() + 86_400_000).toISOString(),
        heartbeatCutoff: new Date(Date.now() - 60_000).toISOString(), requiredProtocol: 0, uatExpiresAt: null });

    for (let index = 1; index <= PUBLIC_PRINT_MAX_PENDING_JOBS; index += 1) {
        assert.ok(await repository.createUploadIntent(intent(index, 'student')));
    }
    assert.equal(await repository.createUploadIntent(intent(PUBLIC_PRINT_MAX_PENDING_JOBS + 1, 'student')), null);
    assert.equal((await repository.readPublicStatus(new Date().toISOString(), limits)).available, false);
    assert.equal((await repository.readPublicStatus(new Date().toISOString(), limits, null, { publicCap: false })).available,
        true);
    assert.ok(await repository.createUploadIntent(intent(PUBLIC_PRINT_MAX_PENDING_JOBS + 2, 'staff')), 'staff jobs are not counted against the public cap');
});

test('public uploads allow ten bodies per five minutes per IP', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    const intents = [];
    for (let index = 1; index <= BURST + 1; index += 1) {
        // The last intent comes from elsewhere so this test still reaches the body budget itself.
        const response = await createPublicIntent(fixture.environment, index, {}, index > BURST ? '203.0.113.9' : PUBLIC_IP);
        assert.equal(response.status, 200);
        intents.push({ index, body: await response.json() });
    }

    for (const { index, body } of intents.slice(0, BURST)) {
        const response = await worker.fetch(uploadRequest(body.upload.url, tokens(index).upload_token), fixture.environment);
        assert.equal(response.status, 200);
    }
    const limited = intents[BURST];
    const response = await worker.fetch(uploadRequest(limited.body.upload.url, tokens(limited.index).upload_token),
        fixture.environment);
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, 'RATE_LIMITED');
});

test('public uploads are also capped at thirty bodies per hour per IP', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    const first = await (await createPublicIntent(fixture.environment, 1)).json();
    assert.equal((await worker.fetch(uploadRequest(first.upload.url, tokens(1).upload_token), fixture.environment)).status, 200);

    // Simulate thirty earlier bodies inside the same hour without spending the five-minute budget.
    fixture.database.prepare(`UPDATE public_rate_limits SET request_count=${PUBLIC_PRINT_UPLOADS_PER_HOUR} WHERE endpoint='print-upload-hourly'`).run();
    const second = await (await createPublicIntent(fixture.environment, 2)).json();
    const response = await worker.fetch(uploadRequest(second.upload.url, tokens(2).upload_token), fixture.environment);
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, 'RATE_LIMITED');
});

test('spending the public upload budget does not block staff uploads from the same IP', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    for (let index = 1; index <= 4; index += 1) {
        const intent = await (await createPublicIntent(fixture.environment, index)).json();
        assert.equal((await worker.fetch(uploadRequest(intent.upload.url, tokens(index).upload_token), fixture.environment))
            .status, 200);
    }

    for (let index = 5; index <= 9; index += 1) {
        const intent = await (await createStaffIntent(fixture, index)).json();
        const response = await worker.fetch(uploadRequest(intent.upload.url, tokens(index).upload_token,
            { cookie: fixture.cookie }), fixture.environment);
        assert.equal(response.status, 200);
    }
});

test('public page-copies are capped at twenty while staff jobs keep the configured budget', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    const publicOver = await (await createPublicIntent(fixture.environment, 1, { copies: 3 })).json();
    const publicWithin = await (await createPublicIntent(fixture.environment, 2, { copies: 3 })).json();
    const staffLarge = await (await createStaffIntent(fixture, 3, { copies: 10 })).json();
    const pageCountByJob = new Map([[publicOver.job_id, { pages: 7, ready: false }],
        [publicWithin.job_id, { pages: 6, ready: true }], [staffLarge.job_id, { pages: 7, ready: true }]]);
    const uploads = [
        { jobId: publicOver.job_id, index: 1, staff: false },
        { jobId: publicWithin.job_id, index: 2, staff: false },
        { jobId: staffLarge.job_id, index: 3, staff: true }
    ];

    for (const { jobId, index, staff } of uploads) {
        seedPdf(fixture.objects, storageKeyOf(fixture.database, jobId));
        const path = staff ? `/api/staff/print/jobs/${jobId}/finalize` : `/api/public/print/jobs/${jobId}/finalize`;
        const response = await worker.fetch(request(path, { method: 'POST', cookie: staff ? fixture.cookie : undefined,
            headers: { 'X-Print-Upload-Token': tokens(index).upload_token } }), fixture.environment);
        assert.equal(response.status, 200);
    }

    for (let claimNumber = 0; claimNumber < 3; claimNumber += 1) {
        const claimResponse = await worker.fetch(request('/api/printer/claim', { method: 'POST',
            body: { runner_id: 'runner-1' }, headers: { Authorization: `Bearer ${PRINTER_SECRET}` } }), fixture.environment);
        const claimed = (await claimResponse.json()).job;
        const expected = pageCountByJob.get(claimed.id);
        const result = await (await worker.fetch(request(`/api/printer/jobs/${claimed.id}/validation-result`, {
            method: 'POST', body: { status: 'ready', page_count: expected.pages },
            headers: { Authorization: `Bearer ${PRINTER_SECRET}`, 'X-Print-Lease': claimed.lease_token } }),
        fixture.environment)).json();
        assert.equal(result.ready, expected.ready, `page_count ${expected.pages} x copies ${claimed.copies}`);
        if (!expected.ready) assert.equal(result.result_code, 'page_copy_budget_exceeded');
    }
});

test('one connection cannot lock the public queue by opening more uploads than it may send', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);

    const statuses = [];
    for (let index = 1; index <= BURST * 2; index += 1) {
        statuses.push((await createPublicIntent(fixture.environment, index)).status);
    }

    assert.deepEqual(statuses.slice(0, BURST), Array(BURST).fill(200));
    assert.ok(statuses.slice(BURST).every((status) => status === 429), `unexpected: ${statuses}`);
    assert.equal(countJobs(fixture.database), BURST);
    assert.ok(PUBLIC_PRINT_MAX_PENDING_JOBS > BURST * 2, 'one address must not be able to fill the public queue');
    assert.equal((await createPublicIntent(fixture.environment, 99, {}, '203.0.113.50')).status, 200);
});

test('abandoned uploads stop holding a queue slot as soon as they expire, before the cleanup run', async () => {
    const fixture = await createEnvironment();
    await readyPrinter(fixture.database);
    for (let index = 1; index <= PUBLIC_PRINT_MAX_PENDING_JOBS; index += 1) {
        assert.equal((await createPublicIntent(fixture.environment, index, {}, otherIp(index))).status, 200);
    }

    fixture.database.prepare("UPDATE print_jobs SET expires_at='2026-01-01T00:00:00.000Z'").run();
    const status = await (await worker.fetch(request('/api/public/print/status'), fixture.environment)).json();

    assert.equal(status.available, true);
    assert.equal(status.queue_full, false);
    assert.equal((await createPublicIntent(fixture.environment, 100, {}, '203.0.113.60')).status, 200);
});
