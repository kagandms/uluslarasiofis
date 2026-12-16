import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { hashSessionToken } from '../src/server/auth/sessionToken.js';
import { ApplicationConflictError } from '../src/server/domain/errors.js';
import { createApplicationRepository } from '../src/server/repositories/d1/applicationRepository.js';
import worker from '../src/server/worker.js';
import { deriveAcademicTermFromDate } from '../src/shared/academicTerm.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { withTestApplicationPrivacyNotice, withTestApplicationPrivacyNoticeVersion } from './helpers/application-privacy-notice.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const STAFF_TOKEN = 'reviewer-session-token-000000000000000000';
const OWNER_TOKEN = 'owner-session-token-000000000000000000000';
const MIGRATIONS_URL = new URL('../migrations/', import.meta.url);
const TERM_USED_MESSAGE = 'Bu akademik dönem için başvuru hakkınızı zaten kullandınız.';

const CURRENT_TERM = deriveAcademicTermFromDate(new Date());
const OLD_TERM = '2020-2021-fall';

function migrationFiles() {
    return readdirSync(MIGRATIONS_URL).filter((file) => file.endsWith('.sql')).sort();
}

function createDatabase() {
    const database = new TestD1Database();
    applyAllMigrations(database);
    return database;
}

function createEnvironment() {
    const database = createDatabase();
    return withTestApplicationPrivacyNotice({
        database,
        DB: database,
        APP_ENV: 'test',
        STAFF_SHARED_USERNAME: 'reviewer-1'
    });
}

function createRequest(path, { method = 'GET', body, cookie, origin = 'https://portal.test', ip = '198.51.100.77' } = {}) {
    const headers = new Headers({ 'CF-Connecting-IP': ip });
    if (origin !== null) headers.set('Origin', origin);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (cookie) headers.set('Cookie', cookie);
    return new Request(`https://portal.test${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
}

async function seedStaff(environment) {
    const database = environment.DB;
    database.prepare(`
        INSERT OR IGNORE INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('reviewer-1', 'reviewer-1', 'reviewer-1', 'test-hash', 'Sentetik Görevli', 'reviewer')
    `).run();
    database.prepare(`
        INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, last_seen_at)
        VALUES (?, 'reviewer-1', ?, '2099-01-01T00:00:00.000Z', ?)
    `).bind(crypto.randomUUID(), await hashSessionToken(STAFF_TOKEN), new Date().toISOString()).run();
    return `staff_session=${STAFF_TOKEN}`;
}

async function seedOwnerSession(database, applicationId) {
    database.prepare(`
        INSERT INTO application_sessions (id, application_id, token_hash, expires_at)
        VALUES (?, ?, ?, '2099-01-01T00:00:00.000Z')
    `).bind(crypto.randomUUID(), applicationId, await hashSessionToken(OWNER_TOKEN)).run();
    return `application_session=${OWNER_TOKEN}`;
}

function seedApplication(database, {
    id, studentNumber, status = 'under_review', term = CURRENT_TERM,
    submittedAt = '2026-09-01T10:00:00.000Z', passportNumber = null, dateOfBirth = null
}) {
    const normalized = studentNumber.toUpperCase();
    database.prepare(`
        INSERT OR IGNORE INTO students (id, student_number, normalized_student_number) VALUES (?, ?, ?)
    `).bind(`student-${normalized}`, studentNumber, normalized).run();
    database.prepare(`
        INSERT INTO applications (
            id, student_id, application_type, status, submitted_at, academic_term, first_name, last_name,
            passport_number, date_of_birth, reference_number, is_under_18, address_evidence_type, document_policy_version
        ) VALUES (?, ?, 'initial', ?, ?, ?, 'Sentetik', 'Öğrenci', ?, ?, ?, 0, 'rental_contract', 1)
    `).bind(id, `student-${normalized}`, status, status === 'draft' ? null : submittedAt, term, passportNumber, dateOfBirth,
        `ITU-TEST-${id}`.toUpperCase()).run();
    return id;
}

function seedStaffUserForPhysical(database) {
    database.prepare(`
        INSERT OR IGNORE INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('staff', 'staff', 'staff', 'test-hash', 'Sentetik Personel', 'reviewer')
    `).run();
}

function seedPhysical(database, {
    id, studentNumber, passportNumber = `PASS-${id}`, status = 'under_review', term = CURRENT_TERM,
    submittedAt = '2026-09-01T10:00:00.000Z', deletedAt = null
}) {
    seedStaffUserForPhysical(database);
    database.prepare(`
        INSERT INTO physical_intakes (
            id, student_number, first_name, last_name, passport_number, application_type,
            submitted_at, updated_at, created_by_staff_id, status, academic_term, deleted_at
        ) VALUES (?, ?, 'Sentetik', 'Fiziksel', ?, 'initial', ?, ?, 'staff', ?, ?, ?)
    `).bind(id, studentNumber, passportNumber, submittedAt, submittedAt, status, term, deletedAt).run();
}

function termOf(database, table, id) {
    return database.prepare(`SELECT academic_term FROM ${table} WHERE id = ?`).bind(id).first().academic_term;
}

test('migration 0053 is the 53rd migration and adds the term columns, indexes and CHECK', async () => {
    const files = migrationFiles();
    assert.equal(files.length, 53);
    assert.equal(files.at(-1), '0053_academic_term_entitlement.sql');

    const database = createDatabase();
    for (const table of ['applications', 'physical_intakes']) {
        const columns = (await database.prepare(`PRAGMA table_info(${table})`).all()).results.map((column) => column.name);
        assert.ok(columns.includes('academic_term'), `${table} must have academic_term`);
    }
    const indexes = (await database.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()).results.map((row) => row.name);
    for (const name of [
        'idx_applications_one_active_per_student', 'idx_applications_one_submission_per_student_term',
        'idx_applications_academic_term_status', 'physical_intakes_one_active',
        'physical_intakes_one_per_student_term', 'idx_physical_intakes_academic_term'
    ]) {
        assert.ok(indexes.includes(name), `missing index ${name}`);
    }
    seedApplication(database, { id: 'chk-1', studentNumber: 'CHK-1' });
    assert.throws(() => database.prepare("UPDATE applications SET academic_term = 'bad' WHERE id = 'chk-1'").run(), /CHECK constraint/);
});

test('migration 0053 backfills both tables on Istanbul boundaries (Jan 10/11, Jun 30/Jul 1)', () => {
    const database = new TestD1Database();
    const files = migrationFiles();
    for (const file of files.slice(0, -1)) database.exec(readFileSync(new URL(file, MIGRATIONS_URL), 'utf8'));
    database.prepare(`
        INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('staff', 'staff', 'staff', 'test-hash', 'Sentetik Personel', 'reviewer')
    `).run();

    // Instants are UTC; Istanbul is UTC+3.
    const cases = [
        { key: 'jan10', at: '2027-01-10T20:59:59.000Z', term: '2026-2027-fall' },
        { key: 'jan11', at: '2027-01-10T21:00:00.000Z', term: '2026-2027-spring' },
        { key: 'jun30', at: '2027-06-30T20:59:59.000Z', term: '2026-2027-spring' },
        { key: 'jul01', at: '2027-06-30T21:00:00.000Z', term: '2027-2028-fall' },
        { key: 'dec', at: '2026-12-15T09:00:00.000Z', term: '2026-2027-fall' }
    ];
    for (const entry of cases) {
        database.prepare(`INSERT INTO students (id, student_number, normalized_student_number) VALUES (?, ?, ?)`)
            .bind(`s-${entry.key}`, `BF-${entry.key}`, `BF-${entry.key}`.toUpperCase()).run();
        database.prepare(`
            INSERT INTO applications (id, student_id, application_type, status, submitted_at)
            VALUES (?, ?, 'initial', 'completed', ?)
        `).bind(`a-${entry.key}`, `s-${entry.key}`, entry.at).run();
        database.prepare(`
            INSERT INTO physical_intakes (
                id, student_number, first_name, last_name, passport_number, application_type,
                submitted_at, updated_at, created_by_staff_id, status
            ) VALUES (?, ?, 'Sentetik', 'Fiziksel', ?, 'initial', ?, ?, 'staff', 'under_review')
        `).bind(`p-${entry.key}`, `BF-${entry.key}`, `PASS-${entry.key}`, entry.at, entry.at).run();
    }
    // A draft without submitted_at falls back to created_at; an unparseable physical timestamp stays NULL.
    database.prepare(`INSERT INTO students (id, student_number, normalized_student_number) VALUES ('s-draft', 'BF-DRAFT', 'BF-DRAFT')`).run();
    database.prepare(`
        INSERT INTO applications (id, student_id, application_type, status, created_at)
        VALUES ('a-draft', 's-draft', 'initial', 'draft', '2026-08-01T00:00:00.000Z')
    `).run();
    database.prepare(`
        INSERT INTO physical_intakes (
            id, student_number, first_name, last_name, passport_number, application_type,
            submitted_at, updated_at, created_by_staff_id, status
        ) VALUES ('p-bad', 'BF-BAD', 'Sentetik', 'Fiziksel', 'PASS-BAD', 'initial', 'not-a-date', 'x', 'staff', 'under_review')
    `).run();

    database.exec(readFileSync(new URL(files.at(-1), MIGRATIONS_URL), 'utf8'));

    for (const entry of cases) {
        assert.equal(termOf(database, 'applications', `a-${entry.key}`), entry.term, `application ${entry.key}`);
        assert.equal(termOf(database, 'physical_intakes', `p-${entry.key}`), entry.term, `physical ${entry.key}`);
    }
    assert.equal(termOf(database, 'applications', 'a-draft'), '2026-2027-fall');
    assert.equal(termOf(database, 'physical_intakes', 'p-bad'), null);
});

test('migration_approved no longer blocks a new term but a same-term submission is refused', async () => {
    const environment = createEnvironment();
    const database = environment.DB;
    const repository = createApplicationRepository(database);
    seedApplication(database, { id: 'ma-1', studentNumber: 'MA-1', status: 'migration_approved', term: OLD_TERM });

    // Different term: a new draft is allowed alongside the closed migration_approved application.
    const draft = await repository.createDraft({
        applicationId: 'ma-draft', studentId: 'student-ma-draft', studentNumber: 'MA-1', applicationType: 'initial',
        studentEmail: 'synthetic@example.invalid', studentPhone: '+905551112233', academicTerm: CURRENT_TERM
    });
    assert.equal(draft.status, 'draft');
    assert.equal(draft.academic_term, CURRENT_TERM);
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'ma-1', academicTerm: CURRENT_TERM, excludeApplicationId: 'ma-draft' }), false);

    // The same term as the approved application is consumed.
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'MA-1', academicTerm: OLD_TERM }), true);
    database.prepare("UPDATE applications SET academic_term = ? WHERE id = 'ma-draft'").bind(OLD_TERM).run();
    await assert.rejects(
        repository.submitDraft({ applicationId: 'ma-draft', submittedAt: '2026-09-29T12:00:00.000Z', academicTerm: OLD_TERM, auditEventId: 'audit-ma', requestId: 'req-ma' }),
        (error) => error instanceof ApplicationConflictError && error.code === 'TERM_ENTITLEMENT_USED'
    );
    assert.equal(database.prepare("SELECT status FROM applications WHERE id = 'ma-draft'").first().status, 'draft');
});

test('submitDraft stores the recomputed academic term for a free term', async () => {
    const environment = createEnvironment();
    const repository = createApplicationRepository(environment.DB);
    seedApplication(environment.DB, { id: 'sub-1', studentNumber: 'SUB-1', status: 'draft', term: OLD_TERM });
    const submitted = await repository.submitDraft({
        applicationId: 'sub-1', submittedAt: '2027-02-01T10:00:00.000Z', academicTerm: '2026-2027-spring',
        auditEventId: 'audit-sub', requestId: 'req-sub'
    });
    assert.equal(submitted.status, 'under_review');
    assert.equal(submitted.academic_term, '2026-2027-spring');
});

test('the term entitlement is released by reject, cancel and delete', async () => {
    const environment = createEnvironment();
    const database = environment.DB;
    const repository = createApplicationRepository(database);
    seedApplication(database, { id: 'rel-1', studentNumber: 'REL-1', status: 'under_review' });
    const consumed = () => repository.hasConsumedAcademicTerm({ studentNumber: 'REL-1', academicTerm: CURRENT_TERM });

    assert.equal(await consumed(), true);
    database.prepare("UPDATE applications SET status = 'rejected' WHERE id = 'rel-1'").run();
    assert.equal(await consumed(), false);
    database.prepare("UPDATE applications SET status = 'cancelled' WHERE id = 'rel-1'").run();
    assert.equal(await consumed(), false);
    database.prepare("UPDATE applications SET status = 'completed' WHERE id = 'rel-1'").run();
    assert.equal(await consumed(), true);
    seedStaffUserForPhysical(database);
    database.prepare(`
        INSERT INTO application_deletions (application_id, previous_status, state, deleted_by_staff_id, deleted_at)
        VALUES ('rel-1', 'completed', 'soft_deleted', 'staff', '2026-12-01T00:00:00.000Z')
    `).run();
    assert.equal(await consumed(), false);
});

test('a rejected submission frees the unique term index for a new submission', () => {
    const database = createEnvironment().DB;
    seedApplication(database, { id: 'idx-1', studentNumber: 'IDX-1', status: 'completed' });
    assert.throws(
        () => seedApplication(database, { id: 'idx-2', studentNumber: 'IDX-1', status: 'under_review' }),
        /UNIQUE constraint failed/
    );
    database.prepare("UPDATE applications SET status = 'rejected' WHERE id = 'idx-1'").run();
    seedApplication(database, { id: 'idx-3', studentNumber: 'IDX-1', status: 'under_review' });
    assert.equal(database.prepare("SELECT COUNT(*) AS total FROM applications WHERE student_id = 'student-IDX-1'").first().total, 2);
});

test('open applications still block any new application across terms', async () => {
    const environment = createEnvironment();
    const repository = createApplicationRepository(environment.DB);
    for (const [index, status] of ['under_review', 'sent_to_migration'].entries()) {
        const studentNumber = `OPEN-${index}`;
        seedApplication(environment.DB, { id: `open-${index}`, studentNumber, status, term: OLD_TERM });
        await assert.rejects(
            repository.createDraft({
                applicationId: `open-draft-${index}`, studentId: `s-open-${index}`, studentNumber, applicationType: 'initial',
                studentEmail: 'synthetic@example.invalid', studentPhone: '+905551112233', academicTerm: CURRENT_TERM
            }),
            (error) => error instanceof ApplicationConflictError && error.code === 'APPLICATION_ALREADY_ACTIVE'
        );
    }
});

test('physical records consume the term for online applications and are released on reject', async () => {
    const database = createEnvironment().DB;
    const repository = createApplicationRepository(database);
    seedPhysical(database, { id: 'phys-1', studentNumber: 'XCH-1' });
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'xch-1', academicTerm: CURRENT_TERM }), true);
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'XCH-1', academicTerm: OLD_TERM }), false);
    database.prepare("UPDATE physical_intakes SET status = 'rejected', rejection_reason = 'Sentetik ret nedeni' WHERE id = 'phys-1'").run();
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'XCH-1', academicTerm: CURRENT_TERM }), false);
    seedPhysical(database, { id: 'phys-2', studentNumber: 'XCH-1', deletedAt: '2026-12-01T00:00:00.000Z' });
    assert.equal(await repository.hasConsumedAcademicTerm({ studentNumber: 'XCH-1', academicTerm: CURRENT_TERM }), false);
});

test('physical migration_approved in an older term does not block a new-term physical intake', () => {
    const database = createEnvironment().DB;
    seedPhysical(database, { id: 'pa-old', studentNumber: 'PHY-1', passportNumber: 'PHY-PASS', status: 'migration_approved', term: OLD_TERM });
    seedPhysical(database, { id: 'pa-new', studentNumber: 'PHY-1', passportNumber: 'PHY-PASS', status: 'under_review', term: CURRENT_TERM });
    assert.throws(
        () => seedPhysical(database, { id: 'pa-dup', studentNumber: 'PHY-1', passportNumber: 'PHY-PASS-2', term: CURRENT_TERM }),
        /UNIQUE constraint failed|physical_active_passport_conflict/
    );
    assert.throws(
        () => seedPhysical(database, { id: 'pa-other', studentNumber: 'PHY-2', passportNumber: 'PHY-PASS', term: OLD_TERM }),
        /physical_active_passport_conflict/
    );
});

test('migration_approved applications stay recoverable and trackable; open ones are preferred', async () => {
    const database = createEnvironment().DB;
    const repository = createApplicationRepository(database);
    seedApplication(database, {
        id: 'rec-approved', studentNumber: 'REC-1', status: 'migration_approved', term: OLD_TERM,
        submittedAt: '2026-01-02T10:00:00.000Z'
    });
    assert.equal((await repository.findRecoverableByStudentNumber('REC-1')).status, 'migration_approved');
    assert.equal((await repository.findTrackableByStudentNumber('REC-1')).id, 'rec-approved');
    assert.equal(await repository.findActiveByStudentNumber('REC-1'), null);

    seedApplication(database, { id: 'rec-open', studentNumber: 'REC-1', status: 'under_review', term: CURRENT_TERM });
    assert.equal((await repository.findRecoverableByStudentNumber('REC-1')).id, 'rec-open');
    assert.equal((await repository.findTrackableByStudentNumber('REC-1')).id, 'rec-open');
    assert.equal((await repository.findActiveByStudentNumber('REC-1')).id, 'rec-open');
});

test('passport identity check ignores migration_approved applications from another term', async () => {
    const database = createEnvironment().DB;
    const repository = createApplicationRepository(database);
    seedApplication(database, {
        id: 'pid-old', studentNumber: 'PID-1', status: 'migration_approved', term: OLD_TERM,
        passportNumber: 'PID123', dateOfBirth: '2002-01-01'
    });
    seedApplication(database, { id: 'pid-draft', studentNumber: 'PID-2', status: 'draft', term: CURRENT_TERM, passportNumber: 'PID123', dateOfBirth: '2002-01-01' });
    assert.equal(await repository.hasOtherActiveApplicationForPassportIdentity('PID123', '2002-01-01', 'pid-draft'), false);
    database.prepare("UPDATE applications SET academic_term = ? WHERE id = 'pid-old'").bind(CURRENT_TERM).run();
    assert.equal(await repository.hasOtherActiveApplicationForPassportIdentity('PID123', '2002-01-01', 'pid-draft'), true);
});

test('POST /api/public/applications returns 409 TERM_ENTITLEMENT_USED only for the current term', async () => {
    const environment = createEnvironment();
    const body = withTestApplicationPrivacyNoticeVersion({
        student_number: 'HTTP-1', application_type: 'initial', email: 'synthetic@example.invalid', phone: '+905551112233'
    });
    seedApplication(environment.DB, { id: 'http-approved', studentNumber: 'HTTP-1', status: 'migration_approved', term: CURRENT_TERM });

    const blocked = await worker.fetch(createRequest('/api/public/applications', { method: 'POST', body }), environment);
    assert.equal(blocked.status, 409);
    const error = (await blocked.json()).error;
    assert.equal(error.code, 'TERM_ENTITLEMENT_USED');
    assert.equal(error.message, TERM_USED_MESSAGE);

    environment.DB.prepare("UPDATE applications SET academic_term = ? WHERE id = 'http-approved'").bind(OLD_TERM).run();
    const allowed = await worker.fetch(createRequest('/api/public/applications', { method: 'POST', body }), environment);
    assert.equal(allowed.status, 201);
    const created = environment.DB.prepare("SELECT academic_term FROM applications WHERE status = 'draft'").first();
    assert.equal(created.academic_term, CURRENT_TERM);
});

test('POST /api/public/applications is blocked by a physical intake of the current term', async () => {
    const environment = createEnvironment();
    seedPhysical(environment.DB, { id: 'http-phys', studentNumber: 'HTTP-2' });
    const response = await worker.fetch(createRequest('/api/public/applications', {
        method: 'POST',
        body: withTestApplicationPrivacyNoticeVersion({
            student_number: 'HTTP-2', application_type: 'initial', email: 'synthetic@example.invalid', phone: '+905551112233'
        })
    }), environment);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'TERM_ENTITLEMENT_USED');
});

test('POST /api/public/applications/current/submit returns 409 TERM_ENTITLEMENT_USED when the term is used', async () => {
    const environment = createEnvironment();
    seedApplication(environment.DB, { id: 'sub-approved', studentNumber: 'HTTP-3', status: 'migration_approved', term: CURRENT_TERM });
    seedApplication(environment.DB, { id: 'sub-draft', studentNumber: 'HTTP-3', status: 'draft', term: CURRENT_TERM });
    const cookie = await seedOwnerSession(environment.DB, 'sub-draft');

    const response = await worker.fetch(createRequest('/api/public/applications/current/submit', { method: 'POST', cookie }), environment);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'TERM_ENTITLEMENT_USED');
    assert.equal(environment.DB.prepare("SELECT status FROM applications WHERE id = 'sub-draft'").first().status, 'draft');
});

test('staff query filters by academic_term, returns term_counts newest first, and exposes academic_term on DTOs', async () => {
    const environment = createEnvironment();
    const cookie = await seedStaff(environment);
    seedApplication(environment.DB, { id: 'q-1', studentNumber: 'Q-1', term: '2026-2027-fall' });
    seedApplication(environment.DB, { id: 'q-2', studentNumber: 'Q-2', term: '2026-2027-fall' });
    seedApplication(environment.DB, { id: 'q-3', studentNumber: 'Q-3', term: '2025-2026-spring' });
    seedApplication(environment.DB, { id: 'q-4', studentNumber: 'Q-4', term: '2026-2027-spring', status: 'migration_approved' });
    seedApplication(environment.DB, { id: 'q-draft', studentNumber: 'Q-5', term: '2026-2027-spring', status: 'draft' });
    seedApplication(environment.DB, { id: 'q-deleted', studentNumber: 'Q-6', term: '2025-2026-spring' });
    environment.DB.prepare(`
        INSERT INTO application_deletions (application_id, previous_status, state, deleted_by_staff_id, deleted_at)
        VALUES ('q-deleted', 'under_review', 'soft_deleted', 'reviewer-1', '2026-12-01T00:00:00.000Z')
    `).run();
    const query = async (body) => worker.fetch(createRequest('/api/staff/applications/query', { method: 'POST', cookie, body }), environment);

    const all = await (await query({})).json();
    assert.equal(all.items.length, 4);
    assert.deepEqual(all.term_counts, [
        { academic_term: '2026-2027-spring', count: 1 },
        { academic_term: '2026-2027-fall', count: 2 },
        { academic_term: '2025-2026-spring', count: 1 }
    ]);

    const filtered = await (await query({ academic_term: '2026-2027-fall' })).json();
    assert.deepEqual(filtered.items.map((item) => item.id).sort(), ['q-1', 'q-2']);
    assert.ok(filtered.items.every((item) => item.academic_term === '2026-2027-fall'));
    assert.equal(filtered.pagination.total_items, 2);
    assert.equal(filtered.term_counts.length, 3);

    const explicitAll = await (await query({ academic_term: 'all' })).json();
    assert.equal(explicitAll.items.length, 4);

    for (const invalid of ['2026-2028-fall', 'garbage', 42]) {
        const response = await query({ academic_term: invalid });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }

    const detail = await worker.fetch(createRequest('/api/staff/applications/q-3', { cookie }), environment);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).application.academic_term, '2025-2026-spring');
});

test('staff PATCH can edit academic_term, validates it, and refuses a term the student already used', async () => {
    const environment = createEnvironment();
    const cookie = await seedStaff(environment);
    seedApplication(environment.DB, { id: 'e-1', studentNumber: 'E-1', term: '2026-2027-fall' });
    seedApplication(environment.DB, { id: 'e-2', studentNumber: 'E-1', status: 'migration_approved', term: '2025-2026-spring' });
    const lockVersion = (id) => environment.DB.prepare('SELECT lock_version FROM applications WHERE id = ?').bind(id).first().lock_version;
    const patch = async (id, fields) => worker.fetch(createRequest(`/api/staff/applications/${id}`, {
        method: 'PATCH', cookie, body: { lock_version: lockVersion(id), fields }
    }), environment);

    const invalid = await patch('e-1', { academic_term: '2026-2028-fall' });
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');

    const moved = await patch('e-1', { academic_term: '2026-2027-spring' });
    assert.equal(moved.status, 200);
    const movedBody = await moved.json();
    assert.deepEqual(movedBody.changed_fields, ['academic_term']);
    assert.equal(movedBody.application.academic_term, '2026-2027-spring');
    assert.equal(termOf(environment.DB, 'applications', 'e-1'), '2026-2027-spring');

    // e-2 (same student) moving into e-1's term conflicts with the one-submission-per-term rule.
    const conflict = await patch('e-2', { academic_term: '2026-2027-spring' });
    assert.equal(conflict.status, 409);
    const conflictError = (await conflict.json()).error;
    assert.equal(conflictError.code, 'TERM_ENTITLEMENT_USED');
    assert.equal(termOf(environment.DB, 'applications', 'e-2'), '2025-2026-spring');

    // The raw unique index backs the same rule when the pre-check is bypassed.
    assert.throws(
        () => environment.DB.prepare("UPDATE applications SET academic_term = '2026-2027-spring' WHERE id = 'e-2'").run(),
        /UNIQUE constraint failed: applications\.student_id, applications\.academic_term/
    );

    // A physical intake of the target term blocks the edit as well.
    seedPhysical(environment.DB, { id: 'e-phys', studentNumber: 'E-1', term: '2024-2025-fall' });
    const physicalConflict = await patch('e-2', { academic_term: '2024-2025-fall' });
    assert.equal(physicalConflict.status, 409);
    assert.equal((await physicalConflict.json()).error.code, 'TERM_ENTITLEMENT_USED');
});
