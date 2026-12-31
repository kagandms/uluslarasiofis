import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    MANUAL_INQUIRY_FALLBACK_TEXTS,
    hasEmptyInquiryDraftBody
} from '../src/shared/inquiryManualFallback.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { createD1Repositories } from '../src/server/repositories/d1/index.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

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

async function seedStaff(environment, database, {
    id = 'reviewer-1',
    username = id,
    token = 'reviewer-session-token-000000000000000000',
    role = 'reviewer',
    displayName = 'Görevli Kullanıcı'
} = {}) {
    environment.STAFF_SHARED_USERNAME = username;
    await database.prepare(`
        INSERT OR IGNORE INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES (?, ?, ?, 'test-hash', ?, ?)
    `).bind(id, username, username.toLowerCase(), displayName, role).run();
    await database.prepare(`
        INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, last_seen_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', ?)
    `).bind(crypto.randomUUID(), id, await hashSessionToken(token), new Date().toISOString()).run();
    return `staff_session=${token}`;
}

async function seedStudentSession(database, token = 'student-session-token-0000000000000000000') {
    await database.prepare(`
        INSERT INTO students (id, student_number, normalized_student_number)
        VALUES ('stu-1', '20260001', '20260001')
    `).run();
    await database.prepare(`
        INSERT INTO applications (id, student_id, application_type, status)
        VALUES ('app-1', 'stu-1', 'initial', 'draft')
    `).run();
    await database.prepare(`
        INSERT INTO application_sessions (id, application_id, token_hash, expires_at)
        VALUES (?, 'app-1', ?, '2099-01-01T00:00:00.000Z')
    `).bind(crypto.randomUUID(), await hashSessionToken(token)).run();
    return `application_session=${token}`;
}

async function seedInquiry(database, {
    id = crypto.randomUUID(),
    firstName = 'Ali',
    lastName = 'Yılmaz',
    phone = '+905551112233',
    email = 'ali@example.edu',
    message = 'İkamet randevusu hakkında bilgi almak istiyorum.',
    language = 'tr',
    nowIso = '2026-11-19T10:00:00.000Z'
} = {}) {
    return createD1Repositories(database).officeInquiries.create({
        id,
        firstName,
        lastName,
        phone,
        email,
        message,
        language,
        nowIso
    });
}

test('staff inquiry endpoints require an authenticated reviewer or admin session', async () => {
    const { environment, database } = createEnvironment();
    await seedInquiry(database, { id: 'inq-auth-1' });
    const studentCookie = await seedStudentSession(database);

    for (const [path, method, body] of [
        ['/api/staff/inquiries', 'GET', undefined],
        ['/api/staff/inquiries/inq-auth-1', 'PATCH', { status: 'answered' }],
        ['/api/staff/inquiries/inq-auth-1/note', 'PUT', { note: 'Test not', expected_note_updated_at: null }],
        ['/api/staff/inquiries/inq-auth-1', 'DELETE', undefined]
    ]) {
        const anonymousResponse = await worker.fetch(createRequest(path, { method, body }), environment);
        assert.equal(anonymousResponse.status, 401);
        assert.equal((await anonymousResponse.json()).error.code, 'UNAUTHORIZED');

        const studentResponse = await worker.fetch(createRequest(path, { method, body, cookie: studentCookie }), environment);
        assert.equal(studentResponse.status, 401);
        assert.equal((await studentResponse.json()).error.code, 'UNAUTHORIZED');
    }

    const adminCookie = await seedStaff(environment, database, {
        id: 'admin-1',
        username: 'admin-1',
        token: 'admin-session-token-000000000000000000000',
        role: 'admin',
        displayName: 'Yönetici'
    });
    const adminList = await worker.fetch(createRequest('/api/staff/inquiries', { cookie: adminCookie }), environment);
    assert.equal(adminList.status, 200);
    assert.equal((await adminList.json()).items.length, 1);
});

test('GET /api/staff/inquiries lists inquiries with counts, filters by status, and enforces limit', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-1',
        username: 'reviewer-1',
        role: 'reviewer',
        displayName: 'Deniz Görevli'
    });

    await seedInquiry(database, { id: 'inq-1', nowIso: '2026-11-19T08:00:00.000Z', email: null });
    await seedInquiry(database, { id: 'inq-2', nowIso: '2026-11-19T09:00:00.000Z' });
    await seedInquiry(database, { id: 'inq-3', nowIso: '2026-11-19T10:00:00.000Z' });

    await worker.fetch(createRequest('/api/staff/inquiries/inq-2', {
        method: 'PATCH',
        cookie: reviewerCookie,
        body: { status: 'answered' }
    }), environment);

    const allResponse = await worker.fetch(createRequest('/api/staff/inquiries?status=all&limit=10', {
        cookie: reviewerCookie
    }), environment);
    assert.equal(allResponse.status, 200);
    const allPayload = await allResponse.json();
    assert.deepEqual(allPayload.counts, { new: 2, answered: 1 });
    assert.deepEqual(allPayload.items.map((item) => item.id), ['inq-3', 'inq-2', 'inq-1']);
    assert.deepEqual(Object.keys(allPayload.items[0]).sort(), [
        'created_at', 'email', 'first_name', 'handled_at', 'handled_by_name',
        'id', 'language', 'last_name', 'message', 'phone', 'reply_draft',
        'staff_note', 'staff_note_updated_at', 'staff_note_updated_by_name', 'status'
    ]);

    const newOnly = await worker.fetch(createRequest('/api/staff/inquiries?status=new&limit=1', {
        cookie: reviewerCookie
    }), environment);
    const newPayload = await newOnly.json();
    assert.equal(newOnly.status, 200);
    assert.deepEqual(newPayload.counts, { new: 2, answered: 1 });
    assert.deepEqual(newPayload.items.map((item) => item.id), ['inq-3']);

    const answeredOnly = await worker.fetch(createRequest('/api/staff/inquiries?status=answered', {
        cookie: reviewerCookie
    }), environment);
    const answeredPayload = await answeredOnly.json();
    assert.equal(answeredOnly.status, 200);
    assert.deepEqual(answeredPayload.items.map((item) => item.id), ['inq-2']);
    assert.equal(answeredPayload.items[0].handled_by_name, 'Deniz Görevli');
    assert.ok(answeredPayload.items[0].handled_at);

    for (const invalidPath of [
        '/api/staff/inquiries?status=bogus',
        '/api/staff/inquiries?limit=0',
        '/api/staff/inquiries?limit=101',
        '/api/staff/inquiries?limit=abc'
    ]) {
        const invalidResponse = await worker.fetch(createRequest(invalidPath, { cookie: reviewerCookie }), environment);
        assert.equal(invalidResponse.status, 400);
        assert.equal((await invalidResponse.json()).error.code, 'VALIDATION_ERROR');
    }
});

test('GET /api/staff/inquiries exposes reply_draft.application_id (null when no application matched)', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-app-id',
        username: 'reviewer-app-id',
        role: 'reviewer',
        displayName: 'Kimlik Görevli'
    });
    await seedInquiry(database, {
        id: 'inq-app-id',
        nowIso: '2026-11-19T08:00:00.000Z',
        message: 'Sonuçlar ne zaman çıkacak?'
    });

    const response = await worker.fetch(createRequest('/api/staff/inquiries?status=all', {
        cookie: reviewerCookie
    }), environment);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.ok(items[0].reply_draft, 'a draft is prepared for the new inquiry');
    assert.equal(Object.hasOwn(items[0].reply_draft, 'application_id'), true);
    assert.equal(items[0].reply_draft.application_id, null);
});

test('PATCH /api/staff/inquiries/:id updates status, validates inputs, enforces same-origin, and handles unknown ids', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-1',
        username: 'reviewer-1',
        displayName: 'Elif Görevli'
    });
    await seedInquiry(database, { id: 'inq-patch-1', message: 'GIZLI-MESAJ', phone: '+905550001122' });

    for (const origin of ['https://attacker.test', null]) {
        const crossOrigin = await worker.fetch(createRequest('/api/staff/inquiries/inq-patch-1', {
            method: 'PATCH',
            cookie: reviewerCookie,
            origin,
            body: { status: 'answered' }
        }), environment);
        assert.equal(crossOrigin.status, 403);
        assert.equal((await crossOrigin.json()).error.code, 'CROSS_ORIGIN_REQUEST');
    }

    for (const invalidBody of [
        { status: 'bogus' },
        { status: 'redirected' },
        { status: 'closed' },
        { status: 'answered', extra: true },
        {}
    ]) {
        const badStatus = await worker.fetch(createRequest('/api/staff/inquiries/inq-patch-1', {
            method: 'PATCH',
            cookie: reviewerCookie,
            body: invalidBody
        }), environment);
        assert.equal(badStatus.status, 400);
        assert.equal((await badStatus.json()).error.code, 'VALIDATION_ERROR');
    }

    const unknown = await worker.fetch(createRequest('/api/staff/inquiries/unknown-inquiry-id', {
        method: 'PATCH',
        cookie: reviewerCookie,
        body: { status: 'answered' }
    }), environment);
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error.code, 'INQUIRY_NOT_FOUND');

    const answered = await worker.fetch(createRequest('/api/staff/inquiries/inq-patch-1', {
        method: 'PATCH',
        cookie: reviewerCookie,
        body: { status: 'answered' }
    }), environment);
    assert.equal(answered.status, 200);
    const answeredPayload = await answered.json();
    assert.equal(answeredPayload.item.status, 'answered');
    assert.equal(answeredPayload.item.handled_by_name, 'Elif Görevli');
    assert.ok(answeredPayload.item.handled_at);

    const reopened = await worker.fetch(createRequest('/api/staff/inquiries/inq-patch-1', {
        method: 'PATCH',
        cookie: reviewerCookie,
        body: { status: 'new' }
    }), environment);
    assert.equal(reopened.status, 200);
    const reopenedPayload = await reopened.json();
    assert.equal(reopenedPayload.item.status, 'new');
    assert.equal(reopenedPayload.item.handled_by_name, null);
    assert.equal(reopenedPayload.item.handled_at, null);
});

test('DELETE /api/staff/inquiries/:id enforces same-origin, 404 for unknown, removes row, and writes safe audit row', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-1',
        username: 'reviewer-1',
        displayName: 'Can Görevli'
    });
    const sensitiveMessage = 'SILINECEK-OZEL-MESAJ';
    const sensitivePhone = '+905557778899';
    const sensitiveEmail = 'silinecek@example.edu';
    await seedInquiry(database, {
        id: 'inq-del-1',
        message: sensitiveMessage,
        phone: sensitivePhone,
        email: sensitiveEmail
    });

    for (const origin of ['https://attacker.test', null]) {
        const crossOrigin = await worker.fetch(createRequest('/api/staff/inquiries/inq-del-1', {
            method: 'DELETE',
            cookie: reviewerCookie,
            origin
        }), environment);
        assert.equal(crossOrigin.status, 403);
        assert.equal((await crossOrigin.json()).error.code, 'CROSS_ORIGIN_REQUEST');
    }

    const unknownDelete = await worker.fetch(createRequest('/api/staff/inquiries/nonexistent-id', {
        method: 'DELETE',
        cookie: reviewerCookie
    }), environment);
    assert.equal(unknownDelete.status, 404);
    assert.equal((await unknownDelete.json()).error.code, 'INQUIRY_NOT_FOUND');

    const deletedResponse = await worker.fetch(createRequest('/api/staff/inquiries/inq-del-1', {
        method: 'DELETE',
        cookie: reviewerCookie
    }), environment);
    assert.equal(deletedResponse.status, 200);
    assert.equal((await deletedResponse.json()).deleted, true);
    assert.equal(database.prepare('SELECT COUNT(*) AS count FROM office_inquiries').first().count, 0);

    const repeatDelete = await worker.fetch(createRequest('/api/staff/inquiries/inq-del-1', {
        method: 'DELETE',
        cookie: reviewerCookie
    }), environment);
    assert.equal(repeatDelete.status, 404);

    const audits = database.prepare(`
        SELECT event_type, actor_type, actor_staff_id, safe_metadata_json
        FROM audit_events
        WHERE event_type = 'staff.office_inquiry_deleted'
    `).all().results;
    assert.equal(audits.length, 1);
    assert.equal(audits[0].actor_type, 'staff');
    assert.equal(audits[0].actor_staff_id, 'reviewer-1');
    const meta = JSON.parse(audits[0].safe_metadata_json);
    assert.equal(Object.hasOwn(meta, 'message'), false);
    assert.equal(Object.hasOwn(meta, 'phone'), false);
    assert.equal(Object.hasOwn(meta, 'email'), false);
    assert.doesNotMatch(audits[0].safe_metadata_json, /SILINECEK-OZEL-MESAJ|\+905557778899|silinecek@example\.edu/);
});

test('PUT /api/staff/inquiries/:id/note saves, updates, deletes by empty text, enforces 1000-char limit, 409 conflict, same-origin, and safe audit', async () => {
    const { environment, database } = createEnvironment();
    const reviewer1Cookie = await seedStaff(environment, database, {
        id: 'reviewer-1',
        username: 'reviewer-1',
        token: 'reviewer-1-session-token-0000000000000000',
        displayName: 'Deniz Görevli'
    });
    await seedInquiry(database, { id: 'inq-note-api-1' });

    // Cross-origin rejection
    for (const origin of ['https://attacker.test', null]) {
        const crossOrigin = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
            method: 'PUT',
            cookie: reviewer1Cookie,
            origin,
            body: { note: 'İlk not', expected_note_updated_at: null }
        }), environment);
        assert.equal(crossOrigin.status, 403);
        assert.equal((await crossOrigin.json()).error.code, 'CROSS_ORIGIN_REQUEST');
    }

    // 404 for unknown inquiry
    const notFound = await worker.fetch(createRequest('/api/staff/inquiries/unknown-inq/note', {
        method: 'PUT',
        cookie: reviewer1Cookie,
        body: { note: 'İlk not', expected_note_updated_at: null }
    }), environment);
    assert.equal(notFound.status, 404);
    assert.equal((await notFound.json()).error.code, 'INQUIRY_NOT_FOUND');

    // 1001 characters rejected, 1000 characters accepted
    const tooLong = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
        method: 'PUT',
        cookie: reviewer1Cookie,
        body: { note: 'ğ'.repeat(1001), expected_note_updated_at: null }
    }), environment);
    assert.equal(tooLong.status, 400);
    assert.equal((await tooLong.json()).error.code, 'VALIDATION_ERROR');

    const exactMax = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
        method: 'PUT',
        cookie: reviewer1Cookie,
        body: { note: 'ğ'.repeat(1000), expected_note_updated_at: null }
    }), environment);
    assert.equal(exactMax.status, 200);
    const savedPayload = await exactMax.json();
    assert.equal(savedPayload.item.staff_note, 'ğ'.repeat(1000));
    assert.equal(savedPayload.item.staff_note_updated_by_name, 'Deniz Görevli');
    assert.ok(savedPayload.item.staff_note_updated_at);

    // Ensure distinct timestamp for the next update
    await new Promise((resolve) => setTimeout(resolve, 5));

    // Seed second staff member and update with Turkish, Cyrillic, and Arabic text
    const reviewer2Cookie = await seedStaff(environment, database, {
        id: 'reviewer-2',
        username: 'reviewer-2',
        token: 'reviewer-2-session-token-0000000000000000',
        displayName: 'Mert Görevli'
    });
    const multilingualNote = 'Öğrenci arandı · Студент позвонил · تم الاتصال بالطالب';
    const updated = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
        method: 'PUT',
        cookie: reviewer2Cookie,
        body: {
            note: `  ${multilingualNote}  `,
            expected_note_updated_at: savedPayload.item.staff_note_updated_at
        }
    }), environment);
    assert.equal(updated.status, 200);
    const updatedPayload = await updated.json();
    assert.equal(updatedPayload.item.staff_note, multilingualNote);
    assert.equal(updatedPayload.item.staff_note_updated_by_name, 'Mert Görevli');
    assert.ok(updatedPayload.item.staff_note_updated_at);
    assert.notEqual(updatedPayload.item.staff_note_updated_at, savedPayload.item.staff_note_updated_at);

    // Switch active shared staff username back to reviewer-1 for stale conflict and clear checks
    environment.STAFF_SHARED_USERNAME = 'reviewer-1';

    // Stale version -> 409 INQUIRY_NOTE_CONFLICT and existing note is preserved
    for (const staleVersion of [null, savedPayload.item.staff_note_updated_at]) {
        const conflict = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
            method: 'PUT',
            cookie: reviewer1Cookie,
            body: {
                note: 'GIZLI-CAKISAN-NOT-METNI',
                expected_note_updated_at: staleVersion
            }
        }), environment);
        assert.equal(conflict.status, 409);
        assert.equal((await conflict.json()).error.code, 'INQUIRY_NOTE_CONFLICT');
    }

    const afterConflict = await worker.fetch(createRequest('/api/staff/inquiries', {
        cookie: reviewer1Cookie
    }), environment);
    assert.equal((await afterConflict.json()).items[0].staff_note, multilingualNote);

    // Empty / whitespace-only text deletes the note
    const cleared = await worker.fetch(createRequest('/api/staff/inquiries/inq-note-api-1/note', {
        method: 'PUT',
        cookie: reviewer1Cookie,
        body: {
            note: '   \n  ',
            expected_note_updated_at: updatedPayload.item.staff_note_updated_at
        }
    }), environment);
    assert.equal(cleared.status, 200);
    const clearedPayload = await cleared.json();
    assert.equal(clearedPayload.item.staff_note, null);
    assert.equal(clearedPayload.item.staff_note_updated_by_name, null);
    assert.equal(clearedPayload.item.staff_note_updated_at, null);

    // Audit events must not contain note text or PII
    const audits = database.prepare(`
        SELECT event_type, actor_type, actor_staff_id, safe_metadata_json
        FROM audit_events
        WHERE event_type = 'staff.office_inquiry_note_saved'
        ORDER BY rowid ASC
    `).all().results;
    assert.equal(audits.length, 3);
    for (const audit of audits) {
        assert.equal(audit.actor_type, 'staff');
        const meta = JSON.parse(audit.safe_metadata_json);
        assert.equal(meta.inquiryId, 'inq-note-api-1');
        assert.equal(Object.hasOwn(meta, 'note'), false);
        assert.equal(Object.hasOwn(meta, 'staff_note'), false);
        assert.doesNotMatch(audit.safe_metadata_json, /Öğrenci arandı|Студент|تم الاتصال|ğ{10}/);
    }
});

test('public POST /api/public/inquiries response has no note fields and rejects injected staff_note', async () => {
    const { environment } = createEnvironment();
    const validResponse = await worker.fetch(createRequest('/api/public/inquiries', {
        method: 'POST',
        body: {
            first_name: 'Zeynep',
            last_name: 'Kaya',
            phone: '+905551112244',
            email: 'zeynep@example.edu',
            message: 'Kayıt belgeleri hakkında bilgi alabilir miyim?',
            language: 'tr'
        }
    }), environment);
    assert.equal(validResponse.status, 201);
    const validPayload = await validResponse.json();
    assert.equal(validPayload.received, true);
    assert.deepEqual(Object.keys(validPayload).sort(), ['received', 'requestId']);
    assert.equal(Object.hasOwn(validPayload, 'staff_note'), false);
    assert.equal(Object.hasOwn(validPayload, 'staff_note_updated_by_name'), false);
    assert.equal(Object.hasOwn(validPayload, 'staff_note_updated_at'), false);

    const injectedResponse = await worker.fetch(createRequest('/api/public/inquiries', {
        method: 'POST',
        body: {
            first_name: 'Zeynep',
            last_name: 'Kaya',
            phone: '+905551112255',
            email: null,
            message: 'Kayıt belgeleri hakkında bilgi alabilir miyim?',
            language: 'tr',
            staff_note: 'Injected'
        }
    }), environment);
    assert.equal(injectedResponse.status, 400);
    assert.equal((await injectedResponse.json()).error.code, 'VALIDATION_ERROR');
});

test('POST /api/staff/inquiries/:id/ai-suggestion requires auth and same-origin, passes only question text, and handles missing AI', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-ai',
        username: 'reviewer-ai',
        displayName: 'AI Görevli'
    });
    await seedInquiry(database, {
        id: 'inq-ai-1',
        firstName: 'GizliAd',
        lastName: 'GizliSoyad',
        phone: '+905559998877',
        email: 'gizli@example.edu',
        message: '1 aylık yerine 1 yıllık seçmek istiyordum nasıl düzeltebilirim?',
        language: 'ru'
    });

    const unauth = await worker.fetch(createRequest('/api/staff/inquiries/inq-ai-1/ai-suggestion', {
        method: 'POST'
    }), environment);
    assert.equal(unauth.status, 401);

    const crossOrigin = await worker.fetch(createRequest('/api/staff/inquiries/inq-ai-1/ai-suggestion', {
        method: 'POST',
        cookie: reviewerCookie,
        origin: 'https://attacker.test'
    }), environment);
    assert.equal(crossOrigin.status, 403);

    const notFound = await worker.fetch(createRequest('/api/staff/inquiries/nonexistent/ai-suggestion', {
        method: 'POST',
        cookie: reviewerCookie
    }), environment);
    assert.equal(notFound.status, 404);

    // Without AI binding, returns clean 503.
    const noAi = await worker.fetch(createRequest('/api/staff/inquiries/inq-ai-1/ai-suggestion', {
        method: 'POST',
        cookie: reviewerCookie
    }), environment);
    assert.equal(noAi.status, 503);
    assert.equal((await noAi.json()).error.code, 'AI_SUGGESTION_UNAVAILABLE');

    // With mocked AI binding, only the question text is passed and suggestion is returned.
    const aiCalls = [];
    const envWithAi = {
        ...environment,
        AI: {
            async run(model, payload) {
                aiCalls.push({ model, payload });
                return { response: 'Süre bilgisinin incelenmesi için ofisimizle iletişime geçebilirsiniz.' };
            }
        }
    };
    const okResponse = await worker.fetch(createRequest('/api/staff/inquiries/inq-ai-1/ai-suggestion', {
        method: 'POST',
        cookie: reviewerCookie
    }), envWithAi);
    assert.equal(okResponse.status, 200);
    const payload = await okResponse.json();
    assert.equal(payload.language, 'tr');
    assert.equal(payload.suggestion, 'Süre bilgisinin incelenmesi için ofisimizle iletişime geçebilirsiniz.');
    const sent = JSON.stringify(aiCalls[0].payload);
    assert.equal(sent.includes('GizliAd'), false);
    assert.equal(sent.includes('5559998877'), false);
    assert.equal(sent.includes('gizli@example.edu'), false);
});

test('GET /api/staff/inquiries returns reply_draft.application_id from a stored draft matched to an application', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-stored-draft',
        username: 'reviewer-stored-draft',
        role: 'reviewer',
        displayName: 'Taslak Görevli'
    });
    await seedStudentSession(database);
    await seedInquiry(database, {
        id: 'inq-stored-draft',
        message: 'Başvuru durumum hakkında bilgi alabilir miyim?'
    });
    // Fresh stored draft (generated_at = now) so the list does not re-prepare it.
    await createD1Repositories(database).officeInquiries.saveReplyDraft({
        id: 'inq-stored-draft',
        kind: 'partial',
        reason: 'application_matched',
        text: 'Taslak metni',
        applicationId: 'app-1',
        phoneMatch: 'match',
        matchSource: 'student_number'
    });

    const response = await worker.fetch(createRequest('/api/staff/inquiries?status=all', {
        cookie: reviewerCookie
    }), environment);
    assert.equal(response.status, 200);
    const { items } = await response.json();
    assert.equal(items[0].id, 'inq-stored-draft');
    assert.ok(items[0].reply_draft, 'the stored draft is returned');
    assert.equal(items[0].reply_draft.application_id, 'app-1');
    assert.equal(items[0].reply_draft.phone_match, 'match');
});

test('POST /api/staff/inquiries/:id/ai-suggestion passes only PII-free application facts when a draft matched an application', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-ai-facts',
        username: 'reviewer-ai-facts',
        displayName: 'Bağlam Görevli'
    });
    await seedStudentSession(database);
    await seedInquiry(database, {
        id: 'inq-ai-facts',
        firstName: 'GizliAd',
        lastName: 'GizliSoyad',
        phone: '+905559990011',
        email: 'gizli-facts@example.edu',
        message: 'Başvurumun durumu hakkında bilgi alabilir miyim?',
        language: 'tr'
    });
    await createD1Repositories(database).officeInquiries.saveReplyDraft({
        id: 'inq-ai-facts',
        kind: 'partial',
        reason: 'application_matched',
        text: 'Taslak metni',
        applicationId: 'app-1',
        phoneMatch: 'match',
        matchSource: 'student_number'
    });

    const aiCalls = [];
    const envWithAi = {
        ...environment,
        AI: {
            async run(model, payload) {
                aiCalls.push({ model, payload });
                return { response: 'Başvurunuz ofisimiz tarafından incelenebilir.' };
            }
        }
    };
    const response = await worker.fetch(createRequest('/api/staff/inquiries/inq-ai-facts/ai-suggestion', {
        method: 'POST',
        cookie: reviewerCookie
    }), envWithAi);
    assert.equal(response.status, 200);
    assert.equal(aiCalls.length, 1);

    const sent = JSON.stringify(aiCalls[0].payload);
    // Allowlisted, anonymous facts are forwarded.
    assert.ok(sent.includes('Verified application facts (anonymous, read-only):'));
    assert.ok(sent.includes('- Status: draft'));
    assert.ok(sent.includes('- Application type: initial'));
    assert.ok(sent.includes('- Draft (not submitted): yes'));
    assert.ok(sent.includes('- Matched by: student_number'));
    // Identifiers and contact data never reach the model.
    for (const forbidden of ['GizliAd', 'GizliSoyad', '5559990011', 'gizli-facts@example.edu', '20260001', 'app-1']) {
        assert.equal(sent.includes(forbidden), false, `payload must not contain ${forbidden}`);
    }
});

test('GET /api/staff/inquiries auto-fills manual drafts with PII-free Topi AI and caches in D1, falling back to 5-language text when AI fails', async () => {
    const { environment, database } = createEnvironment();
    const reviewerCookie = await seedStaff(environment, database, {
        id: 'reviewer-auto-ai',
        username: 'reviewer-auto-ai',
        displayName: 'Otomatik AI Görevli'
    });
    await seedInquiry(database, {
        id: 'inq-auto-manual-ai',
        firstName: 'GizliIsim',
        lastName: 'GizliSoyisim',
        phone: '+905551112233',
        email: 'gizli-auto@example.edu',
        message: 'Başvurumda 1 yıllık seçtim ama süre yanlış oldu, nasıl düzeltirim?',
        language: 'tr'
    });

    const aiCalls = [];
    const envWithAi = {
        ...environment,
        AI: {
            async run(model, payload) {
                aiCalls.push({ model, payload });
                return { response: 'Süre düzeltmesi için lütfen öğrenci numaranızı paylaşın veya ofisimize uğrayın.' };
            }
        }
    };

    const firstRes = await worker.fetch(createRequest('/api/staff/inquiries?status=new', {
        cookie: reviewerCookie
    }), envWithAi);
    assert.equal(firstRes.status, 200);
    const firstPayload = await firstRes.json();
    const item = firstPayload.items.find((entry) => entry.id === 'inq-auto-manual-ai');
    assert.ok(item?.reply_draft);
    assert.equal(item.reply_draft.kind, 'manual');
    assert.equal(item.reply_draft.reason, 'needs_staff_topic');
    assert.equal(hasEmptyInquiryDraftBody(item.reply_draft.text), false);
    assert.ok(item.reply_draft.text.includes('Süre düzeltmesi için lütfen öğrenci numaranızı paylaşın veya ofisimize uğrayın.'));
    assert.equal(aiCalls.length, 1);

    const sent = JSON.stringify(aiCalls[0].payload);
    for (const forbidden of ['GizliIsim', 'GizliSoyisim', '5551112233', 'gizli-auto@example.edu']) {
        assert.equal(sent.includes(forbidden), false, `auto-AI payload must not contain ${forbidden}`);
    }

    // Second GET uses cached D1 draft and does not call Workers AI again.
    const secondRes = await worker.fetch(createRequest('/api/staff/inquiries?status=new', {
        cookie: reviewerCookie
    }), envWithAi);
    assert.equal(secondRes.status, 200);
    assert.equal(aiCalls.length, 1);

    // When AI fails on another manual inquiry, the safe localized fallback text fills the draft.
    await seedInquiry(database, {
        id: 'inq-auto-manual-fallback',
        firstName: 'Test',
        lastName: 'Student',
        phone: '+905551112244',
        email: null,
        message: 'İkamet formunda süre yanlış girildi, nasıl değiştiririm?',
        language: 'tr'
    });
    const envWithFailingAi = {
        ...environment,
        AI: {
            async run() {
                throw new Error('AI outage');
            }
        }
    };
    const fallbackRes = await worker.fetch(createRequest('/api/staff/inquiries?status=new', {
        cookie: reviewerCookie
    }), envWithFailingAi);
    assert.equal(fallbackRes.status, 200);
    const fallbackPayload = await fallbackRes.json();
    const fallbackItem = fallbackPayload.items.find((entry) => entry.id === 'inq-auto-manual-fallback');
    assert.ok(fallbackItem?.reply_draft);
    assert.equal(fallbackItem.reply_draft.kind, 'manual');
    assert.equal(hasEmptyInquiryDraftBody(fallbackItem.reply_draft.text), false);
    assert.ok(fallbackItem.reply_draft.text.includes(MANUAL_INQUIRY_FALLBACK_TEXTS.tr));
});
