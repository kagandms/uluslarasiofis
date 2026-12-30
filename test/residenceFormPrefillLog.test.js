import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION } from '../src/config/constants.js';
import { DEFAULT_APPLICATION_PRIVACY_NOTICE } from '../src/server/domain/applicationPrivacyNotice.js';
import { listApplicationDocumentPolicies } from '../src/server/domain/documentPolicy.js';
import { readIstanbulDate } from '../src/shared/age.js';
import {
    MAX_CHANGED_FIELDS_JSON_LENGTH,
    MAX_FIELDS_JSON_LENGTH,
    PREFILL_LOG_FIELD_NAMES,
    sanitizePrefillLog
} from '../src/server/domain/residenceFormPrefillLog.js';
import {
    createResidenceFormPrefillLogRepository,
    hasResidenceFormPrefillLogsTable
} from '../src/server/repositories/d1/residenceFormPrefillLogRepository.js';
import { purgeApplicationById } from '../src/server/routes/staffApplicationDeletionRoutes.js';
import worker from '../src/server/worker.js';
import { buildPrefillLogSummary, mergeResidenceForm } from '../src/public/residenceFormReader.js';
import { submitCurrentApplication } from '../src/public/applicationApi.js';
import { initializeApplicationWizard } from '../src/public/applicationWizard.js';
import { SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';
import { waitFor } from './helpers/wait-for.js';

const PRIVACY_VERSION = DEFAULT_APPLICATION_PRIVACY_NOTICE.version;
const MIGRATIONS_URL = new URL('../migrations/', import.meta.url);

function createEnvironment({ skipLatestMigration = false } = {}) {
    const database = new TestD1Database();
    if (skipLatestMigration) {
        const files = readdirSync(MIGRATIONS_URL)
            .filter((file) => file.endsWith('.sql') && !file.startsWith('0057_'))
            .sort();
        for (const file of files) {
            database.exec(readFileSync(new URL(file, MIGRATIONS_URL), 'utf8'));
        }
    } else {
        applyAllMigrations(database);
    }
    const storedObjects = new Map();
    const bucket = {
        async put(key, body) { storedObjects.set(key, body); return { key }; },
        async head(key) { return storedObjects.has(key) ? { key } : null; },
        async get(key) { return storedObjects.has(key) ? { key, body: new Response(storedObjects.get(key)).body } : null; },
        async delete(key) { storedObjects.delete(key); }
    };
    const environment = {
        DB: database,
        DOCUMENTS: bucket,
        APP_ENV: 'test',
        STAFF_SHARED_USERNAME: 'admin-1'
    };
    return { database, environment, storedObjects };
}

function createRequest(path, { method = 'GET', body, rawBody, cookie, origin = 'https://portal.test', ip = '198.51.100.10' } = {}) {
    const headers = new Headers();
    headers.set('CF-Connecting-IP', ip);
    if (origin !== null) headers.set('Origin', origin);
    if (body !== undefined || rawBody !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    return new Request(`https://portal.test${path}`, {
        method,
        headers,
        body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body))
    });
}

async function seedFinalizedDocument(database, applicationId, applicationType, code) {
    const requirement = database.prepare(`
        SELECT id FROM document_requirements
        WHERE application_type = ? AND code = ? AND is_active = 1
    `).bind(applicationType, code).first();
    assert.ok(requirement, `missing requirement ${code}`);
    const documentRecordId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const fileId = crypto.randomUUID();
    const intentId = crypto.randomUUID();
    const now = new Date().toISOString();
    database.prepare(`
        INSERT INTO document_records (id, application_id, requirement_id, application_type, review_status)
        VALUES (?, ?, ?, ?, 'pending')
    `).bind(documentRecordId, applicationId, requirement.id, applicationType).run();
    database.prepare(`
        INSERT INTO document_revisions (id, document_record_id, revision_number, status, is_current, submitted_by_type)
        VALUES (?, ?, 1, 'submitted', 1, 'student')
    `).bind(revisionId, documentRecordId).run();
    database.prepare(`
        INSERT INTO document_revision_files (
            id, revision_id, page_order, storage_key, original_filename, media_type, byte_size, upload_status, scan_status
        ) VALUES (?, ?, 0, ?, ?, 'application/pdf', 120, 'finalized', 'clean')
    `).bind(fileId, revisionId, `quarantine/${crypto.randomUUID()}`, `${code}.pdf`).run();
    database.prepare(`
        INSERT INTO upload_intents (id, revision_file_id, idempotency_key, expires_at, status, completed_at)
        VALUES (?, ?, ?, ?, 'completed', ?)
    `).bind(intentId, fileId, crypto.randomUUID(), now, now).run();
}

async function makeDraftReadyForSubmit(environment, database, applicationId, applicationType = 'initial') {
    const today = readIstanbulDate();
    const acceptedAt = new Date().toISOString();
    database.prepare(`
        UPDATE applications SET first_name = 'DENİZ', last_name = 'ÖRNEK', passport_number = 'SYN998877',
            nationality = 'Kazakistan', date_of_birth = '2001-05-14', residence_application_date = ?,
            academic_year_start_date = '2025-09-01', is_under_18 = 0,
            address_evidence_type = 'rental_contract', insurance_basis = 'system_verified',
            fingerprint_status = 'registered', fingerprint_code = 'GI2026AB000000999',
            declaration_version = ?, declaration_accepted_at = ?
        WHERE id = ?
    `).bind(today, environment.PUBLIC_DECLARATION_VERSION || 'student-information-accuracy-v1', acceptedAt, applicationId).run();
    database.prepare(`
        INSERT OR IGNORE INTO audit_events (id, event_type, actor_type, application_id, request_id, safe_metadata_json, created_at)
        VALUES (?, 'application.contact_responsibility_accepted', 'student', ?, 'req-test-ready', ?, ?)
    `).bind(
        `${applicationId}:contact-responsibility:${CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION}`,
        applicationId,
        JSON.stringify({ version: CONTACT_RESPONSIBILITY_ACKNOWLEDGEMENT_VERSION }),
        acceptedAt
    ).run();
    const app = database.prepare('SELECT * FROM applications WHERE id = ?').bind(applicationId).first();
    const policies = listApplicationDocumentPolicies(app).filter((policy) => policy.required);
    for (const policy of policies) {
        await seedFinalizedDocument(database, applicationId, applicationType, policy.code);
    }
}

// --- 1. Client helper: buildPrefillLogSummary ----------------------------------------------------------------------

test('buildPrefillLogSummary returns manual empty summary when prefill is absent or unknown', () => {
    assert.deepEqual(buildPrefillLogSummary(null, { first_name: 'SYN' }, 'tr'), {
        source: 'manual',
        filled_fields: [],
        empty_fields: [],
        changed_fields: {}
    });
    assert.deepEqual(buildPrefillLogSummary(undefined, {}, 'en'), {
        source: 'manual',
        filled_fields: [],
        empty_fields: [],
        changed_fields: {}
    });
    assert.deepEqual(buildPrefillLogSummary({ source: 'other', values: {} }, {}, 'tr'), {
        source: 'manual',
        filled_fields: [],
        empty_fields: [],
        changed_fields: {}
    });
});

test('buildPrefillLogSummary classifies filled, empty, and edited fields across all 10 allowlisted fields', () => {
    const { prefill, values } = mergeResidenceForm({
        source: 'photo',
        locale: 'tr',
        fields: {
            student_number: '20260001',
            first_name: 'DENIZ',
            last_name: 'ORNEK',
            passport_number: 'SYN112233',
            nationality_code: 'KZ',
            date_of_birth: '2001-05-14',
            student_email: 'deniz@example.invalid',
            student_phone: null,
            application_type: 'initial',
            fingerprint_code: 'GI2026AB000000111',
            residence_application_date: '2026-09-20'
        }
    });

    const editedValues = {
        ...values,
        first_name: 'DENİZ',
        student_phone: '+905550001122',
        fingerprint_code: 'GI2026AB000000119',
        // Non-allowlisted fields must never appear in the summary
        residence_application_date: '2026-09-21',
        transition_foreign_id: '99123456789'
    };

    const summary = buildPrefillLogSummary(prefill, editedValues, 'tr');
    assert.equal(summary.source, 'photo');
    assert.deepEqual(summary.filled_fields, [
        'student_number',
        'last_name',
        'passport_number',
        'nationality',
        'date_of_birth',
        'student_email',
        'application_type'
    ]);
    assert.deepEqual(summary.empty_fields, ['student_phone']);
    assert.deepEqual(summary.changed_fields, {
        first_name: { from: 'DENIZ', to: 'DENİZ' },
        fingerprint_code: { from: 'GI2026AB000000111', to: 'GI2026AB000000119' }
    });
    const allLoggedNames = [
        ...summary.filled_fields,
        ...summary.empty_fields,
        ...Object.keys(summary.changed_fields)
    ];
    assert.equal(allLoggedNames.length, PREFILL_LOG_FIELD_NAMES.length);
    assert.equal(allLoggedNames.includes('residence_application_date'), false);
    assert.equal(allLoggedNames.includes('transition_foreign_id'), false);
});

test('buildPrefillLogSummary handles nationality locale switch, ISO-only birth date, cleared fingerprint, and unreadable forms', () => {
    const { prefill } = mergeResidenceForm({
        source: 'pdf',
        locale: 'tr',
        fields: {
            student_number: '20260002',
            nationality_code: 'KZ',
            date_of_birth: '2001-05-14',
            fingerprint_code: 'GI2026AB000000222'
        }
    });

    // Step 1/3 server DTO style: date_of_birth is ISO only (no date_of_birth_input), nationality is in EN, fingerprint cleared
    const summary = buildPrefillLogSummary(prefill, {
        student_number: '20260002',
        nationality: 'Kazakhstan',
        date_of_birth: '2001-05-14',
        fingerprint_status: 'not_registered',
        fingerprint_code: null
    }, 'en');

    assert.equal(summary.filled_fields.includes('nationality'), true);
    assert.equal(summary.filled_fields.includes('date_of_birth'), true);
    assert.deepEqual(summary.changed_fields, {
        fingerprint_code: { from: 'GI2026AB000000222', to: '' }
    });

    const unreadable = mergeResidenceForm({ source: 'unreadable', locale: 'tr', fields: null });
    const unreadableSummary = buildPrefillLogSummary(unreadable.prefill, { first_name: 'MANUAL' }, 'tr');
    assert.equal(unreadableSummary.source, 'unreadable');
    assert.deepEqual(unreadableSummary.filled_fields, []);
    assert.deepEqual(unreadableSummary.changed_fields, {});
    assert.equal(unreadableSummary.empty_fields.length, PREFILL_LOG_FIELD_NAMES.length);
});

// --- 2. Server domain sanitizer & bounds ---------------------------------------------------------------------------

test('sanitizePrefillLog rejects invalid payloads and enforces allowlist, disjointness, and control-char stripping', () => {
    assert.equal(sanitizePrefillLog(null), null);
    assert.equal(sanitizePrefillLog([]), null);
    assert.equal(sanitizePrefillLog({ source: 'unknown' }), null);

    // Manual strips any extra noise
    const manual = sanitizePrefillLog({
        source: 'manual',
        filled_fields: ['first_name'],
        changed_fields: { first_name: { from: 'A', to: 'B' } }
    });
    assert.deepEqual(manual, {
        source: 'manual',
        filledFields: [],
        emptyFields: [],
        changedFields: {},
        filledFieldsJson: '[]',
        emptyFieldsJson: '[]',
        changedFieldsJson: '{}'
    });

    const sanitized = sanitizePrefillLog({
        source: 'photo',
        filled_fields: ['first_name', 'first_name', 'passport_number', 'unknown_key', '__proto__'],
        empty_fields: ['passport_number', 'student_phone', 'student_phone', 'evil_field'],
        changed_fields: {
            first_name: { from: '  AL\u0000I  ', to: 'ALİ\n' },
            last_name: { from: 'SAME', to: 'SAME' },
            student_email: { from: '', to: 'typed@example.invalid' },
            injected_field: { from: 'X', to: 'Y' }
        }
    });

    assert.equal(sanitized.source, 'photo');
    assert.deepEqual(sanitized.changedFields, {
        first_name: { from: 'AL I', to: 'ALİ' }
    });
    // first_name moved to changedFields so removed from filledFields; passport_number kept in filledFields so removed from emptyFields
    assert.deepEqual(sanitized.filledFields, ['passport_number']);
    assert.deepEqual(sanitized.emptyFields, ['student_phone']);
});

test('sanitizePrefillLog strictly bounds serialized JSON lengths without breaking UTF-16 surrogates', () => {
    const longEmojiText = 'İ😀'.repeat(300);
    const hugeChanged = Object.fromEntries(PREFILL_LOG_FIELD_NAMES.map((name, index) => [
        name,
        { from: `F${index}_${longEmojiText}`, to: `T${index}_${longEmojiText}` }
    ]));

    const sanitized = sanitizePrefillLog({
        source: 'photo',
        filled_fields: PREFILL_LOG_FIELD_NAMES,
        empty_fields: PREFILL_LOG_FIELD_NAMES,
        changed_fields: hugeChanged
    });

    assert.ok(sanitized.filledFieldsJson.length <= MAX_FIELDS_JSON_LENGTH);
    assert.ok(sanitized.emptyFieldsJson.length <= MAX_FIELDS_JSON_LENGTH);
    assert.ok(sanitized.changedFieldsJson.length <= MAX_CHANGED_FIELDS_JSON_LENGTH);
    assert.doesNotThrow(() => JSON.parse(sanitized.changedFieldsJson));
    assert.equal(/[\uD800-\uDFFF]/.test(
        sanitized.changedFieldsJson.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    ), false, 'must never leave a lone surrogate');

    // Also verify tight custom cap fallback
    const tightlyBounded = sanitizePrefillLog({
        source: 'photo',
        changed_fields: hugeChanged
    }, { maxChangedFieldsJsonLength: 180 });
    assert.ok(tightlyBounded.changedFieldsJson.length <= 180);
    assert.doesNotThrow(() => JSON.parse(tightlyBounded.changedFieldsJson));
});

// --- 3. D1 repository & deletion invariants ------------------------------------------------------------------------

test('repository upserts, preserves real source against manual downgrade, marks submitted, and cascades on delete', async () => {
    const { database } = createEnvironment();
    database.prepare(`
        INSERT INTO students (id, student_number, normalized_student_number)
        VALUES ('stu-1', 'SYN-1001', 'SYN1001')
    `).run();
    database.prepare(`
        INSERT INTO applications (id, student_id, application_type, status, first_name, last_name)
        VALUES ('app-1', 'stu-1', 'initial', 'draft', 'DENİZ', 'ÖRNEK')
    `).run();

    const repo = createResidenceFormPrefillLogRepository(database);
    assert.equal(await hasResidenceFormPrefillLogsTable(database), true);

    // 1. Initial photo draft
    assert.equal(await repo.upsert({
        applicationId: 'app-1',
        prefillLog: {
            source: 'photo',
            filled_fields: ['student_number', 'last_name'],
            empty_fields: ['student_phone'],
            changed_fields: { first_name: { from: 'DENIZ', to: 'DENİZ' } }
        },
        submitted: false,
        now: '2026-10-01T10:00:00.000Z'
    }), true);

    const firstRow = await repo.findByApplicationId('app-1');
    assert.equal(firstRow.source, 'photo');
    assert.equal(firstRow.submitted, 0);
    assert.deepEqual(JSON.parse(firstRow.changed_fields_json), { first_name: { from: 'DENIZ', to: 'DENİZ' } });

    // 2. Attempted downgrade to manual during draft update MUST NOT overwrite photo log
    assert.equal(await repo.upsert({
        applicationId: 'app-1',
        prefillLog: { source: 'manual', filled_fields: [], empty_fields: [], changed_fields: {} },
        submitted: false,
        now: '2026-10-01T10:05:00.000Z'
    }), true);
    const afterManualDraft = await repo.findByApplicationId('app-1');
    assert.equal(afterManualDraft.source, 'photo');
    assert.deepEqual(JSON.parse(afterManualDraft.filled_fields_json), ['student_number', 'last_name']);
    assert.deepEqual(JSON.parse(afterManualDraft.changed_fields_json), { first_name: { from: 'DENIZ', to: 'DENİZ' } });
    assert.equal(afterManualDraft.submitted, 0);

    // 3. Submit from another device with manual log MUST keep photo details and only set submitted = 1
    assert.equal(await repo.markSubmitted({
        applicationId: 'app-1',
        prefillLog: { source: 'manual', filled_fields: [], empty_fields: [], changed_fields: {} },
        now: '2026-10-01T10:10:00.000Z'
    }), true);
    const submittedRow = await repo.findByApplicationId('app-1');
    assert.equal(submittedRow.source, 'photo');
    assert.equal(submittedRow.submitted, 1);
    assert.deepEqual(JSON.parse(submittedRow.changed_fields_json), { first_name: { from: 'DENIZ', to: 'DENİZ' } });
    assert.equal(submittedRow.created_at, '2026-10-01T10:00:00.000Z');
    assert.equal(submittedRow.updated_at, '2026-10-01T10:10:00.000Z');

    // 4. Subsequent draft-flag upsert never flips submitted back to 0
    assert.equal(await repo.upsert({
        applicationId: 'app-1',
        prefillLog: { source: 'photo', filled_fields: ['student_number'], empty_fields: [], changed_fields: {} },
        submitted: false,
        now: '2026-10-01T10:15:00.000Z'
    }), true);
    assert.equal((await repo.findByApplicationId('app-1')).submitted, 1);

    // 5. Foreign key ON DELETE CASCADE cleans up the row
    database.prepare('DELETE FROM applications WHERE id = ?').bind('app-1').run();
    assert.equal(await repo.findByApplicationId('app-1'), null);
});

test('repository upgrades manual row to real form source and fails open when table is missing or DB errors', async () => {
    const { database } = createEnvironment();
    database.prepare("INSERT INTO students (id, student_number, normalized_student_number) VALUES ('stu-2', 'SYN-1002', 'SYN1002')").run();
    database.prepare("INSERT INTO applications (id, student_id, application_type, status) VALUES ('app-2', 'stu-2', 'initial', 'draft')").run();

    const repo = createResidenceFormPrefillLogRepository(database);
    await repo.upsert({
        applicationId: 'app-2',
        prefillLog: { source: 'manual', filled_fields: [], empty_fields: [], changed_fields: {} },
        now: '2026-10-01T09:00:00.000Z'
    });
    assert.equal((await repo.findByApplicationId('app-2')).source, 'manual');

    // Replacing with a PDF form upgrades manual -> pdf
    await repo.upsert({
        applicationId: 'app-2',
        prefillLog: { source: 'pdf', filled_fields: ['first_name'], empty_fields: ['student_phone'], changed_fields: {} },
        now: '2026-10-01T09:05:00.000Z'
    });
    const upgraded = await repo.findByApplicationId('app-2');
    assert.equal(upgraded.source, 'pdf');
    assert.deepEqual(JSON.parse(upgraded.filled_fields_json), ['first_name']);

    // Legacy database without migration 0057 fails open
    const legacy = createEnvironment({ skipLatestMigration: true });
    const legacyRepo = createResidenceFormPrefillLogRepository(legacy.database);
    assert.equal(await hasResidenceFormPrefillLogsTable(legacy.database), false);
    assert.equal(await legacyRepo.upsert({
        applicationId: 'app-legacy',
        prefillLog: { source: 'pdf', filled_fields: ['first_name'], empty_fields: [], changed_fields: {} }
    }), false);
    assert.equal(await legacyRepo.markSubmitted({ applicationId: 'app-legacy' }), false);
    assert.equal(await legacyRepo.findByApplicationId('app-legacy'), null);

    // Broken DB binding fails open
    const brokenRepo = createResidenceFormPrefillLogRepository({
        prepare() { throw new Error('Simulated D1 outage'); }
    });
    assert.equal(await brokenRepo.upsert({
        applicationId: 'app-err',
        prefillLog: { source: 'pdf', filled_fields: [], empty_fields: [], changed_fields: {} }
    }), false);
    assert.equal(await brokenRepo.markSubmitted({ applicationId: 'app-err' }), false);
    assert.equal(await brokenRepo.findByApplicationId('app-err'), null);
});

test('permanent application purge removes residence_form_prefill_logs rows cleanly', async () => {
    const { database, environment } = createEnvironment();
    database.prepare(`
        INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('admin-1', 'admin-1', 'admin-1', 'hash', 'Admin', 'admin')
    `).run();
    database.prepare("INSERT INTO students (id, student_number, normalized_student_number) VALUES ('stu-purge', 'SYN-PURGE', 'SYNPURGE')").run();
    database.prepare("INSERT INTO applications (id, student_id, application_type, status) VALUES ('app-purge', 'stu-purge', 'initial', 'under_review')").run();
    const repo = createResidenceFormPrefillLogRepository(database);
    await repo.upsert({
        applicationId: 'app-purge',
        prefillLog: { source: 'pdf', filled_fields: ['first_name'], empty_fields: [], changed_fields: { last_name: { from: 'A', to: 'B' } } },
        submitted: true
    });
    assert.ok(await repo.findByApplicationId('app-purge'));

    const result = await purgeApplicationById({
        environment,
        applicationId: 'app-purge',
        staff: { id: 'admin-1' },
        requestId: 'req-purge-test'
    });
    assert.equal(result.purged, true);
    assert.equal(database.prepare('SELECT COUNT(*) AS c FROM residence_form_prefill_logs').first().c, 0);
});

// --- 4. Worker route integration + audit privacy + fail-open -------------------------------------------------------

test('application routes record prefill_log on create, update, and submit without leaking personal values to audit_events', async () => {
    const { database, environment } = createEnvironment();
    const prefillAtCreate = {
        source: 'photo',
        filled_fields: ['student_number', 'application_type', 'passport_number'],
        empty_fields: ['student_phone', 'fingerprint_code'],
        changed_fields: {
            first_name: { from: 'DENIZ', to: 'DENİZ' },
            student_email: { from: 'wrong@example.invalid', to: 'deniz.ok@example.invalid' }
        }
    };

    const createRes = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        body: {
            student_number: 'SYN-ROUTE-1',
            application_type: 'initial',
            email: 'deniz.ok@example.invalid',
            phone: '+905550009911',
            privacy_notice_version: PRIVACY_VERSION,
            prefill_log: prefillAtCreate
        }
    }), environment, {});
    assert.equal(createRes.status, 201);
    const cookie = createRes.headers.get('Set-Cookie').split(';')[0];
    const createdBody = await createRes.json();
    const appRow = database.prepare("SELECT id, lock_version FROM applications WHERE student_id = (SELECT id FROM students WHERE student_number = 'SYN-ROUTE-1')").first();

    const logAfterCreate = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(appRow.id).first();
    assert.equal(logAfterCreate.source, 'photo');
    assert.equal(logAfterCreate.submitted, 0);
    assert.deepEqual(JSON.parse(logAfterCreate.changed_fields_json), {
        first_name: { from: 'DENIZ', to: 'DENİZ' },
        student_email: { from: 'wrong@example.invalid', to: 'deniz.ok@example.invalid' }
    });

    // PATCH with prefill_log ONLY (after debounced autosave already flushed fields) must succeed
    const logOnlyRes = await worker.fetch(createRequest('/api/public/applications/current/autosave', {
        method: 'PATCH',
        cookie,
        body: {
            lock_version: createdBody.application.lock_version,
            prefill_log: {
                ...prefillAtCreate,
                changed_fields: {
                    ...prefillAtCreate.changed_fields,
                    fingerprint_code: { from: 'GI2026AB000000100', to: 'GI2026AB000000999' }
                }
            }
        }
    }), environment, {});
    assert.equal(logOnlyRes.status, 200);
    const logAfterPatch = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(appRow.id).first();
    assert.deepEqual(JSON.parse(logAfterPatch.changed_fields_json).fingerprint_code, {
        from: 'GI2026AB000000100',
        to: 'GI2026AB000000999'
    });

    // Prepare application for submit and submit with final prefill_log
    await makeDraftReadyForSubmit(environment, database, appRow.id);
    const submitRes = await worker.fetch(createRequest('/api/public/applications/current/submit', {
        method: 'POST',
        cookie,
        body: {
            prefill_log: {
                source: 'photo',
                filled_fields: ['student_number', 'application_type', 'passport_number'],
                empty_fields: ['student_phone'],
                changed_fields: {
                    first_name: { from: 'DENIZ', to: 'DENİZ' },
                    fingerprint_code: { from: 'GI2026AB000000100', to: 'GI2026AB000000999' }
                }
            }
        }
    }), environment, {});
    assert.equal(submitRes.status, 200);

    const logAfterSubmit = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(appRow.id).first();
    assert.equal(logAfterSubmit.source, 'photo');
    assert.equal(logAfterSubmit.submitted, 1);
    assert.deepEqual(JSON.parse(logAfterSubmit.changed_fields_json), {
        first_name: { from: 'DENIZ', to: 'DENİZ' },
        fingerprint_code: { from: 'GI2026AB000000100', to: 'GI2026AB000000999' }
    });

    // Verify audit_events stays completely free of personal values
    const auditMetadata = database.prepare('SELECT safe_metadata_json FROM audit_events').all().results
        .map((row) => row.safe_metadata_json || '')
        .join('\n');
    for (const secret of ['DENIZ', 'DENİZ', 'wrong@example.invalid', 'deniz.ok@example.invalid', 'GI2026AB000000100', 'GI2026AB000000999', '+905550009911']) {
        assert.equal(auditMetadata.includes(secret), false, `audit_events must not contain ${secret}`);
    }
});

test('empty submit body marks existing prefill log submitted, manual draft defaults to manual, and routes fail open without table', async () => {
    const { database, environment } = createEnvironment();

    // Draft created with pdf prefill, then submitted with empty POST body (no Content-Length)
    const pdfCreate = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        ip: '198.51.100.20',
        body: {
            student_number: 'SYN-EMPTY-SUB',
            application_type: 'initial',
            email: 'pdf@example.invalid',
            phone: '+905550009922',
            privacy_notice_version: PRIVACY_VERSION,
            prefill_log: {
                source: 'pdf',
                filled_fields: ['student_number', 'first_name'],
                empty_fields: ['fingerprint_code'],
                changed_fields: {}
            }
        }
    }), environment, {});
    assert.equal(pdfCreate.status, 201);
    const pdfCookie = pdfCreate.headers.get('Set-Cookie').split(';')[0];
    const pdfApp = database.prepare("SELECT id FROM applications WHERE student_id = (SELECT id FROM students WHERE student_number = 'SYN-EMPTY-SUB')").first();
    await makeDraftReadyForSubmit(environment, database, pdfApp.id);

    const emptySubmitRes = await worker.fetch(createRequest('/api/public/applications/current/submit', {
        method: 'POST',
        ip: '198.51.100.20',
        cookie: pdfCookie
    }), environment, {});
    assert.equal(emptySubmitRes.status, 200);
    const pdfLog = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(pdfApp.id).first();
    assert.equal(pdfLog.source, 'pdf');
    assert.equal(pdfLog.submitted, 1);

    // Draft created without prefill_log defaults to source='manual'
    const manualCreate = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        ip: '198.51.100.21',
        body: {
            student_number: 'SYN-MANUAL-DEF',
            application_type: 'initial',
            email: 'manual@example.invalid',
            phone: '+905550009933',
            privacy_notice_version: PRIVACY_VERSION
        }
    }), environment, {});
    assert.equal(manualCreate.status, 201);
    const manualApp = database.prepare("SELECT id FROM applications WHERE student_id = (SELECT id FROM students WHERE student_number = 'SYN-MANUAL-DEF')").first();
    const manualLog = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(manualApp.id).first();
    assert.equal(manualLog.source, 'manual');
    assert.equal(manualLog.submitted, 0);

    // Draft created with photo prefill, then submitted from another device with source='manual' -> must preserve photo log
    const crossDeviceCreate = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        ip: '198.51.100.23',
        body: {
            student_number: 'SYN-CROSS-DEV',
            application_type: 'initial',
            email: 'cross@example.invalid',
            phone: '+905550009955',
            privacy_notice_version: PRIVACY_VERSION,
            prefill_log: {
                source: 'photo',
                filled_fields: ['student_number'],
                empty_fields: ['student_phone'],
                changed_fields: { first_name: { from: 'ISIK', to: 'IŞIK' } }
            }
        }
    }), environment, {});
    assert.equal(crossDeviceCreate.status, 201);
    const crossCookie = crossDeviceCreate.headers.get('Set-Cookie').split(';')[0];
    const crossApp = database.prepare("SELECT id FROM applications WHERE student_id = (SELECT id FROM students WHERE student_number = 'SYN-CROSS-DEV')").first();
    await makeDraftReadyForSubmit(environment, database, crossApp.id);

    const crossSubmitRes = await worker.fetch(createRequest('/api/public/applications/current/submit', {
        method: 'POST',
        ip: '198.51.100.23',
        cookie: crossCookie,
        body: {
            prefill_log: { source: 'manual', filled_fields: [], empty_fields: [], changed_fields: {} }
        }
    }), environment, {});
    assert.equal(crossSubmitRes.status, 200);
    const crossLog = database.prepare('SELECT * FROM residence_form_prefill_logs WHERE application_id = ?').bind(crossApp.id).first();
    assert.equal(crossLog.source, 'photo');
    assert.equal(crossLog.submitted, 1);
    assert.deepEqual(JSON.parse(crossLog.changed_fields_json), { first_name: { from: 'ISIK', to: 'IŞIK' } });

    // Legacy DB without migration 0057: create, patch, and submit still succeed (fail-open)
    const legacy = createEnvironment({ skipLatestMigration: true });
    const legacyCreate = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        ip: '198.51.100.22',
        body: {
            student_number: 'SYN-LEGACY-1',
            application_type: 'initial',
            email: 'legacy@example.invalid',
            phone: '+905550009944',
            privacy_notice_version: PRIVACY_VERSION,
            prefill_log: {
                source: 'photo',
                filled_fields: ['student_number'],
                empty_fields: [],
                changed_fields: { first_name: { from: 'A', to: 'B' } }
            }
        }
    }), legacy.environment, {});
    assert.equal(legacyCreate.status, 201);
    const legacyCookie = legacyCreate.headers.get('Set-Cookie').split(';')[0];
    const legacyApp = legacy.database.prepare("SELECT id, lock_version FROM applications WHERE student_id = (SELECT id FROM students WHERE student_number = 'SYN-LEGACY-1')").first();
    const legacyPatch = await worker.fetch(createRequest('/api/public/applications/current/autosave', {
        method: 'PATCH',
        ip: '198.51.100.22',
        cookie: legacyCookie,
        body: {
            lock_version: legacyApp.lock_version,
            first_name: 'DENİZ',
            prefill_log: { source: 'photo', filled_fields: [], empty_fields: [], changed_fields: {} }
        }
    }), legacy.environment, {});
    assert.equal(legacyPatch.status, 200);
    await makeDraftReadyForSubmit(legacy.environment, legacy.database, legacyApp.id);
    const legacySubmit = await worker.fetch(createRequest('/api/public/applications/current/submit', {
        method: 'POST',
        ip: '198.51.100.22',
        cookie: legacyCookie,
        body: { prefill_log: { source: 'photo', filled_fields: [], empty_fields: [], changed_fields: {} } }
    }), legacy.environment, {});
    assert.equal(legacySubmit.status, 200);
});

// --- 5. Client API & Wizard telemetry budget -----------------------------------------------------------------------

test('applicationApi.submitCurrentApplication sends optional prefill_log only when provided', async (context) => {
    const fetchMock = context.mock.method(globalThis, 'fetch', async () => new Response(
        JSON.stringify({ application: { status: 'under_review' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
    ));

    await submitCurrentApplication();
    assert.equal(fetchMock.mock.calls[0].arguments[1].body, undefined);

    const log = { source: 'pdf', filled_fields: ['first_name'], empty_fields: [], changed_fields: {} };
    await submitCurrentApplication(log);
    assert.deepEqual(JSON.parse(fetchMock.mock.calls[1].arguments[1].body), { prefill_log: log });
});

test('wizard sends prefill_log on draft create, step save, and submit — never on debounced keystroke autosave', async () => {
    const dom = new JSDOM('<!doctype html><html lang="tr"><body><section></section></body></html>');
    const document = dom.window.document;
    const root = document.querySelector('section');

    const notice = {
        available: true,
        version: 'test-v1',
        content_by_locale: Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Notice ${locale}`]))
    };
    const createPayloads = [];
    const autosavePayloads = [];
    const submitPayloads = [];
    let application = null;

    const api = {
        async readApplicationPrivacyNotice() { return notice; },
        async readCurrentApplication() {
            if (!application) throw Object.assign(new Error('No session'), { code: 'APPLICATION_SESSION_REQUIRED' });
            return structuredClone(application);
        },
        async createApplicationDraft(payload) {
            createPayloads.push(structuredClone(payload));
            application = {
                id: 'wiz-app-1',
                lock_version: 1,
                status: 'draft',
                student_number: payload.student_number,
                application_type: payload.application_type,
                student_email: payload.email,
                student_phone: payload.phone,
                contact_acknowledgement: { current_version: 'c1', accepted_current: false },
                declaration: { current_version: 'd1', content_key: 'studentInformationAcknowledgement', accepted_current: false }
            };
            return structuredClone(application);
        },
        async acceptCurrentContactAcknowledgement() {
            application.lock_version += 1;
            application.contact_acknowledgement.accepted_current = true;
            return structuredClone(application);
        },
        async autosaveCurrentApplication(payload) {
            autosavePayloads.push(structuredClone(payload));
            const { prefill_log: _ignored, lock_version: _v, ...fields } = payload;
            Object.assign(application, fields, { lock_version: application.lock_version + 1 });
            return structuredClone(application);
        },
        async acceptCurrentApplicationDeclaration() {
            application.declaration.accepted_current = true;
            return structuredClone(application);
        },
        async submitCurrentApplication(prefillLog) {
            submitPayloads.push(prefillLog === undefined ? undefined : structuredClone(prefillLog));
            application.status = 'under_review';
            return structuredClone(application);
        },
        async readCurrentStudentDocumentRequirements() {
            return { requirements: [] };
        }
    };

    const state = await initializeApplicationWizard(root, api, { skipResidenceFormIntake: true });
    // Simulate a form prefill already completed in state
    const merged = mergeResidenceForm({
        source: 'photo',
        locale: 'tr',
        fields: {
            student_number: '20269001',
            first_name: 'DENIZ',
            last_name: 'ORNEK',
            passport_number: 'SYN9001',
            nationality_code: 'KZ',
            date_of_birth: '2001-05-14',
            student_email: 'wiz@example.invalid',
            student_phone: '+905550001234',
            application_type: 'initial',
            fingerprint_code: 'GI2026AB000000333'
        }
    });
    state.residenceForm = { prefill: merged.prefill, files: null };
    state.formValues = merged.values;

    // Fill visible Step 0 inputs with an edited first_name
    root.querySelector('[name="student_number"]').value = '20269001';
    root.querySelector('[name="first_name"]').value = 'DENİZ';
    root.querySelector('[name="last_name"]').value = 'ORNEK';
    root.querySelector('[name="passport_number"]').value = 'SYN9001';
    root.querySelector('[name="nationality"]').value = 'Kazakistan';
    root.querySelector('[name="date_of_birth"]').value = '14.05.2001';
    root.querySelector('[name="application_type"]').value = 'initial';
    root.querySelector('[name="student_email"]').value = 'wiz@example.invalid';
    root.querySelector('[data-phone-visible]').value = '+905550001234';
    root.querySelector('[data-phone-visible]').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    root.querySelector('[name="contact_acknowledgement_accepted"]').checked = true;
    root.querySelector('[name="contact_acknowledgement_accepted"]').dispatchEvent(new dom.window.Event('change', { bubbles: true }));

    // Step 0 Continue -> createApplicationDraft receives prefill_log; follow-up identity autosave does NOT duplicate prefill_log
    root.querySelector('#application-step-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor('step 1', () => state.step === 1);

    assert.equal(createPayloads.length, 1);
    assert.equal(createPayloads[0].prefill_log.source, 'photo');
    assert.deepEqual(createPayloads[0].prefill_log.changed_fields, {
        first_name: { from: 'DENIZ', to: 'DENİZ' }
    });
    assert.equal(autosavePayloads.length, 1);
    assert.equal(autosavePayloads[0].prefill_log, undefined, 'post-create identity flush must not resend identical prefill_log');

    // Simulate editing fingerprint_code on Step 1 and triggering a debounced autosave flush directly
    const fpInput = root.querySelector('[name="fingerprint_code"]');
    assert.ok(fpInput);
    fpInput.value = 'GI2026AB000000777';
    fpInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await state.autosave.flush();

    assert.equal(autosavePayloads.length, 2);
    assert.equal(autosavePayloads[1].fingerprint_code, 'GI2026AB000000777');
    assert.equal(autosavePayloads[1].prefill_log, undefined, 'debounced keystroke autosave must never send prefill_log');

    // Now click Continue on Step 1 (even though field was already flushed by debounced autosave!)
    // Fill required Step 1 radio answers first
    const addrInput = root.querySelector('[name="address_evidence_type"][value="rental_contract"]');
    if (addrInput) {
        addrInput.checked = true;
        addrInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    }
    root.querySelectorAll('fieldset[data-question-name]').forEach((fieldset) => {
        const firstRadio = fieldset.querySelector('input[type="radio"]');
        if (firstRadio && !fieldset.querySelector('input[type="radio"]:checked')) {
            firstRadio.checked = true;
            firstRadio.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        }
    });
    root.querySelector('#application-step-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor('step 2', () => state.step === 2);

    const stepSaveWithLog = autosavePayloads.find((payload) => payload.prefill_log !== undefined);
    assert.ok(stepSaveWithLog, 'Step 1 Continue must sync updated prefill_log');
    assert.deepEqual(stepSaveWithLog.prefill_log.changed_fields, {
        first_name: { from: 'DENIZ', to: 'DENİZ' },
        fingerprint_code: { from: 'GI2026AB000000333', to: 'GI2026AB000000777' }
    });

    // Advance to Review step and submit
    root.querySelector('#application-step-form')?.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    // Documents step uses a button or form; advance to step 3 via go-step or submit button
    state.step = 3;
    const declTrigger = document.createElement('button');
    declTrigger.dataset.action = 'go-step';
    declTrigger.dataset.step = '3';
    root.append(declTrigger);
    declTrigger.click();
    await waitFor('declaration checkbox', () => Boolean(root.querySelector('[name="declaration_accepted"]')));
    const decl = root.querySelector('[name="declaration_accepted"]');
    decl.checked = true;
    decl.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    root.querySelector('[data-action="submit-application"]').click();
    await waitFor('submitted', () => submitPayloads.length === 1);

    assert.equal(submitPayloads[0].source, 'photo');
    assert.deepEqual(submitPayloads[0].changed_fields, {
        first_name: { from: 'DENIZ', to: 'DENİZ' },
        fingerprint_code: { from: 'GI2026AB000000333', to: 'GI2026AB000000777' }
    });

    dom.window.close();
});
