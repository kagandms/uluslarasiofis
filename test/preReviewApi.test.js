import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateApplicationReference } from '../src/server/auth/applicationAccessCode.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { createD1Repositories } from '../src/server/repositories/d1/index.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { withTestApplicationPrivacyNotice, withTestApplicationPrivacyNoticeVersion } from './helpers/application-privacy-notice.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const STAFF_TOKEN = 'reviewer-session-token-000000000000000000';
const OWNER_TOKEN = 'owner-session-token-000000000000000000000';

function createEnvironment() {
    const database = new TestD1Database();
    applyAllMigrations(database);
    return {
        database,
        environment: {
            DB: database,
            APP_ENV: 'test',
            STAFF_SHARED_USERNAME: 'reviewer-1'
        }
    };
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

async function seedStaff(environment, database, { id = 'reviewer-1', token = STAFF_TOKEN, role = 'reviewer' } = {}) {
    environment.STAFF_SHARED_USERNAME = id;
    await database.prepare(`
        INSERT OR IGNORE INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES (?, ?, ?, 'test-hash', 'Görevli Kullanıcı', ?)
    `).bind(id, id, id.toLowerCase(), role).run();
    await database.prepare(`
        INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, last_seen_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', ?)
    `).bind(crypto.randomUUID(), id, await hashSessionToken(token), new Date().toISOString()).run();
    return `staff_session=${token}`;
}

async function seedOwnerSession(database, applicationId, token = OWNER_TOKEN) {
    await database.prepare(`
        INSERT INTO application_sessions (id, application_id, token_hash, expires_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')
    `).bind(crypto.randomUUID(), applicationId, await hashSessionToken(token)).run();
    return `application_session=${token}`;
}

async function seedOnlineApplication(database, {
    id,
    status = 'under_review',
    referenceNumber = null
}) {
    const studentNumber = `PRE-${id}`;
    await database.prepare(`
        INSERT INTO students (id, student_number, normalized_student_number)
        VALUES (?, ?, ?)
    `).bind(`student-${id}`, studentNumber, studentNumber.toUpperCase()).run();
    await database.prepare(`
        INSERT INTO applications (
            id, student_id, application_type, status, is_under_18,
            address_evidence_type, document_policy_version, reference_number, first_name, last_name
        ) VALUES (?, ?, 'initial', ?, 0, 'rental_contract', 1, ?, 'Sentetik', 'Öğrenci')
    `).bind(id, `student-${id}`, status, referenceNumber).run();
    return id;
}

function preReviewPath(applicationId) {
    return `/api/staff/applications/${applicationId}/pre-review`;
}

const VALID_SUMMARY = Object.freeze({
    overall_level: 'warning',
    by_code: {
        passport: {
            level: 'warning',
            flags: [{ code: 'passport_validity', level: 'warning', message: 'Pasaport geçerlilik süresi 60 günden az kaldı.' }]
        },
        residence_application_form: { level: 'clean', flags: [] }
    },
    ocr_pages_used: 2
});

test('migration 0050 adds nullable pre-review columns, a level CHECK, and a level index', async () => {
    const { database } = createEnvironment();
    const columns = database.prepare('PRAGMA table_info(applications)').all().results;
    for (const name of ['pre_review_level', 'pre_review_summary_json', 'pre_review_updated_at']) {
        const column = columns.find((entry) => entry.name === name);
        assert.ok(column, `${name} column exists`);
        assert.equal(column.notnull, 0, `${name} is nullable`);
        assert.equal(column.dflt_value, null, `${name} has no default`);
    }
    const indexes = database.prepare('PRAGMA index_list(applications)').all().results.map((entry) => entry.name);
    assert.ok(indexes.includes('idx_applications_pre_review_level'));

    const applicationId = await seedOnlineApplication(database, { id: 'pr-schema-1' });
    assert.throws(() => database.prepare(
        'UPDATE applications SET pre_review_level = ? WHERE id = ?'
    ).bind('critical', applicationId).run(), /CHECK constraint/);
});

test('POST pre-review requires a staff session, same origin, and a strictly valid body', async () => {
    const { environment, database } = createEnvironment();
    const applicationId = await seedOnlineApplication(database, { id: 'pr-auth-1' });
    const studentCookie = await seedOwnerSession(database, applicationId);
    const cookie = await seedStaff(environment, database);

    const unauthenticated = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', body: VALID_SUMMARY
    }), environment);
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error.code, 'UNAUTHORIZED');

    const studentSession = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie: studentCookie, body: VALID_SUMMARY
    }), environment);
    assert.equal(studentSession.status, 401);

    const crossOrigin = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie, origin: 'https://attacker.test', body: VALID_SUMMARY
    }), environment);
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error.code, 'CROSS_ORIGIN_REQUEST');

    const invalidBodies = [
        { ...VALID_SUMMARY, overall_level: 'critical' },
        { ...VALID_SUMMARY, overall_level: undefined },
        { overall_level: 'clean' },
        { ...VALID_SUMMARY, student_name: 'Sentetik Öğrenci' },
        { ...VALID_SUMMARY, by_code: [] },
        { ...VALID_SUMMARY, by_code: null },
        { ...VALID_SUMMARY, ocr_pages_used: 21 },
        { ...VALID_SUMMARY, ocr_pages_used: -1 },
        { ...VALID_SUMMARY, ocr_pages_used: 1.5 },
        { ...VALID_SUMMARY, ocr_pages_used: '2' },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'loud', flags: [] } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: 'none' } } },
        { ...VALID_SUMMARY, by_code: { 'bad code!': { level: 'clean', flags: [] } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: [], passport_number: 'X1234567' } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: [{ code: 'x', level: 'warning', message: '' }] } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: [{ code: 'x', level: 'warning', message: 'a'.repeat(501) }] } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: [{ code: 'x', level: 'warning' }] } } },
        { ...VALID_SUMMARY, by_code: { passport: { level: 'clean', flags: [{ code: 'x', level: 'warning', message: 'm', name: 'Ad' }] } } }
    ];
    for (const body of invalidBodies) {
        const response = await worker.fetch(createRequest(preReviewPath(applicationId), {
            method: 'POST', cookie, body
        }), environment);
        assert.equal(response.status, 400, JSON.stringify(body));
        assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }

    const malformedJson = new Request(`https://portal.test${preReviewPath(applicationId)}`, {
        method: 'POST',
        headers: new Headers({ Origin: 'https://portal.test', Cookie: cookie, 'Content-Type': 'application/json' }),
        body: '{not json'
    });
    assert.equal((await worker.fetch(malformedJson, environment)).status, 400);

    const unknownApplication = await worker.fetch(createRequest(preReviewPath('missing-application'), {
        method: 'POST', cookie, body: VALID_SUMMARY
    }), environment);
    assert.equal(unknownApplication.status, 404);
    assert.equal((await unknownApplication.json()).error.code, 'APPLICATION_NOT_FOUND');

    const row = database.prepare('SELECT pre_review_level, pre_review_summary_json FROM applications WHERE id = ?')
        .bind(applicationId).first();
    assert.equal(row.pre_review_level, null);
    assert.equal(row.pre_review_summary_json, null);
});

test('a summary above the 32 KB cap is rejected with 413 and nothing is stored', async () => {
    const { environment, database } = createEnvironment();
    const applicationId = await seedOnlineApplication(database, { id: 'pr-size-1' });
    const cookie = await seedStaff(environment, database);
    const longFlags = Array.from({ length: 50 }, (_, index) => ({
        code: `flag_${index}`, level: 'warning', message: 'a'.repeat(500)
    }));
    const oversized = {
        overall_level: 'warning',
        by_code: {
            passport: { level: 'warning', flags: longFlags },
            residence_application_form: { level: 'warning', flags: longFlags.slice(0, 50) }
        }
    };
    const serializedLength = new TextEncoder().encode(JSON.stringify(oversized)).length;
    assert.ok(serializedLength > 32 * 1024 && serializedLength < 64 * 1024, `payload is ${serializedLength} bytes`);

    const response = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie, body: oversized
    }), environment);
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, 'REQUEST_TOO_LARGE');
    assert.equal(database.prepare('SELECT pre_review_level FROM applications WHERE id = ?').bind(applicationId).first().pre_review_level, null);
});

test('a valid POST stores the level and summary, and the staff detail returns them', async () => {
    const { environment, database } = createEnvironment();
    const applicationId = await seedOnlineApplication(database, { id: 'pr-save-1' });
    const cookie = await seedStaff(environment, database);

    const before = await worker.fetch(createRequest(`/api/staff/applications/${applicationId}`, { cookie }), environment);
    assert.equal(before.status, 200);
    const beforeBody = await before.json();
    assert.equal(beforeBody.application.pre_review_level, null);
    assert.equal(beforeBody.application.pre_review_summary, null);
    assert.equal(beforeBody.application.pre_review_updated_at, null);

    const saved = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie, body: VALID_SUMMARY
    }), environment);
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.ok, true);
    assert.equal(savedBody.pre_review_level, 'warning');
    assert.deepEqual(savedBody.pre_review_summary, VALID_SUMMARY);
    assert.match(savedBody.pre_review_updated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);

    const row = database.prepare(`
        SELECT pre_review_level, pre_review_summary_json, pre_review_updated_at FROM applications WHERE id = ?
    `).bind(applicationId).first();
    assert.equal(row.pre_review_level, 'warning');
    assert.deepEqual(JSON.parse(row.pre_review_summary_json), VALID_SUMMARY);
    assert.equal(row.pre_review_updated_at, savedBody.pre_review_updated_at);

    const detail = await worker.fetch(createRequest(`/api/staff/applications/${applicationId}`, { cookie }), environment);
    assert.equal(detail.status, 200);
    const detailBody = await detail.json();
    assert.equal(detailBody.application.pre_review_level, 'warning');
    assert.deepEqual(detailBody.application.pre_review_summary, VALID_SUMMARY);
    assert.equal(detailBody.application.pre_review_updated_at, savedBody.pre_review_updated_at);

    const replacement = { overall_level: 'clean', by_code: {}, ocr_pages_used: null };
    const replaced = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie, body: replacement
    }), environment);
    assert.equal(replaced.status, 200);
    const replacedRow = database.prepare('SELECT pre_review_level FROM applications WHERE id = ?').bind(applicationId).first();
    assert.equal(replacedRow.pre_review_level, 'clean');
});

test('saving a pre-review does not change status, updated_at, or lock_version', async () => {
    const { environment, database } = createEnvironment();
    const applicationId = await seedOnlineApplication(database, { id: 'pr-lock-1' });
    const cookie = await seedStaff(environment, database);
    const before = database.prepare('SELECT status, updated_at, lock_version FROM applications WHERE id = ?')
        .bind(applicationId).first();

    const response = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST', cookie, body: VALID_SUMMARY
    }), environment);
    assert.equal(response.status, 200);
    const after = database.prepare('SELECT status, updated_at, lock_version FROM applications WHERE id = ?')
        .bind(applicationId).first();
    assert.deepEqual(after, before);
});

test('staff queue filters by pre_review level and returns the summary on each item', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    const levels = { 'queue-clean': 'clean', 'queue-warning': 'warning', 'queue-high': 'high_risk', 'queue-none': null };
    for (const [id, level] of Object.entries(levels)) {
        await seedOnlineApplication(database, { id });
        if (level) {
            await worker.fetch(createRequest(preReviewPath(id), {
                method: 'POST', cookie, body: { overall_level: level, by_code: {}, ocr_pages_used: null }
            }), environment);
        }
    }
    const allIds = Object.keys(levels).sort();

    const queueFor = async (body) => {
        const response = await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie, body
        }), environment);
        assert.equal(response.status, 200);
        return response.json();
    };
    const idsOf = (queue) => queue.items.map((item) => item.id).sort();

    assert.deepEqual(idsOf(await queueFor({ pre_review: 'clean' })), ['queue-clean']);
    assert.deepEqual(idsOf(await queueFor({ pre_review: 'warning' })), ['queue-warning']);
    assert.deepEqual(idsOf(await queueFor({ pre_review: 'high_risk' })), ['queue-high']);
    const allQueue = await queueFor({ pre_review: 'all' });
    assert.deepEqual(idsOf(allQueue), allIds);
    assert.equal(allQueue.pagination.total_items, 4);
    assert.deepEqual(idsOf(await queueFor({})), allIds);
    assert.deepEqual(idsOf(await queueFor({ pre_review: null })), allIds);

    const highRiskQueue = await queueFor({ pre_review: 'high_risk' });
    assert.equal(highRiskQueue.pagination.total_items, 1);
    const highRiskItem = highRiskQueue.items[0];
    assert.equal(highRiskItem.pre_review_level, 'high_risk');
    assert.equal(highRiskItem.pre_review_summary.overall_level, 'high_risk');
    assert.match(highRiskItem.pre_review_updated_at, /^\d{4}-\d{2}-\d{2}T/);

    const unassessed = (await queueFor({})).items.find((item) => item.id === 'queue-none');
    assert.equal(unassessed.pre_review_level, null);
    assert.equal(unassessed.pre_review_summary, null);
    assert.equal(unassessed.pre_review_updated_at, null);
});

test('staff queue rejects unknown pre_review values with 400', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    await seedOnlineApplication(database, { id: 'queue-validation-1' });
    for (const value of ['bogus', 'Clean', 'warning ', 5, ['clean']]) {
        const response = await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie, body: { pre_review: value }
        }), environment);
        assert.equal(response.status, 400, JSON.stringify(value));
        assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }
});

test('staff queue pre_review unscanned returns only applications whose pre_review_level is null', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    for (const id of ['unscanned-a', 'unscanned-b', 'unscanned-reviewed']) {
        await seedOnlineApplication(database, { id });
    }
    const saveResponse = await worker.fetch(createRequest(preReviewPath('unscanned-reviewed'), {
        method: 'POST', cookie, body: { overall_level: 'clean', by_code: {}, ocr_pages_used: null }
    }), environment);
    assert.equal(saveResponse.status, 200);

    const response = await worker.fetch(createRequest('/api/staff/applications/query', {
        method: 'POST', cookie, body: { pre_review: 'unscanned', status: 'all', page: 1, page_size: 25 }
    }), environment);
    assert.equal(response.status, 200);
    const queue = await response.json();
    assert.deepEqual(queue.items.map((item) => item.id).sort(), ['unscanned-a', 'unscanned-b']);
    assert.ok(queue.items.every((item) => item.pre_review_level === null));
    assert.equal(queue.pagination.total_items, 2);
    // The global counter is unaffected by the filter: one of three applications is reviewed, and it was clean.
    assert.deepEqual(queue.pre_review_progress, { scanned: 1, total: 3, clean: 1, warning: 0, high_risk: 0 });
});

test('staff queue returns global pre_review_progress that tracks saved pre-reviews and ignores filters', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    for (const id of ['progress-a', 'progress-b', 'progress-c']) {
        await seedOnlineApplication(database, { id });
    }
    // A soft-deleted application is excluded from every number (scanned, total and the level counts), even when it still carries a stored pre-review.
    await seedOnlineApplication(database, { id: 'progress-deleted' });
    await database.prepare(`
        UPDATE applications SET pre_review_level = 'clean', pre_review_summary_json = '{}' WHERE id = ?
    `).bind('progress-deleted').run();
    await database.prepare(`
        INSERT INTO application_deletions (application_id, previous_status, state, deleted_by_staff_id, deleted_at)
        VALUES (?, 'under_review', 'soft_deleted', 'reviewer-1', '2026-11-10T08:00:00.000Z')
    `).bind('progress-deleted').run();
    // A draft is not in the staff queue, so it is excluded from every number even with a stored pre-review.
    await seedOnlineApplication(database, { id: 'progress-draft', status: 'draft' });
    await database.prepare(`
        UPDATE applications SET pre_review_level = 'clean', pre_review_summary_json = '{}' WHERE id = ?
    `).bind('progress-draft').run();

    const queryBody = async (body = {}) => {
        const response = await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie, body
        }), environment);
        assert.equal(response.status, 200);
        return response.json();
    };
    const saveReview = async (applicationId, level) => {
        const response = await worker.fetch(createRequest(preReviewPath(applicationId), {
            method: 'POST', cookie, body: { overall_level: level, by_code: {}, ocr_pages_used: null }
        }), environment);
        assert.equal(response.status, 200);
    };

    assert.deepEqual((await queryBody()).pre_review_progress, { scanned: 0, total: 3, clean: 0, warning: 0, high_risk: 0 });

    await saveReview('progress-a', 'clean');
    assert.deepEqual((await queryBody()).pre_review_progress, { scanned: 1, total: 3, clean: 1, warning: 0, high_risk: 0 });

    // Re-saving the same application replaces its review and must not count it twice: it moves from clean to warning.
    await saveReview('progress-a', 'warning');
    assert.deepEqual((await queryBody()).pre_review_progress, { scanned: 1, total: 3, clean: 0, warning: 1, high_risk: 0 });

    await saveReview('progress-b', 'high_risk');
    // Queue filters narrow the items but never the global progress numbers.
    const filtered = await queryBody({ pre_review: 'warning' });
    assert.deepEqual(filtered.items.map((item) => item.id), ['progress-a']);
    assert.deepEqual(filtered.pre_review_progress, { scanned: 2, total: 3, clean: 0, warning: 1, high_risk: 1 });
    assert.deepEqual((await queryBody({ pre_review: 'clean' })).pre_review_progress, { scanned: 2, total: 3, clean: 0, warning: 1, high_risk: 1 });
    assert.equal((await queryBody()).pagination.total_items, 3);
});

test('the repository rejects an unknown pre-review filter value before building SQL', async () => {
    const { database } = createEnvironment();
    const repositories = createD1Repositories(database);
    await assert.rejects(
        () => repositories.applications.queryStaffApplications({ pageSize: 25, offset: 0, preReview: 'bogus' }),
        TypeError
    );
});

test('public student endpoints never expose pre-review data', async () => {
    const { environment, database } = createEnvironment();
    const cookie = await seedStaff(environment, database);
    const reference = generateApplicationReference();
    const applicationId = await seedOnlineApplication(database, {
        id: 'pr-public-1', referenceNumber: reference, status: 'under_review'
    });
    const ownerCookie = await seedOwnerSession(database, applicationId);
    const leakMarker = 'PUBLIC-LEAK-MARKER-BELGE-KUTUSU';
    const saved = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST',
        cookie,
        body: {
            overall_level: 'high_risk',
            by_code: {
                passport: {
                    level: 'high_risk',
                    flags: [{ code: 'wrong_document_slot', level: 'high_risk', message: leakMarker }]
                }
            },
            ocr_pages_used: 1
        }
    }), environment);
    assert.equal(saved.status, 200);

    const publicResponses = [
        await worker.fetch(createRequest('/api/public/applications/tracking-lookup', {
            method: 'POST', body: { reference_number: reference }
        }), environment),
        await worker.fetch(createRequest('/api/public/applications/current/tracking', { cookie: ownerCookie }), environment),
        await worker.fetch(createRequest('/api/public/applications/current/status', { cookie: ownerCookie }), environment)
    ];
    // The reference lookup must actually find the record, otherwise the leak checks below prove nothing.
    assert.equal((await publicResponses[0].clone().json()).found, true);
    for (const response of publicResponses) {
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.doesNotMatch(text, /pre_review/);
        assert.doesNotMatch(text, /overall_level/);
        assert.doesNotMatch(text, new RegExp(leakMarker));
    }
});

class LocalR2Bucket {
    objects = new Map();

    async put(key, body, options = {}) {
        if (options.onlyIf?.etagDoesNotMatch === '*' && this.objects.has(key)) return null;
        const bytes = new Uint8Array(await new Response(body).arrayBuffer());
        const object = { key, size: bytes.byteLength, bytes, httpMetadata: options.httpMetadata };
        this.objects.set(key, object);
        return object;
    }

    async head(key) {
        const object = this.objects.get(key);
        return object ? { key, size: object.size, httpMetadata: object.httpMetadata } : null;
    }

    async delete(key) { this.objects.delete(key); }
}

test('finalizing a student document upload clears the stored pre-review result on that application', async () => {
    const DB = new TestD1Database();
    applyAllMigrations(DB);
    const environment = {
        DB,
        APP_ENV: 'local',
        LOCAL_DOCUMENT_UPLOADS: 'enabled',
        DOCUMENTS: new LocalR2Bucket(),
        R2_BUCKET_NAME: 'uluslarasiofis-documents-local',
        STAFF_SHARED_USERNAME: 'reviewer-1',
        ...withTestApplicationPrivacyNotice({})
    };
    const cookie = await seedStaff(environment, DB);

    const applicantResponse = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        body: withTestApplicationPrivacyNoticeVersion({
            student_number: 'PR-FINALIZE-CLEAR-1',
            application_type: 'initial',
            email: 'pr-finalize-clear-1@example.edu',
            phone: '+905551112233'
        })
    }), environment);
    assert.equal(applicantResponse.status, 201);
    const ownerCookie = applicantResponse.headers.get('Set-Cookie').split(';')[0];
    const applicationId = DB.prepare('SELECT id FROM applications ORDER BY created_at DESC LIMIT 1').first().id;

    const saved = await worker.fetch(createRequest(preReviewPath(applicationId), {
        method: 'POST',
        cookie,
        body: {
            overall_level: 'high_risk',
            by_code: {
                passport: {
                    level: 'high_risk',
                    flags: [{ code: 'wrong_document_slot', level: 'high_risk', message: 'Belge yanlış alana yüklenmiş.' }]
                }
            },
            ocr_pages_used: 1
        }
    }), environment);
    assert.equal(saved.status, 200);
    const selectPreReview = 'SELECT pre_review_level, pre_review_summary_json, pre_review_updated_at FROM applications WHERE id = ?';
    assert.equal(DB.prepare(selectPreReview).bind(applicationId).first().pre_review_level, 'high_risk');

    const intentResponse = await worker.fetch(createRequest('/api/public/applications/current/documents/upload-intent', {
        method: 'POST',
        cookie: ownerCookie,
        body: { code: 'passport', filename: 'PR-CLEAR-passport.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(intentResponse.status, 201, await intentResponse.clone().text());
    const intent = await intentResponse.json();
    assert.equal(DB.prepare(selectPreReview).bind(applicationId).first().pre_review_level, 'high_risk',
        'creating the upload intent alone does not clear the pre-review');

    const uploaded = await worker.fetch(new Request(`https://portal.test${new URL(intent.upload.url).pathname}`, {
        method: 'PUT',
        headers: new Headers({
            Origin: 'https://portal.test',
            Cookie: ownerCookie,
            'Content-Type': 'application/pdf',
            'Content-Length': '4',
            'If-None-Match': '*'
        }),
        body: new Uint8Array([37, 80, 68, 70])
    }), environment);
    assert.equal(uploaded.status, 204);

    const finalized = await worker.fetch(createRequest('/api/public/applications/current/documents/finalize', {
        method: 'POST',
        cookie: ownerCookie,
        body: { intent_id: intent.upload.intent_id }
    }), environment);
    assert.equal(finalized.status, 200, await finalized.clone().text());
    assert.equal((await finalized.json()).document.upload_status, 'finalized');

    // node:sqlite returns null-prototype rows; spread them so deepEqual compares against a plain object literal.
    assert.deepEqual({ ...DB.prepare(selectPreReview).bind(applicationId).first() }, {
        pre_review_level: null,
        pre_review_summary_json: null,
        pre_review_updated_at: null
    });
});
