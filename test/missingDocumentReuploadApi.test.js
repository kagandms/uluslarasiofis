import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateApplicationReference } from '../src/server/auth/applicationAccessCode.js';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { createTrackingReference } from '../src/server/domain/physical-tracking-policy.js';
import { evaluateMissingDocumentUploadEligibility } from '../src/server/domain/resubmissionUploadPolicy.js';
import worker from '../src/server/worker.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const RESUBMISSION_BASE = '/api/public/applications/current/documents';

function createEnvironment(extra = {}) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const objects = new Map();
    const deletedKeys = [];
    const bucket = {
        async head(key) {
            return objects.get(key) ?? null;
        },
        async put(key, body, options = {}) {
            const size = body?.byteLength ?? Buffer.byteLength(String(body));
            objects.set(key, { size, httpMetadata: options.httpMetadata ?? {} });
            return { key };
        },
        async get(key) {
            return objects.get(key) ?? null;
        },
        async delete(key) {
            deletedKeys.push(key);
            objects.delete(key);
        }
    };
    return {
        database,
        objects,
        deletedKeys,
        environment: {
            DB: database,
            DOCUMENTS: bucket,
            APP_ENV: 'production',
            PHYSICAL_INTAKE_MODE: 'on',
            STAFF_SHARED_USERNAME: 'reviewer-1',
            R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
            R2_BUCKET_NAME: 'private-documents',
            R2_ACCESS_KEY_ID: 'test-access-key',
            R2_SECRET_ACCESS_KEY: 'test-secret-key',
            ...extra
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
    token = 'reviewer-reupload-token-00000000000000000',
    role = 'reviewer',
    displayName = 'Ayşe Görevli',
    lastSeenAt = '2099-01-01T00:00:00.000Z'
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
    studentNumber = `261100${String(++seedCounter).padStart(4, '0')}`,
    status = 'under_review',
    applicationType = 'initial',
    firstName = 'Ayşe',
    lastName = 'Yılmaz',
    phone = '+905551112233',
    nationality = 'Türkiye',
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

async function seedOnlineDocument(database, applicationId, applicationType, code, {
    reviewStatus = 'approved',
    revisionStatus = 'approved',
    completedAt = '2026-11-10T09:00:00.000Z'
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
        INSERT INTO document_revisions (id, document_record_id, revision_number, status, is_current, submitted_by_type, uploaded_at)
        VALUES (?, ?, 1, ?, 1, 'student', ?)
    `).bind(revisionId, recordId, revisionStatus, completedAt).run();
    await database.prepare(`
        INSERT INTO document_revision_files (
            id, revision_id, page_order, storage_key, original_filename, media_type, byte_size, upload_status, scan_status, cleanup_status
        ) VALUES (?, ?, 0, ?, ?, 'application/pdf', 100, 'finalized', 'clean', 'none')
    `).bind(fileId, revisionId, `quarantine/${crypto.randomUUID()}`, `${code}.pdf`).run();
    await database.prepare(`
        INSERT INTO upload_intents (id, revision_file_id, idempotency_key, expires_at, status, completed_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z', 'completed', ?)
    `).bind(crypto.randomUUID(), fileId, crypto.randomUUID(), completedAt).run();
    return { recordId, revisionId, fileId };
}

async function seedOwnerSession(database, applicationId, token = `owner-reupload-${crypto.randomUUID().replace(/-/g, '')}`) {
    await database.prepare(`
        INSERT INTO application_sessions (id, application_id, token_hash, expires_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')
    `).bind(crypto.randomUUID(), applicationId, await hashSessionToken(token)).run();
    return `application_session=${token}`;
}

async function openMissingDocumentCase(environment, staffCookie, { recordKind = 'online', recordId, documents, otherText = '', deadline = '2026-12-25' }) {
    const response = await worker.fetch(createRequest('/api/staff/missing-documents/messages', {
        method: 'POST',
        cookie: staffCookie,
        body: { recordKind, recordId, language: 'tr', documents, otherText, deadline }
    }), environment);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
}

async function uploadViaResubmissionPipeline(environment, database, ownerCookie, code, {
    filename = 'yeni-belge.pdf',
    mediaType = 'application/pdf',
    bytes = new Uint8Array([37, 80, 68, 70])
} = {}) {
    const intentRes = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: ownerCookie,
        body: { code, filename, media_type: mediaType, byte_size: bytes.byteLength }
    }), environment);
    assert.equal(intentRes.status, 201, await intentRes.clone().text());
    const { upload } = await intentRes.json();

    const fileRow = database.prepare(`
        SELECT files.id, files.storage_key
        FROM upload_intents AS intents
        JOIN document_revision_files AS files ON files.id = intents.revision_file_id
        WHERE intents.id = ?
    `).bind(upload.intent_id).first();
    assert.ok(fileRow?.storage_key);

    await environment.DOCUMENTS.put(fileRow.storage_key, bytes, {
        httpMetadata: { contentType: mediaType }
    });

    const finalizeRes = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-finalize`, {
        method: 'POST',
        cookie: ownerCookie,
        body: { intent_id: upload.intent_id }
    }), environment);
    return { intentId: upload.intent_id, fileId: fileRow.id, finalizeRes };
}

test('domain policy evaluateMissingDocumentUploadEligibility enforces open case, requirement code, active status, and non-deleted', () => {
    const base = {
        application: { id: 'app-1', status: 'sent_to_migration' },
        isDeleted: false,
        code: 'passport',
        policyIsApplicable: true,
        openMissingDocumentCase: { id: 'case-1', requirementCodes: ['passport', 'student_certificate'] },
        currentRevision: { id: 'rev-1', documentRecordId: 'rec-1', status: 'approved', isCurrent: true, file: { cleanupStatus: 'none' } }
    };

    for (const status of ['under_review', 'resubmission_required', 'sent_to_migration']) {
        assert.deepEqual(
            evaluateMissingDocumentUploadEligibility({ ...base, application: { id: 'app-1', status } }),
            { allowed: true, mode: 'missing_document_case', missingDocumentCaseId: 'case-1' }
        );
    }

    for (const badStatus of ['draft', 'completed', 'cancelled', 'rejected']) {
        assert.deepEqual(
            evaluateMissingDocumentUploadEligibility({ ...base, application: { id: 'app-1', status: badStatus } }),
            { allowed: false, mode: null, missingDocumentCaseId: null }
        );
    }

    assert.deepEqual(evaluateMissingDocumentUploadEligibility({ ...base, isDeleted: true }),
        { allowed: false, mode: null, missingDocumentCaseId: null });
    assert.deepEqual(evaluateMissingDocumentUploadEligibility({ ...base, code: 'residence_permit_fee' }),
        { allowed: false, mode: null, missingDocumentCaseId: null });
    assert.deepEqual(evaluateMissingDocumentUploadEligibility({ ...base, openMissingDocumentCase: null }),
        { allowed: false, mode: null, missingDocumentCaseId: null });
    assert.deepEqual(evaluateMissingDocumentUploadEligibility({ ...base, policyIsApplicable: false }),
        { allowed: false, mode: null, missingDocumentCaseId: null });
});

test('open online missing-document case unlocks upload pipeline across under_review, resubmission_required, and sent_to_migration while keeping case open and status unchanged', async () => {
    for (const status of ['under_review', 'resubmission_required', 'sent_to_migration']) {
        const { environment, database } = createEnvironment();
        const tOpen = '2026-12-09T12:00:00.000Z';
        const tUpload = '2026-12-09T13:05:00.000Z';
        const staffCookie = await seedStaff(environment, database);
        const app = await seedOnlineApplication(database, { status });
        await seedOnlineDocument(database, app.id, 'initial', 'passport', {
            reviewStatus: status === 'sent_to_migration' ? 'approved' : 'pending',
            revisionStatus: status === 'sent_to_migration' ? 'approved' : 'submitted'
        });
        const ownerCookie = await seedOwnerSession(database, app.id);

        const opened = await withFixedDate(tOpen, () => openMissingDocumentCase(environment, staffCookie, {
            recordId: app.id,
            documents: [
                { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' },
                { source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi' },
                { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }
            ],
            otherText: 'Islak imzalı dilekçe',
            deadline: '2026-12-20'
        }));

        // Eligibility returns ONLY the open case requirement codes (never non-case codes or Göç/Diğer).
        const eligRes = await withFixedDate(tUpload, () => worker.fetch(
            createRequest(`${RESUBMISSION_BASE}/resubmission-eligibility`, { cookie: ownerCookie }),
            environment
        ));
        assert.equal(eligRes.status, 200);
        const eligBody = await eligRes.json();
        assert.deepEqual(
            eligBody.documents.map(({ code, mode }) => ({ code, mode })),
            [
                { code: 'passport', mode: 'missing_document_case' },
                { code: 'student_certificate', mode: 'missing_document_case' }
            ]
        );

        // Non-case code rejected with 409.
        const nonCaseRes = await withFixedDate(tUpload, () => worker.fetch(
            createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
                method: 'POST',
                cookie: ownerCookie,
                body: { code: 'photographs', filename: 'photo.pdf', media_type: 'application/pdf', byte_size: 100 }
            }),
            environment
        ));
        assert.equal(nonCaseRes.status, 409);

        // 1) Existing document (passport -> revision 2)
        const { fileId: passportFileId, finalizeRes: passportFinalize } = await withFixedDate(tUpload, () =>
            uploadViaResubmissionPipeline(environment, database, ownerCookie, 'passport', {
                filename: 'gizli-ogrenci-pasaport.pdf'
            })
        );
        assert.equal(passportFinalize.status, 200, await passportFinalize.clone().text());
        assert.deepEqual((await passportFinalize.json()).document, {
            code: 'passport',
            revision_number: 2,
            upload_status: 'finalized',
            scan_status: 'pending'
        });

        // 2) Document without prior document_records row (student_certificate -> revision 1)
        const { finalizeRes: certFinalize } = await withFixedDate(tUpload, () =>
            uploadViaResubmissionPipeline(environment, database, ownerCookie, 'student_certificate', {
                filename: 'ogrenci-belgesi.pdf'
            })
        );
        assert.equal(certFinalize.status, 200, await certFinalize.clone().text());
        assert.deepEqual((await certFinalize.json()).document, {
            code: 'student_certificate',
            revision_number: 1,
            upload_status: 'finalized',
            scan_status: 'pending'
        });

        // Application status MUST stay unchanged (never switched to resubmission_required).
        assert.equal(
            database.prepare('SELECT status FROM applications WHERE id = ?').bind(app.id).first().status,
            status
        );

        // Missing-document case MUST stay open until staff clicks "Evrak teslim alındı".
        const caseRow = database.prepare('SELECT closed_at, close_reason FROM missing_document_cases WHERE id = ?')
            .bind(opened.case.id).first();
        assert.equal(caseRow.closed_at, null);
        assert.equal(caseRow.close_reason, null);

        // Previous passport revision superseded, new revision current, scan jobs enqueued.
        const passportRevs = database.prepare(`
            SELECT revisions.revision_number, revisions.status, revisions.is_current
            FROM document_revisions AS revisions
            JOIN document_records AS records ON records.id = revisions.document_record_id
            JOIN document_requirements AS requirements ON requirements.id = records.requirement_id
            WHERE records.application_id = ? AND requirements.code = 'passport'
            ORDER BY revisions.revision_number
        `).bind(app.id).all().results.map((r) => ({ ...r }));
        assert.deepEqual(passportRevs, [
            { revision_number: 1, status: 'superseded', is_current: 0 },
            { revision_number: 2, status: 'submitted', is_current: 1 }
        ]);
        assert.equal(database.prepare('SELECT COUNT(*) AS count FROM document_scan_jobs').first().count, 2);

        // Audit events recorded with safe metadata only (no filenames or personal data).
        const audits = database.prepare(`
            SELECT event_type, actor_type, application_id, document_record_id, safe_metadata_json
            FROM audit_events
            WHERE application_id = ? AND event_type = 'student.missing_document_uploaded'
            ORDER BY rowid
        `).bind(app.id).all().results;
        assert.equal(audits.length, 2);
        assert.deepEqual(JSON.parse(audits[0].safe_metadata_json), {
            caseId: opened.case.id,
            documentCode: 'passport',
            revisionNumber: 2,
            documentStatus: 'submitted',
            result: 'success'
        });
        assert.doesNotMatch(audits[0].safe_metadata_json, /gizli-ogrenci|Ayşe|Yılmaz|5551112233|quarantine/i);

        // Student tracking payload exposes uploadableCodes and pending_scan -> uploaded transitions.
        const trackPending = await (await worker.fetch(
            createRequest('/api/public/applications/current/tracking', { cookie: ownerCookie }),
            environment
        )).json();
        assert.deepEqual(trackPending.application.missingDocuments.uploadableCodes, ['passport', 'student_certificate']);
        const trackPassportPending = trackPending.application.missingDocuments.documents.find((d) => d.code === 'passport');
        assert.deepEqual(trackPassportPending, {
            label: 'Pasaport ve Vize',
            code: 'passport',
            uploadable: true,
            uploadStatus: 'pending_scan',
            uploadedAt: tUpload
        });
        const trackGoc = trackPending.application.missingDocuments.documents.find((d) => d.label === 'AKTİF ÖĞRENCİ BELGESİ');
        assert.equal(trackGoc.uploadable, undefined);
        const trackOther = trackPending.application.missingDocuments.documents.find((d) => d.label === 'Islak imzalı dilekçe');
        assert.equal(trackOther.uploadable, undefined);

        // Simulate scanner marking passport clean -> student tracking reports uploadStatus: 'uploaded'.
        database.prepare("UPDATE document_revision_files SET scan_status = 'clean' WHERE id = ?")
            .bind(passportFileId).run();
        const trackClean = await (await worker.fetch(
            createRequest('/api/public/applications/current/tracking', { cookie: ownerCookie }),
            environment
        )).json();
        assert.equal(
            trackClean.application.missingDocuments.documents.find((d) => d.code === 'passport').uploadStatus,
            'uploaded'
        );

        // Staff GET /api/staff/missing-documents shows uploadedAt per case code without breaking response shape.
        const staffGet = await (await worker.fetch(
            createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${app.id}`, { cookie: staffCookie }),
            environment
        )).json();
        assert.equal(staffGet.openCase.id, opened.case.id);
        const staffPassport = staffGet.openCase.documents.find((d) => d.code === 'passport');
        assert.equal(staffPassport.uploadedAt, tUpload);
        assert.equal(staffPassport.scanStatus, 'clean');
        const staffGoc = staffGet.openCase.documents.find((d) => d.source === 'goc');
        assert.equal(Object.hasOwn(staffGoc, 'uploadedAt'), false);
    }
});

test('uploads are rejected for closed cases, case closed mid-upload, physical records, deleted/terminal apps, and inapplicable codes', async () => {
    const { environment, database } = createEnvironment();
    const t0 = '2026-12-09T10:00:00.000Z';
    const t1 = '2026-12-09T11:00:00.000Z';
    const staffCookie = await seedStaff(environment, database);

    // 1. Closed case blocks intent & mid-flight finalize rolls back atomically.
    const app1 = await seedOnlineApplication(database, { status: 'under_review' });
    await seedOnlineDocument(database, app1.id, 'initial', 'passport');
    const cookie1 = await seedOwnerSession(database, app1.id);
    await withFixedDate(t0, () => openMissingDocumentCase(environment, staffCookie, {
        recordId: app1.id,
        documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }]
    }));

    // Create intent while open, put object to R2, then staff marks received BEFORE finalize.
    const intentRes = await withFixedDate(t1, () => worker.fetch(
        createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
            method: 'POST',
            cookie: cookie1,
            body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
        }),
        environment
    ));
    assert.equal(intentRes.status, 201);
    const { upload } = await intentRes.json();
    const storageKey = database.prepare(`
        SELECT files.storage_key FROM upload_intents AS intents
        JOIN document_revision_files AS files ON files.id = intents.revision_file_id
        WHERE intents.id = ?
    `).bind(upload.intent_id).first().storage_key;
    await environment.DOCUMENTS.put(storageKey, new Uint8Array([1, 2, 3, 4]), {
        httpMetadata: { contentType: 'application/pdf' }
    });

    // Staff closes case.
    const receiveRes = await worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'online', recordId: app1.id }
    }), environment);
    assert.equal(receiveRes.status, 200);

    // Finalize must fail with 409 and keep revision 1 current.
    const finalizeAfterClose = await withFixedDate(t1, () => worker.fetch(
        createRequest(`${RESUBMISSION_BASE}/resubmission-finalize`, {
            method: 'POST', cookie: cookie1, body: { intent_id: upload.intent_id }
        }),
        environment
    ));
    assert.equal(finalizeAfterClose.status, 409);
    assert.equal(
        database.prepare(`
            SELECT revisions.revision_number FROM document_revisions AS revisions
            JOIN document_records AS records ON records.id = revisions.document_record_id
            WHERE records.application_id = ? AND revisions.is_current = 1
        `).bind(app1.id).first().revision_number,
        1
    );

    // New intent on closed case also rejected with 409.
    const intentAfterClose = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: cookie1,
        body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(intentAfterClose.status, 409);

    // 2. Physical record open case NEVER unlocks upload on linked online app, and physical lookup has no uploadable fields.
    const linkedOnline = await seedOnlineApplication(database, { status: 'under_review' });
    const linkedCookie = await seedOwnerSession(database, linkedOnline.id);
    const physicalId = crypto.randomUUID();
    const physicalRef = createTrackingReference('2026-12-09');
    await database.prepare(`
        INSERT INTO physical_intakes (
            id, student_number, first_name, last_name, passport_number,
            application_type, application_route, linked_application_id,
            submitted_at, updated_at, created_by_staff_id, status,
            tracking_reference, application_date
        ) VALUES (?, ?, 'Kerem', 'Demir', 'P999111', 'initial', 'standard', ?, ?, ?, 'reviewer-1', 'under_review', ?, '2026-12-09')
    `).bind(physicalId, linkedOnline.studentNumber, linkedOnline.id, t0, t0, physicalRef).run();
    await withFixedDate(t0, () => openMissingDocumentCase(environment, staffCookie, {
        recordKind: 'physical',
        recordId: physicalId,
        documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }]
    }));
    const linkedIntent = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: linkedCookie,
        body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(linkedIntent.status, 409);
    const physicalTrack = await (await worker.fetch(createRequest('/api/public/physical-intakes/tracking-lookup', {
        method: 'POST',
        body: { tracking_reference: physicalRef }
    }), environment)).json();
    assert.equal(physicalTrack.missingDocuments.uploadableCodes, undefined);
    assert.equal(physicalTrack.missingDocuments.documents[0].uploadable, undefined);

    // 3. Deleted application cannot upload even if an open case row still exists.
    const deletedApp = await seedOnlineApplication(database, { status: 'under_review' });
    const deletedCookie = await seedOwnerSession(database, deletedApp.id);
    await withFixedDate(t0, () => openMissingDocumentCase(environment, staffCookie, {
        recordId: deletedApp.id,
        documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }]
    }));
    await database.prepare(`
        INSERT INTO application_deletions (application_id, previous_status, state, deleted_by_staff_id, deleted_at)
        VALUES (?, 'under_review', 'soft_deleted', 'reviewer-1', ?)
    `).bind(deletedApp.id, t1).run();
    const deletedIntent = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: deletedCookie,
        body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(deletedIntent.status, 409);
    const deletedTrack = await (await worker.fetch(
        createRequest('/api/public/applications/current/tracking', { cookie: deletedCookie }),
        environment
    )).json();
    assert.equal(deletedTrack.application.missingDocuments, undefined);

    // 4. Terminal / draft status cannot upload even if a stale open case row exists.
    for (const terminalStatus of ['completed', 'cancelled', 'rejected', 'draft']) {
        const termApp = await seedOnlineApplication(database, { status: 'under_review' });
        const termCookie = await seedOwnerSession(database, termApp.id);
        await withFixedDate(t0, () => openMissingDocumentCase(environment, staffCookie, {
            recordId: termApp.id,
            documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }]
        }));
        database.prepare('UPDATE applications SET status = ? WHERE id = ?').bind(terminalStatus, termApp.id).run();
        const res = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
            method: 'POST',
            cookie: termCookie,
            body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
        }), environment);
        assert.equal(res.status, 409, `expected 409 for ${terminalStatus}`);
    }

    // 5. Requirement code inapplicable to this application (uets on initial) is not uploadable and rejected.
    const initialApp = await seedOnlineApplication(database, { status: 'under_review', applicationType: 'initial' });
    const initialCookie = await seedOwnerSession(database, initialApp.id);
    await withFixedDate(t0, () => openMissingDocumentCase(environment, staffCookie, {
        recordId: initialApp.id,
        documents: [{ source: 'requirement', code: 'uets', label: 'UETS belgesi' }]
    }));
    const initialTrack = await (await worker.fetch(
        createRequest('/api/public/applications/current/tracking', { cookie: initialCookie }),
        environment
    )).json();
    assert.equal(initialTrack.application.missingDocuments.uploadableCodes, undefined);
    assert.equal(initialTrack.application.missingDocuments.documents[0].uploadable, undefined);
    const uetsIntent = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: initialCookie,
        body: { code: 'uets', filename: 'uets.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(uetsIntent.status, 409);
});

test('staff GET uploadedAt shows null before upload, timestamp after upload, and resets cleanly on a new case', async () => {
    const { environment, database } = createEnvironment();
    const tOpen1 = '2026-12-08T10:00:00.000Z';
    const tUpload1 = '2026-12-08T11:30:00.000Z';
    const tClose1 = '2026-12-08T12:00:00.000Z';
    const tOpen2 = '2026-12-09T09:00:00.000Z';
    const staffCookie = await seedStaff(environment, database);
    const app = await seedOnlineApplication(database, { status: 'under_review' });
    await seedOnlineDocument(database, app.id, 'initial', 'passport', { completedAt: '2026-11-10T09:00:00.000Z' });
    await seedOnlineDocument(database, app.id, 'initial', 'student_certificate', { completedAt: '2026-11-10T09:00:00.000Z' });
    const ownerCookie = await seedOwnerSession(database, app.id);

    await withFixedDate(tOpen1, () => openMissingDocumentCase(environment, staffCookie, {
        recordId: app.id,
        documents: [
            { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' },
            { source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi' }
        ]
    }));

    // Before upload: both uploadedAt === null.
    const beforeGet = await (await withFixedDate(tOpen1, () => worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${app.id}`, { cookie: staffCookie }),
        environment
    ))).json();
    assert.equal(beforeGet.openCase.documents.find((d) => d.code === 'passport').uploadedAt, null);
    assert.equal(beforeGet.openCase.documents.find((d) => d.code === 'student_certificate').uploadedAt, null);

    // Upload only passport.
    const { finalizeRes } = await withFixedDate(tUpload1, () =>
        uploadViaResubmissionPipeline(environment, database, ownerCookie, 'passport')
    );
    assert.equal(finalizeRes.status, 200);

    const afterGet = await (await withFixedDate(tUpload1, () => worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${app.id}`, { cookie: staffCookie }),
        environment
    ))).json();
    assert.equal(afterGet.openCase.documents.find((d) => d.code === 'passport').uploadedAt, tUpload1);
    assert.equal(afterGet.openCase.documents.find((d) => d.code === 'student_certificate').uploadedAt, null);

    // Close case 1 and open case 2 for passport -> uploadedAt must reset to null for case 2!
    await withFixedDate(tClose1, () => worker.fetch(createRequest('/api/staff/missing-documents/receive', {
        method: 'POST', cookie: staffCookie, body: { recordKind: 'online', recordId: app.id }
    }), environment));
    await withFixedDate(tOpen2, () => openMissingDocumentCase(environment, staffCookie, {
        recordId: app.id,
        documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }]
    }));

    const case2Get = await (await withFixedDate(tOpen2, () => worker.fetch(
        createRequest(`/api/staff/missing-documents?recordKind=online&recordId=${app.id}`, { cookie: staffCookie }),
        environment
    ))).json();
    assert.equal(case2Get.openCase.documents.find((d) => d.code === 'passport').uploadedAt, null);
});

test('schema-readiness: resubmission and owner tracking degrade safely when migration 0051 tables are absent', async () => {
    const { environment, database } = createEnvironment();
    database.exec('DROP TABLE missing_document_messages; DROP TABLE missing_document_cases;');
    const app = await seedOnlineApplication(database, { status: 'under_review' });
    const ownerCookie = await seedOwnerSession(database, app.id);

    const eligRes = await worker.fetch(
        createRequest(`${RESUBMISSION_BASE}/resubmission-eligibility`, { cookie: ownerCookie }),
        environment
    );
    assert.equal(eligRes.status, 200);
    assert.deepEqual((await eligRes.json()).documents, []);

    const intentRes = await worker.fetch(createRequest(`${RESUBMISSION_BASE}/resubmission-upload-intent`, {
        method: 'POST',
        cookie: ownerCookie,
        body: { code: 'passport', filename: 'p.pdf', media_type: 'application/pdf', byte_size: 4 }
    }), environment);
    assert.equal(intentRes.status, 409);

    const trackRes = await worker.fetch(
        createRequest('/api/public/applications/current/tracking', { cookie: ownerCookie }),
        environment
    );
    assert.equal(trackRes.status, 200);
    assert.equal((await trackRes.json()).application.missingDocuments, undefined);
});
