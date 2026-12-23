import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateApplicationReference } from '../src/server/auth/applicationAccessCode.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { createTrackingReference } from '../src/server/domain/physical-tracking-policy.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

function createEnvironment(extra = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    return {
        database,
        environment: {
            DB: database,
            DOCUMENTS: { async head() { return null; }, async put() {}, async get() { return null; }, async delete() {} },
            APP_ENV: 'production',
            PHYSICAL_INTAKE_MODE: 'on',
            STAFF_SHARED_USERNAME: 'reviewer-1',
            ...extra
        }
    };
}

function createEnvironmentWithoutMissingDocuments(extra = {}) {
    const result = createEnvironment(extra);
    result.database.exec('DROP TABLE missing_document_messages; DROP TABLE missing_document_cases;');
    return result;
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

async function withFixedDate(isoDate, callback) {
    const NativeDate = globalThis.Date;
    globalThis.Date = class extends NativeDate {
        constructor(...args) {
            super(...(args.length ? args : [isoDate]));
        }
        static now() {
            return new NativeDate(isoDate).valueOf();
        }
    };
    try {
        return await callback();
    } finally {
        globalThis.Date = NativeDate;
    }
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

async function seedOnlineUploadedDocument(database, applicationId, applicationType, code, {
    reviewStatus = 'approved',
    revisionStatus = 'approved'
} = {}) {
    const requirement = database.prepare(`
        SELECT id FROM document_requirements
        WHERE application_type = ? AND code = ? AND is_active = 1
    `).bind(applicationType, code).first();
    assert.ok(requirement, `expected active requirement ${applicationType}:${code}`);
    const recordId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    await database.prepare(`
        INSERT INTO document_records (id, application_id, requirement_id, application_type, review_status)
        VALUES (?, ?, ?, ?, ?)
    `).bind(recordId, applicationId, requirement.id, applicationType, reviewStatus).run();
    await database.prepare(`
        INSERT INTO document_revisions (id, document_record_id, revision_number, status, is_current, submitted_by_type)
        VALUES (?, ?, 1, ?, 1, 'student')
    `).bind(revisionId, recordId, revisionStatus).run();
    await database.prepare(`
        INSERT INTO document_revision_files (
            id, revision_id, page_order, storage_key, original_filename, media_type, byte_size, upload_status, scan_status
        ) VALUES (?, ?, 0, ?, ?, 'application/pdf', 100, 'finalized', 'clean')
    `).bind(fileId, revisionId, `quarantine/${crypto.randomUUID()}`, `${code}.pdf`).run();
    await database.prepare(`
        INSERT INTO upload_intents (id, revision_file_id, idempotency_key, expires_at, status, completed_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', 'completed', '2026-11-10T09:00:00.000Z')
    `).bind(crypto.randomUUID(), fileId, crypto.randomUUID()).run();
}

async function seedOwnerSession(database, applicationId, token = 'owner-session-token-000000000000000000000') {
    await database.prepare(`
        INSERT INTO application_sessions (id, application_id, token_hash, expires_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')
    `).bind(crypto.randomUUID(), applicationId, await hashSessionToken(token)).run();
    return `application_session=${token}`;
}

async function seedPhysicalIntake(database, {
    id = crypto.randomUUID(),
    staffId = 'reviewer-1',
    studentNumber = `269000${String(++seedCounter).padStart(4, '0')}`,
    passportNumber = `P${String(1000000 + seedCounter)}`,
    applicationType = 'renewal',
    applicationRoute = 'standard',
    status = 'under_review',
    linkedApplicationId = null,
    trackingReference = createTrackingReference('2026-11-10'),
    applicationDate = '2026-11-10',
    deletedAt = null,
    processingClosedAt = null
} = {}) {
    const now = '2026-11-10T09:00:00.000Z';
    await database.prepare(`
        INSERT INTO physical_intakes (
            id, student_number, first_name, last_name, passport_number,
            application_type, application_route, linked_application_id,
            submitted_at, updated_at, created_by_staff_id, status,
            tracking_reference, application_date, deleted_at, processing_closed_at
        ) VALUES (?, ?, 'Kerem', 'Demir', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
        id, studentNumber, passportNumber, applicationType, applicationRoute,
        linkedApplicationId, now, now, staffId, status,
        trackingReference, applicationDate, deletedAt, processingClosedAt
    ).run();
    return { id, studentNumber, trackingReference, lockVersion: 1 };
}

test('migration 0051 enforces schema constraints, partial unique open case index, and stores no phone columns', () => {
    const { database } = createEnvironment();
    const caseCols = database.prepare('PRAGMA table_info(missing_document_cases)').all().results.map((c) => c.name);
    const msgCols = database.prepare('PRAGMA table_info(missing_document_messages)').all().results.map((c) => c.name);

    assert.ok(caseCols.includes('id'));
    assert.ok(caseCols.includes('record_kind'));
    assert.ok(caseCols.includes('record_id'));
    assert.ok(caseCols.includes('close_reason'));
    assert.ok(caseCols.includes('documents_json'));
    assert.ok(caseCols.includes('last_message_at'));
    assert.ok(msgCols.includes('case_id'));
    assert.ok(msgCols.includes('language'));
    assert.ok(msgCols.includes('other_text'));
    assert.equal(caseCols.some((c) => /phone|tel/i.test(c)), false);
    assert.equal(msgCols.some((c) => /phone|tel/i.test(c)), false);

    // Seed staff for FK.
    database.prepare(`
        INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('s1', 'staff-one', 'staff-one', 'h', 'Staff', 'reviewer')
    `).run();

    // At most one open case per (record_kind, record_id); multiple closed cases allowed.
    database.prepare(`
        INSERT INTO missing_document_cases (
            id, record_kind, record_id, opened_at, opened_by_staff_id, deadline, documents_json, last_message_at
        ) VALUES ('c1', 'online', 'app-1', '2026-12-01T10:00:00.000Z', 's1', '2026-12-20', '[]', '2026-12-01T10:00:00.000Z')
    `).run();

    assert.throws(() => {
        database.prepare(`
            INSERT INTO missing_document_cases (
                id, record_kind, record_id, opened_at, opened_by_staff_id, deadline, documents_json, last_message_at
            ) VALUES ('c2', 'online', 'app-1', '2026-12-02T10:00:00.000Z', 's1', NULL, '[]', '2026-12-02T10:00:00.000Z')
        `).run();
    }, /UNIQUE constraint failed/);

    // Close c1 -> second open case now succeeds.
    database.prepare(`
        UPDATE missing_document_cases
        SET closed_at = '2026-12-02T09:00:00.000Z', closed_by_staff_id = 's1', close_reason = 'received'
        WHERE id = 'c1'
    `).run();
    assert.doesNotThrow(() => {
        database.prepare(`
            INSERT INTO missing_document_cases (
                id, record_kind, record_id, opened_at, opened_by_staff_id, deadline, documents_json, last_message_at
            ) VALUES ('c2', 'online', 'app-1', '2026-12-02T10:00:00.000Z', 's1', NULL, '[]', '2026-12-02T10:00:00.000Z')
        `).run();
    });

    // Reject invalid language, invalid JSON, and oversized other_text.
    assert.throws(() => {
        database.prepare(`
            INSERT INTO missing_document_messages (
                id, case_id, record_kind, record_id, staff_id, language, documents_json, other_text, deadline, created_at
            ) VALUES ('m1', 'c2', 'online', 'app-1', 's1', 'de', '[]', '', NULL, '2026-12-02T10:00:00.000Z')
        `).run();
    }, /CHECK constraint failed/);

    assert.throws(() => {
        database.prepare(`
            INSERT INTO missing_document_messages (
                id, case_id, record_kind, record_id, staff_id, language, documents_json, other_text, deadline, created_at
            ) VALUES ('m2', 'c2', 'online', 'app-1', 's1', 'tr', '[]', ?, NULL, '2026-12-02T10:00:00.000Z')
        `).bind('x'.repeat(501)).run();
    }, /CHECK constraint failed/);
});

test('missing-documents API enforces staff auth, same-origin CSRF, and strict input validation', async () => {
    const { environment, database } = createEnvironment();
    const { id: appId } = await seedOnlineApplication(database);
    const ownerCookie = await seedOwnerSession(database, appId);

    for (const [path, method, body] of [
        [`/api/staff/missing-documents?recordKind=online&recordId=${appId}`, 'GET', undefined],
        ['/api/staff/missing-documents/messages', 'POST', { recordKind: 'online', recordId: appId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }] }],
        ['/api/staff/missing-documents/receive', 'POST', { recordKind: 'online', recordId: appId }]
    ]) {
        assert.equal((await worker.fetch(createRequest(path, { method, body }), environment)).status, 401);
        assert.equal((await worker.fetch(createRequest(path, { method, body, cookie: ownerCookie }), environment)).status, 401);
    }

    const staffCookie = await seedStaff(environment, database);

    // Cross-origin mutations rejected.
    for (const origin of ['https://attacker.test', null]) {
        const res = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST',
            cookie: staffCookie,
            origin,
            body: { recordKind: 'online', recordId: appId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }] }
        }), environment);
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error.code, 'CROSS_ORIGIN_REQUEST');
    }

    // Invalid payloads rejected with 400 VALIDATION_ERROR.
    const invalidBodies = [
        { recordKind: 'online', recordId: appId, language: 'tr', documents: [], otherText: '' },
        { recordKind: 'online', recordId: appId, language: 'fr', documents: [{ source: 'other', label: 'Belge' }] },
        { recordKind: 'online', recordId: appId, language: 'tr', documents: [], otherText: 'a'.repeat(501) },
        { recordKind: 'online', recordId: appId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }], deadline: '2026-02-30' },
        { recordKind: 'online', recordId: appId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }], extraField: true },
        { recordKind: 'unknown', recordId: appId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }] }
    ];
    for (const body of invalidBodies) {
        const res = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie, body
        }), environment);
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error.code, 'VALIDATION_ERROR');
    }

    // Closed / completed / rejected / cancelled / draft records rejected with 409 RECORD_NOT_ELIGIBLE.
    for (const badStatus of ['draft', 'completed', 'cancelled', 'rejected']) {
        const { id: closedId } = await seedOnlineApplication(database, { status: badStatus });
        const res = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST',
            cookie: staffCookie,
            body: { recordKind: 'online', recordId: closedId, language: 'tr', documents: [{ source: 'other', label: 'Belge' }] }
        }), environment);
        assert.equal(res.status, 409, `expected 409 for ${badStatus}`);
        assert.equal((await res.json()).error.code, 'RECORD_NOT_ELIGIBLE');
    }
});

test('GET and POST missing-documents build server-side message, preserve Göç query metadata, warn within 24h, and write safe audit', async () => {
    const { environment, database } = createEnvironment();
    const t0 = '2026-12-01T10:00:00.000Z';
    const staffCookie = await seedStaff(environment, database, { lastSeenAt: t0 });
    const app = await seedOnlineApplication(database, {
        status: 'sent_to_migration',
        nationality: 'Türkmenistan',
        phone: '+905551234567'
    });
    await seedOnlineUploadedDocument(database, app.id, 'initial', 'passport');
    await seedOnlineUploadedDocument(database, app.id, 'initial', 'student_certificate');

    // Seed matched migration_office_states + extension scan audit row.
    await database.prepare(`
        INSERT INTO yoksis_document_audit_records (
            application_number, student_number, first_name, last_name, passport_number, phone,
            application_status, status_category, result_status, documents_json, search_text,
            scanned_at, updated_by_staff_id, source, missing_deadline
        ) VALUES (
            '2026-00-0000101', ?, 'AYSE', 'YILMAZ', '', '5551234567',
            'Eksik Belge Bekliyor', 'missing_documents', 'verified', ?, 'ayse yilmaz',
            '2026-12-01T08:00:00.000Z', 'reviewer-1', 'scan', '2026-12-20'
        )
    `).bind(
        app.studentNumber,
        JSON.stringify([{ code: '99', name: 'Diğer Belge', required: true, note: 'AKTİF ÖĞRENCİ BELGESİ', uploadStatus: 'Yüklenmedi' }])
    ).run();
    await database.prepare(`
        INSERT INTO migration_office_states (
            record_kind, record_id, application_number, state, note, deadline,
            goc_last_query_at, import_id, updated_by_staff_id, updated_at
        ) VALUES (
            'online', ?, '2026-00-0000101', 'reviewing', 'Eski not', NULL,
            '2026-11-28', 'imp-keep-1', 'reviewer-1', '2026-11-28T10:00:00.000Z'
        )
    `).bind(app.id).run();

    const getRes = await withFixedDate(t0, () => worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${app.id}`, { cookie: staffCookie }),
        environment
    ));
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.record.kind, 'online');
    assert.equal(getBody.record.applicationCode, app.referenceNumber);
    assert.equal(getBody.suggestedLanguage, 'tk');
    assert.deepEqual(getBody.phoneStatus, { ok: true, issue: null });
    assert.deepEqual(getBody.gocDocuments, [{ name: 'Diğer Belge', note: 'AKTİF ÖĞRENCİ BELGESİ' }]);
    assert.equal(getBody.gocDeadline, '2026-12-20');
    assert.deepEqual(getBody.requirementDocuments.map((d) => d.code), ['passport', 'student_certificate', 'fingerprint']);
    assert.equal(getBody.requirementDocuments.at(-1).labels.tk, 'Barmak yzy');
    assert.equal(getBody.requirementDocuments[0].labels.tk, 'Pasport we wiza');
    assert.equal(getBody.openCase, null);
    assert.deepEqual(getBody.history, []);
    assert.equal(getBody.recentlySent, false);
    assert.doesNotMatch(JSON.stringify(getBody), /5551234567/);

    // Send first message in Turkmen with 1 requirement doc (translated) + 1 Göç doc (Turkish) + otherText (Turkish).
    const secretOther = 'Özel serbest açıklama metni';
    const postRes = await withFixedDate(t0, () => worker.fetch(
        createRequest('/api/staff/missing-documents/messages', {
            method: 'POST',
            cookie: staffCookie,
            body: {
                recordKind: 'online',
                recordId: app.id,
                language: 'tk',
                documents: [
                    { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' },
                    { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }
                ],
                otherText: secretOther,
                deadline: '2026-12-20'
            }
        }),
        environment
    ));
    assert.equal(postRes.status, 200);
    const postBody = await postRes.json();
    assert.equal(postBody.recentlySent, false);
    assert.ok(postBody.text.includes('• Pasport we wiza'));
    assert.ok(postBody.text.includes('• AKTİF ÖĞRENCİ BELGESİ'));
    assert.ok(postBody.text.includes(`• ${secretOther}`));
    assert.ok(postBody.text.includes('20.12.2026'));
    assert.ok(postBody.text.includes(app.referenceNumber));
    assert.equal(postBody.whatsapp.phoneIssue, null);
    assert.ok(postBody.whatsapp.href.startsWith('https://web.whatsapp.com/send?phone=905551234567&text='));
    assert.equal(postBody.case.deadline, '2026-12-20');
    assert.equal(postBody.message.documentCount, 3);

    // migration_office_states updated to missing_documents while preserving goc_last_query_at, import_id, application_number.
    const overlay = database.prepare(`
        SELECT application_number, state, deadline, goc_last_query_at, import_id
        FROM migration_office_states WHERE record_kind = 'online' AND record_id = ?
    `).bind(app.id).first();
    assert.deepEqual({ ...overlay }, {
        application_number: '2026-00-0000101',
        state: 'missing_documents',
        deadline: '2026-12-20',
        goc_last_query_at: '2026-11-28',
        import_id: 'imp-keep-1'
    });

    // Audit metadata contains no phone number and no free text.
    const audit = database.prepare(`
        SELECT event_type, actor_staff_id, application_id, safe_metadata_json
        FROM audit_events WHERE event_type = 'staff.missing_document_message_sent'
    `).first();
    assert.ok(audit);
    assert.equal(audit.application_id, app.id);
    assert.doesNotMatch(audit.safe_metadata_json, /5551234567|Özel serbest/);

    // Sending again within 24h succeeds and returns recentlySent: true while keeping the same open case ID.
    const t1 = '2026-12-01T10:30:00.000Z';
    const secondRes = await withFixedDate(t1, () => worker.fetch(
        createRequest('/api/staff/missing-documents/messages', {
            method: 'POST',
            cookie: staffCookie,
            body: {
                recordKind: 'online',
                recordId: app.id,
                language: 'tr',
                documents: [{ source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi' }]
            }
        }),
        environment
    ));
    assert.equal(secondRes.status, 200);
    const secondBody = await secondRes.json();
    assert.equal(secondBody.recentlySent, true);
    assert.equal(secondBody.case.id, postBody.case.id);

    // Unmatched record must NOT insert into migration_office_states.
    const unmatched = await seedOnlineApplication(database, { status: 'under_review', phone: '05551112233' });
    const unmatchedRes = await withFixedDate(t1, () => worker.fetch(
        createRequest('/api/staff/missing-documents/messages', {
            method: 'POST',
            cookie: staffCookie,
            body: {
                recordKind: 'online',
                recordId: unmatched.id,
                language: 'tr',
                documents: [{ source: 'other', label: 'Yeni fotoğraf' }]
            }
        }),
        environment
    ));
    assert.equal(unmatchedRes.status, 200);
    const unmatchedBody = await unmatchedRes.json();
    assert.deepEqual(unmatchedBody.whatsapp, { href: null, phoneIssue: 'no_country_code' });
    assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM migration_office_states WHERE record_kind = 'online' AND record_id = ?")
            .bind(unmatched.id).first().count,
        0
    );
});

test('Göç-send block rejects sent_to_migration for online (including direct_transfer) and physical while open, and unblocks after receive', async () => {
    const { environment, database } = createEnvironment();
    const staffCookie = await seedStaff(environment, database);

    // Online record with all required docs approved.
    const online = await seedOnlineApplication(database, { status: 'under_review' });
    for (const code of [
        'residence_application_form', 'passport', 'residence_card', 'photographs',
        'student_certificate', 'residence_permit_fee', 'address_rental_contract', 'home_utility_bill'
    ]) {
        await seedOnlineUploadedDocument(database, online.id, 'initial', code);
    }

    // Physical record in under_review.
    const physical = await seedPhysicalIntake(database, { status: 'under_review' });

    // Open missing-document cases for both.
    assert.equal((await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'online', recordId: online.id, language: 'tr', documents: [{ source: 'other', label: 'Eksik belge' }] }
    }), environment)).status, 200);

    assert.equal((await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'physical', recordId: physical.id, language: 'tr', documents: [{ source: 'requirement', code: 'uets', label: 'UETS belgesi' }] }
    }), environment)).status, 200);

    // Online normal transition -> 409 MISSING_DOCUMENTS_OPEN.
    const blockedOnline = await worker.fetch(createRequest(`/api/staff/applications/${online.id}/status`, {
        method: 'POST',
        cookie: staffCookie,
        body: { target_status: 'sent_to_migration', expected_updated_at: online.updatedAt }
    }), environment);
    assert.equal(blockedOnline.status, 409);
    assert.equal((await blockedOnline.json()).error.code, 'MISSING_DOCUMENTS_OPEN');

    // Online direct_transfer bypass attempt -> ALSO 409 MISSING_DOCUMENTS_OPEN.
    const blockedDirect = await worker.fetch(createRequest(`/api/staff/applications/${online.id}/status`, {
        method: 'POST',
        cookie: staffCookie,
        body: { target_status: 'sent_to_migration', expected_updated_at: online.updatedAt, direct_transfer: true }
    }), environment);
    assert.equal(blockedDirect.status, 409);
    assert.equal((await blockedDirect.json()).error.code, 'MISSING_DOCUMENTS_OPEN');

    // Online detail excludes sent_to_migration from allowed_status_transitions.
    const onlineDetail = await (await worker.fetch(createRequest(`/api/staff/applications/${online.id}`, { cookie: staffCookie }), environment)).json();
    assert.equal(onlineDetail.allowed_status_transitions.includes('sent_to_migration'), false);

    // Physical transition to sent_to_migration -> 409 MISSING_DOCUMENTS_OPEN.
    const blockedPhysical = await worker.fetch(createRequest(`/api/staff/physical-intakes/${physical.id}/status`, {
        method: 'PATCH',
        cookie: staffCookie,
        body: { lock_version: 1, status: 'sent_to_migration' }
    }), environment);
    assert.equal(blockedPhysical.status, 409);
    assert.equal((await blockedPhysical.json()).error.code, 'MISSING_DOCUMENTS_OPEN');

    // Receive both cases (and verify idempotency on repeat call).
    const recvOnline1 = await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'online', recordId: online.id }
    }), environment);
    assert.equal(recvOnline1.status, 200);
    assert.equal((await recvOnline1.json()).alreadyClosed, false);

    const recvOnline2 = await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'online', recordId: online.id }
    }), environment);
    assert.equal(recvOnline2.status, 200);
    assert.equal((await recvOnline2.json()).alreadyClosed, true);
    const afterReceive = await (await worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${online.id}`, { cookie: staffCookie }),
        environment
    )).json();
    assert.equal(afterReceive.openCase, null);
    assert.ok(Number.isFinite(Date.parse(afterReceive.lastReceived.receivedAt)));
    assert.ok(afterReceive.lastReceived.staffName);

    assert.equal((await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'physical', recordId: physical.id }
    }), environment)).status, 200);

    // Both transitions to sent_to_migration now succeed.
    const allowedOnline = await worker.fetch(createRequest(`/api/staff/applications/${online.id}/status`, {
        method: 'POST',
        cookie: staffCookie,
        body: { target_status: 'sent_to_migration', expected_updated_at: online.updatedAt }
    }), environment);
    assert.equal(allowedOnline.status, 200);

    const allowedPhysical = await worker.fetch(createRequest(`/api/staff/physical-intakes/${physical.id}/status`, {
        method: 'PATCH',
        cookie: staffCookie,
        body: { lock_version: 1, status: 'sent_to_migration' }
    }), environment);
    assert.equal(allowedPhysical.status, 200);
});

test('Göç Excel sync applying "Eksik Belgeler İletildi" closes the open case with migration_reported_delivered', async () => {
    const { environment, database } = createEnvironment();
    const staffCookie = await seedStaff(environment, database);
    const app = await seedOnlineApplication(database, {
        status: 'sent_to_migration',
        firstName: 'Ali',
        lastName: 'Kaya',
        createdAt: '2026-11-10T09:00:00.000Z',
        updatedAt: '2026-11-15T09:00:00.000Z'
    });

    // Seed initial overlay + open missing-document case.
    await database.prepare(`
        INSERT INTO migration_office_states (
            record_kind, record_id, application_number, state, note, deadline,
            goc_last_query_at, import_id, updated_by_staff_id, updated_at
        ) VALUES (
            'online', ?, '2026-00-0000202', 'missing_documents', 'Eksik belge', '2026-12-20',
            '2026-11-16', 'imp-1', 'reviewer-1', '2026-11-16T10:00:00.000Z'
        )
    `).bind(app.id).run();

    assert.equal((await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'online', recordId: app.id, language: 'tr', documents: [{ source: 'other', label: 'Eksik belge' }] }
    }), environment)).status, 200);

    // Import new finalized Excel where Göç reports "Eksik Belgeler İletildi".
    await database.prepare(`
        INSERT INTO yoksis_audit_imports (id, uploaded_at, uploaded_by_staff_id, exported_at, row_count, finalized_at)
        VALUES ('imp-2', '2026-11-20T10:00:00.000Z', 'reviewer-1', '2026-11-20 10:00', 1, '2026-11-20T10:00:00.000Z')
    `).run();
    await database.prepare(`
        INSERT INTO yoksis_document_audit_records (
            application_number, student_number, first_name, last_name, passport_number, phone,
            application_status, status_category, result_status, documents_json, search_text,
            scanned_at, updated_by_staff_id, source, last_seen_import_id, goc_last_query_at, record_date
        ) VALUES (
            '2026-00-0000202', ?, 'Ali', 'Kaya', '', '',
            'Eksik Belgeler İletildi', 'pending', 'verified', '[]', 'ali kaya',
            '2026-11-20T10:00:00.000Z', 'reviewer-1', 'excel', 'imp-2', '2026-11-20', '2026-11-10'
        )
    `).bind(app.studentNumber).run();

    const applyRes = await worker.fetch(createRequest('/api/staff/yoksis-document-audit/sync/apply', {
        method: 'POST',
        cookie: staffCookie,
        body: {
            import_id: 'imp-2',
            items: [{
                record_kind: 'online',
                record_id: app.id,
                application_number: '2026-00-0000202',
                version: app.updatedAt
            }]
        }
    }), environment);
    assert.equal(applyRes.status, 200);
    const applyBody = await applyRes.json();
    assert.equal(applyBody.applied.length, 1);
    assert.equal(applyBody.applied[0].target_state, 'reviewing');

    const closedCase = database.prepare(`
        SELECT closed_at, closed_by_staff_id, close_reason
        FROM missing_document_cases WHERE record_kind = 'online' AND record_id = ?
    `).bind(app.id).first();
    assert.ok(closedCase.closed_at);
    assert.equal(closedCase.closed_by_staff_id, 'reviewer-1');
    assert.equal(closedCase.close_reason, 'migration_reported_delivered');
});

test('online and physical staff lists include badge fields and support reminder=due filter', async () => {
    const { environment, database } = createEnvironment();
    const sent3DaysAgo = '2026-12-05T10:00:00.000Z';
    const day1 = '2026-12-06T10:00:00.000Z';
    const today = '2026-12-08T10:00:00.000Z';
    const staffCookie = await seedStaff(environment, database, { lastSeenAt: today });

    const onlineDue = await seedOnlineApplication(database);
    const onlineHandledDay3 = await seedOnlineApplication(database);
    const onlineToday = await seedOnlineApplication(database);
    const onlineNone = await seedOnlineApplication(database);

    const physicalDue = await seedPhysicalIntake(database);
    const physicalHandledDay3 = await seedPhysicalIntake(database);
    const physicalToday = await seedPhysicalIntake(database);

    await withFixedDate(sent3DaysAgo, async () => {
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'online', recordId: onlineDue.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'online', recordId: onlineHandledDay3.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'physical', recordId: physicalDue.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'physical', recordId: physicalHandledDay3.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
    });

    // Handling day 1 on day 1 does NOT defer day 3 from opened_at.
    await withFixedDate(day1, async () => {
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'online', recordId: onlineDue.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
    });

    await withFixedDate(today, async () => {
        // Sending on day 3 handles the day-3 mark.
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'online', recordId: onlineHandledDay3.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'physical', recordId: physicalHandledDay3.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'online', recordId: onlineToday.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);
        await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
            method: 'POST', cookie: staffCookie,
            body: { recordKind: 'physical', recordId: physicalToday.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
        }), environment);

        // Online list: all items carry badge fields.
        const onlineAll = await (await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie: staffCookie, body: { status: 'all' }
        }), environment)).json();
        const byId = new Map(onlineAll.items.map((item) => [item.id, item]));
        assert.equal(byId.get(onlineDue.id).missingDocumentOpen, true);
        assert.deepEqual(byId.get(onlineDue.id).missingDocumentReminder, {
            dueMark: 3, daysSince: 3, lastMessageAt: day1
        });
        assert.equal(byId.get(onlineHandledDay3.id).missingDocumentOpen, true);
        assert.equal(byId.get(onlineHandledDay3.id).missingDocumentReminder, null);
        assert.equal(byId.get(onlineToday.id).missingDocumentOpen, true);
        assert.equal(byId.get(onlineToday.id).missingDocumentReminder, null);
        assert.equal(byId.get(onlineNone.id).missingDocumentOpen, false);
        assert.equal(byId.get(onlineNone.id).missingDocumentReminder, null);

        // Online reminder=due filter returns ONLY onlineDue.
        const onlineFiltered = await (await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie: staffCookie, body: { status: 'all', reminder: 'due' }
        }), environment)).json();
        assert.deepEqual(onlineFiltered.items.map((i) => i.id), [onlineDue.id]);

        // Physical list: badge fields + reminder=due filter returns ONLY physicalDue.
        const physicalAll = await (await worker.fetch(createRequest('/api/staff/physical-intakes/query', {
            method: 'POST', cookie: staffCookie, body: { status: 'all' }
        }), environment)).json();
        const physById = new Map(physicalAll.items.map((item) => [item.id, item]));
        assert.equal(physById.get(physicalDue.id).missingDocumentOpen, true);
        assert.deepEqual(physById.get(physicalDue.id).missingDocumentReminder, {
            dueMark: 3, daysSince: 3, lastMessageAt: sent3DaysAgo
        });
        assert.equal(physById.get(physicalHandledDay3.id).missingDocumentOpen, true);
        assert.equal(physById.get(physicalHandledDay3.id).missingDocumentReminder, null);
        assert.equal(physById.get(physicalToday.id).missingDocumentOpen, true);
        assert.equal(physById.get(physicalToday.id).missingDocumentReminder, null);

        const physicalFiltered = await (await worker.fetch(createRequest('/api/staff/physical-intakes/query', {
            method: 'POST', cookie: staffCookie, body: { status: 'all', reminder: 'due' }
        }), environment)).json();
        assert.deepEqual(physicalFiltered.items.map((i) => i.id), [physicalDue.id]);

        // Invalid reminder filter value returns 400.
        assert.equal((await worker.fetch(createRequest('/api/staff/applications/query', {
            method: 'POST', cookie: staffCookie, body: { reminder: 'bogus' }
        }), environment)).status, 400);
        assert.equal((await worker.fetch(createRequest('/api/staff/physical-intakes/query', {
            method: 'POST', cookie: staffCookie, body: { reminder: 'bogus' }
        }), environment)).status, 400);
    });
});

test('student tracking responses expose only Turkish missing-document list + code + deadline without leaking staff data', async () => {
    const { environment, database } = createEnvironment();
    const staffCookie = await seedStaff(environment, database, { displayName: 'GIZLI-PERSONEL-ADI' });

    const online = await seedOnlineApplication(database, {
        status: 'sent_to_migration',
        phone: '+905559998877',
        referenceNumber: 'ITU-7K9M-4X2P'
    });
    const ownerCookie = await seedOwnerSession(database, online.id);
    const physical = await seedPhysicalIntake(database, {
        status: 'sent_to_migration',
        trackingReference: 'ITU-26-2345678'
    });

    // Existing migration_office_states overlay must keep working alongside missingDocuments.
    await database.prepare(`
        INSERT INTO migration_office_states (
            record_kind, record_id, application_number, state, note, deadline,
            goc_last_query_at, import_id, updated_by_staff_id, updated_at
        ) VALUES
            ('online', ?, '2026-00-0000301', 'missing_documents', 'GIZLI-GOC-NOTU', '2026-12-22', '2026-12-01', 'imp-s1', 'reviewer-1', '2026-12-01T10:00:00.000Z'),
            ('physical', ?, '2026-00-0000302', 'missing_documents', 'GIZLI-GOC-NOTU', '2026-12-24', '2026-12-01', 'imp-s1', 'reviewer-1', '2026-12-01T10:00:00.000Z')
    `).bind(online.id, physical.id).run();

    // Send messages in Arabic (stored case documents stay Turkish!).
    await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: {
            recordKind: 'online',
            recordId: online.id,
            language: 'ar',
            documents: [
                { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' },
                { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }
            ],
            deadline: '2026-12-25'
        }
    }), environment);

    await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: {
            recordKind: 'physical',
            recordId: physical.id,
            language: 'en',
            documents: [{ source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi' }],
            deadline: '2026-12-26'
        }
    }), environment);

    // 1. Online owner session tracking
    const ownerRes = await worker.fetch(createRequest('/api/public/applications/current/tracking', { cookie: ownerCookie }), environment);
    assert.equal(ownerRes.status, 200);
    const ownerPayload = await ownerRes.json();
    assert.equal(ownerPayload.application.migration_missing_documents, true);
    assert.deepEqual(ownerPayload.application.missingDocuments, {
        documents: [
            { label: 'Pasaport ve Vize', code: 'passport', uploadable: true, uploadStatus: 'not_uploaded' },
            { label: 'AKTİF ÖĞRENCİ BELGESİ' }
        ],
        deadline: '2026-12-25',
        uploadableCodes: ['passport']
    });
    assert.doesNotMatch(JSON.stringify(ownerPayload), /GIZLI-PERSONEL-ADI|GIZLI-GOC-NOTU|5559998877|reviewer-1|history/);

    // 2. Online public reference lookup
    const publicOnlineRes = await worker.fetch(createRequest('/api/public/applications/tracking-lookup', {
        method: 'POST', body: { reference_number: 'ITU-7K9M-4X2P' }
    }), environment);
    assert.equal(publicOnlineRes.status, 200);
    const publicOnlinePayload = await publicOnlineRes.json();
    assert.equal(publicOnlinePayload.application.migration_missing_documents, true);
    assert.deepEqual(publicOnlinePayload.application.missingDocuments, {
        documents: [
            { label: 'Pasaport ve Vize', code: 'passport' },
            { label: 'AKTİF ÖĞRENCİ BELGESİ' }
        ],
        deadline: '2026-12-25'
    });
    assert.doesNotMatch(JSON.stringify(publicOnlinePayload), /GIZLI-PERSONEL-ADI|GIZLI-GOC-NOTU|5559998877|reviewer-1|history/);

    // 3. Physical public tracking lookup
    const physicalRes = await worker.fetch(createRequest('/api/public/physical-intakes/tracking-lookup', {
        method: 'POST', body: { tracking_reference: 'ITU-26-2345678' }
    }), environment);
    assert.equal(physicalRes.status, 200);
    const physicalPayload = await physicalRes.json();
    assert.equal(physicalPayload.migration_missing_documents, true);
    assert.deepEqual(physicalPayload.missingDocuments, {
        documents: [{ label: 'Öğrenci belgesi', code: 'student_certificate' }],
        deadline: '2026-12-26'
    });
    assert.doesNotMatch(JSON.stringify(physicalPayload), /GIZLI-PERSONEL-ADI|GIZLI-GOC-NOTU|reviewer-1|history/);

    // After receive, missingDocuments disappears from student tracking.
    await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'physical', recordId: physical.id }
    }), environment);
    const physicalAfterRes = await worker.fetch(createRequest('/api/public/physical-intakes/tracking-lookup', {
        method: 'POST', body: { tracking_reference: 'ITU-26-2345678' }
    }), environment);
    const physicalAfterPayload = await physicalAfterRes.json();
    assert.equal(physicalAfterPayload.missingDocuments, undefined);
});

test('physical GET returns standard requirement list and audit failure rolls back missing-document writes atomically', async () => {
    const { environment, database } = createEnvironment();
    const staffCookie = await seedStaff(environment, database);

    const linkedOnline = await seedOnlineApplication(database, {
        applicationType: 'renewal',
        phone: '+905553334455',
        nationality: 'Kazakistan'
    });
    const physicalLinked = await seedPhysicalIntake(database, {
        applicationType: 'renewal',
        linkedApplicationId: linkedOnline.id
    });
    const physicalUnlinked = await seedPhysicalIntake(database, {
        applicationType: 'initial',
        linkedApplicationId: null
    });

    const linkedGet = await worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=physical&recordId=${physicalLinked.id}`, { cookie: staffCookie }),
        environment
    );
    assert.equal(linkedGet.status, 200);
    const linkedBody = await linkedGet.json();
    assert.equal(linkedBody.record.kind, 'physical');
    assert.equal(linkedBody.suggestedLanguage, 'ru');
    assert.deepEqual(linkedBody.phoneStatus, { ok: true, issue: null });
    assert.ok(linkedBody.requirementDocuments.some((doc) => doc.code === 'uets'));
    assert.ok(linkedBody.requirementDocuments.some((doc) => doc.code === 'passport'));
    assert.equal(linkedBody.requirementDocuments.filter((doc) => doc.code === 'fingerprint').length, 1);

    const unlinkedGet = await worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=physical&recordId=${physicalUnlinked.id}`, { cookie: staffCookie }),
        environment
    );
    assert.equal(unlinkedGet.status, 200);
    const unlinkedBody = await unlinkedGet.json();
    assert.equal(unlinkedBody.suggestedLanguage, 'en');
    assert.deepEqual(unlinkedBody.phoneStatus, { ok: false, issue: 'missing' });
    assert.equal(unlinkedBody.requirementDocuments.some((doc) => doc.code === 'uets'), false);

    // Failed audit insert must roll back case + message creation atomically.
    database.exec(`
        CREATE TRIGGER reject_missing_doc_audit
        BEFORE INSERT ON audit_events
        WHEN NEW.event_type = 'staff.missing_document_message_sent'
        BEGIN
            SELECT RAISE(ABORT, 'audit unavailable');
        END;
    `);
    const failedPost = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: {
            recordKind: 'physical',
            recordId: physicalUnlinked.id,
            language: 'tr',
            documents: [{ source: 'other', label: 'Geri alınmalı' }]
        }
    }), environment);
    assert.equal(failedPost.status, 500);
    assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM missing_document_cases WHERE record_kind = 'physical' AND record_id = ?")
            .bind(physicalUnlinked.id).first().count,
        0
    );
    assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM missing_document_messages WHERE record_kind = 'physical' AND record_id = ?")
            .bind(physicalUnlinked.id).first().count,
        0
    );
});

test('online list, detail, Göç-send guard, tracking, and missing-document endpoints degrade safely before migration 0051', async () => {
    const { environment, database } = createEnvironmentWithoutMissingDocuments();
    const staffCookie = await seedStaff(environment, database);
    const online = await seedOnlineApplication(database, {
        status: 'under_review',
        referenceNumber: 'ITU-9Q4W-8E2R'
    });
    for (const code of [
        'residence_application_form', 'passport', 'residence_card', 'photographs',
        'student_certificate', 'residence_permit_fee', 'address_rental_contract', 'home_utility_bill'
    ]) {
        await seedOnlineUploadedDocument(database, online.id, 'initial', code);
    }
    const ownerCookie = await seedOwnerSession(database, online.id);

    // Online staff list returns degraded false/null badge fields.
    const listRes = await worker.fetch(createRequest('/api/staff/applications/query', {
        method: 'POST', cookie: staffCookie, body: { status: 'all' }
    }), environment);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].missingDocumentOpen, false);
    assert.equal(listBody.items[0].missingDocumentReminder, null);

    // reminder=due returns empty list without failing.
    const dueRes = await worker.fetch(createRequest('/api/staff/applications/query', {
        method: 'POST', cookie: staffCookie, body: { status: 'all', reminder: 'due' }
    }), environment);
    assert.equal(dueRes.status, 200);
    const dueBody = await dueRes.json();
    assert.deepEqual(dueBody.items, []);
    assert.equal(dueBody.pagination.total_items, 0);

    // Record detail and Göç-send transition allow sent_to_migration.
    const detailRes = await worker.fetch(createRequest(`/api/staff/applications/${online.id}`, {
        cookie: staffCookie
    }), environment);
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).allowed_status_transitions.includes('sent_to_migration'), true);

    const statusRes = await worker.fetch(createRequest(`/api/staff/applications/${online.id}/status`, {
        method: 'POST',
        cookie: staffCookie,
        body: { target_status: 'sent_to_migration', expected_updated_at: online.updatedAt }
    }), environment);
    assert.equal(statusRes.status, 200);

    // Tracking endpoints omit missingDocuments cleanly.
    const ownerTrack = await worker.fetch(createRequest('/api/public/applications/current/tracking', {
        cookie: ownerCookie
    }), environment);
    assert.equal(ownerTrack.status, 200);
    assert.equal((await ownerTrack.json()).application.missingDocuments, undefined);

    const publicTrack = await worker.fetch(createRequest('/api/public/applications/tracking-lookup', {
        method: 'POST', body: { reference_number: 'ITU-9Q4W-8E2R' }
    }), environment);
    assert.equal(publicTrack.status, 200);
    const publicTrackBody = await publicTrack.json();
    assert.equal(publicTrackBody.found, true);
    assert.equal(publicTrackBody.application.missingDocuments, undefined);

    // GET missing-documents degrades safely.
    const getMissingRes = await worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${online.id}`, { cookie: staffCookie }),
        environment
    );
    assert.equal(getMissingRes.status, 200);
    const getMissingBody = await getMissingRes.json();
    assert.equal(getMissingBody.openCase, null);
    assert.deepEqual(getMissingBody.history, []);
    assert.deepEqual(getMissingBody.reminder, { dueMark: null, nextMark: null, daysSince: null });

    // POST messages and receive return 503 MISSING_DOCUMENTS_UNAVAILABLE.
    const postMsgRes = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'online', recordId: online.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
    }), environment);
    assert.equal(postMsgRes.status, 503);
    assert.equal((await postMsgRes.json()).error.code, 'MISSING_DOCUMENTS_UNAVAILABLE');

    const postRecvRes = await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'online', recordId: online.id }
    }), environment);
    assert.equal(postRecvRes.status, 503);
    assert.equal((await postRecvRes.json()).error.code, 'MISSING_DOCUMENTS_UNAVAILABLE');
});

test('physical list, detail, Göç-send guard, tracking, and missing-document writes degrade safely before migration 0051', async () => {
    const { environment, database } = createEnvironmentWithoutMissingDocuments();
    const staffCookie = await seedStaff(environment, database);
    const physical = await seedPhysicalIntake(database, {
        status: 'under_review',
        trackingReference: 'ITU-26-7654329'
    });

    // Physical staff list returns degraded false/null badge fields.
    const listRes = await worker.fetch(createRequest('/api/staff/physical-intakes/query', {
        method: 'POST', cookie: staffCookie, body: { status: 'all' }
    }), environment);
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].missingDocumentOpen, false);
    assert.equal(listBody.items[0].missingDocumentReminder, null);

    // reminder=due returns empty list without failing.
    const dueRes = await worker.fetch(createRequest('/api/staff/physical-intakes/query', {
        method: 'POST', cookie: staffCookie, body: { status: 'all', reminder: 'due' }
    }), environment);
    assert.equal(dueRes.status, 200);
    const dueBody = await dueRes.json();
    assert.deepEqual(dueBody.items, []);
    assert.equal(dueBody.pagination.total, 0);

    // Physical detail and Göç-send transition allow sent_to_migration.
    const detailRes = await worker.fetch(createRequest(`/api/staff/physical-intakes/${physical.id}`, {
        cookie: staffCookie
    }), environment);
    assert.equal(detailRes.status, 200);
    assert.equal((await detailRes.json()).allowed_transitions.includes('sent_to_migration'), true);

    const statusRes = await worker.fetch(createRequest(`/api/staff/physical-intakes/${physical.id}/status`, {
        method: 'PATCH',
        cookie: staffCookie,
        body: { lock_version: 1, status: 'sent_to_migration' }
    }), environment);
    assert.equal(statusRes.status, 200);

    // Physical public tracking omits missingDocuments cleanly.
    const trackRes = await worker.fetch(createRequest('/api/public/physical-intakes/tracking-lookup', {
        method: 'POST', body: { tracking_reference: 'ITU-26-7654329' }
    }), environment);
    assert.equal(trackRes.status, 200);
    const trackBody = await trackRes.json();
    assert.equal(trackBody.found, true);
    assert.equal(trackBody.missingDocuments, undefined);

    // POST messages and receive return 503 MISSING_DOCUMENTS_UNAVAILABLE.
    const postMsgRes = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'physical', recordId: physical.id, language: 'tr', documents: [{ source: 'other', label: 'Evrak' }] }
    }), environment);
    assert.equal(postMsgRes.status, 503);
    assert.equal((await postMsgRes.json()).error.code, 'MISSING_DOCUMENTS_UNAVAILABLE');

    const postRecvRes = await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind: 'physical', recordId: physical.id }
    }), environment);
    assert.equal(postRecvRes.status, 503);
    assert.equal((await postRecvRes.json()).error.code, 'MISSING_DOCUMENTS_UNAVAILABLE');
});

