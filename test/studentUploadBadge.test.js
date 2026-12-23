import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import test from 'node:test';
import { createApplicationRepository } from '../src/server/repositories/d1/applicationRepository.js';
import { createStudentNameWithMissingDocBadge } from '../src/staff/application-queue-table.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const SUBMITTED_AT = '2026-12-01T10:00:00.000Z';
const CHANGED_AT = '2026-12-10T10:00:00.000Z';
const query = { statuses: null, pageSize: 25, offset: 0 };

function createDatabase() {
    const database = new TestD1Database();
    applyAllMigrations(database);
    database.prepare("INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role) VALUES ('staff-1', 'test.staff', 'test.staff', 'x', 'Test Staff', 'admin')").run();
    return database;
}

function addApplication(database, id, { status = 'under_review', updatedAt = CHANGED_AT } = {}) {
    database.prepare('INSERT INTO students (id, student_number, normalized_student_number) VALUES (?, ?, ?)').bind(`stu-${id}`, id, id).run();
    database.prepare(`INSERT INTO applications (id, student_id, application_type, status, first_name, last_name, submitted_at, created_at, updated_at, last_activity_at)
        VALUES (?, ?, 'initial', ?, 'Test', ?, ?, ?, ?, ?)`)
        .bind(id, `stu-${id}`, status, id, SUBMITTED_AT, SUBMITTED_AT, updatedAt, updatedAt).run();
}

function addDocument(database, applicationId, requirement, { uploadedAt, reviewStatus = 'pending', by = 'student' }) {
    const recordId = `${applicationId}-${requirement}`;
    database.prepare("INSERT INTO document_records (id, application_id, requirement_id, application_type, review_status) VALUES (?, ?, ?, 'initial', ?)")
        .bind(recordId, applicationId, requirement, reviewStatus).run();
    database.prepare("INSERT INTO document_revisions (id, document_record_id, revision_number, status, is_current, submitted_by_type, uploaded_at) VALUES (?, ?, 1, 'submitted', 1, ?, ?)")
        .bind(`rev-${recordId}`, recordId, by, uploadedAt).run();
    return recordId;
}

function openCase(database, recordId, openedAt) {
    database.prepare(`INSERT INTO missing_document_cases (id, record_kind, record_id, opened_at, opened_by_staff_id, documents_json, last_message_at)
        VALUES (?, 'online', ?, ?, 'staff-1', '[]', ?)`).bind(`case-${recordId}`, recordId, openedAt, openedAt).run();
}

async function readMarks(database) {
    const { items } = await createApplicationRepository(database).queryStaffApplications(query);
    return Object.fromEntries(items.map((item) => [item.id, item.student_document_uploaded_at ?? null]));
}

test('the list marks only unreviewed student uploads made after submission', async () => {
    const database = createDatabase();
    const [passport, certificate] = ['req-initial-passport', 'req-initial-student_certificate'];
    const requirementIds = database.prepare("SELECT id FROM document_requirements WHERE application_type = 'initial'").all().results.map((row) => row.id);
    const second = requirementIds.includes(certificate) ? certificate : requirementIds.find((id) => id !== passport);

    addApplication(database, 'first-upload');
    addDocument(database, 'first-upload', passport, { uploadedAt: '2026-12-01T09:00:00.000Z' });
    addApplication(database, 'reuploaded', { status: 'resubmission_required' });
    const passportRecord = addDocument(database, 'reuploaded', passport, { uploadedAt: '2026-12-09T08:00:00.000Z' });
    const secondRecord = addDocument(database, 'reuploaded', second, { uploadedAt: '2026-12-10T08:00:00.000Z' });
    addApplication(database, 'staff-upload');
    addDocument(database, 'staff-upload', passport, { uploadedAt: '2026-12-09T08:00:00.000Z', by: 'staff' });
    addApplication(database, 'cancelled', { status: 'cancelled' });
    addDocument(database, 'cancelled', passport, { uploadedAt: '2026-12-09T08:00:00.000Z' });

    assert.deepEqual(await readMarks(database), {
        'first-upload': null, reuploaded: '2026-12-10T08:00:00.000Z', 'staff-upload': null, cancelled: null
    });

    const review = (recordId, status) => database.prepare('UPDATE document_records SET review_status = ? WHERE id = ?').bind(status, recordId).run();
    review(secondRecord, 'approved');
    assert.equal((await readMarks(database)).reuploaded, '2026-12-09T08:00:00.000Z', 'stays until every document is reviewed');
    review(passportRecord, 'resubmission_required');
    assert.equal((await readMarks(database)).reuploaded, null);
});

test('after sending to migration only an open missing-documents case keeps the mark', async () => {
    const database = createDatabase();
    addApplication(database, 'sent', { status: 'sent_to_migration' });
    addDocument(database, 'sent', 'req-initial-passport', { uploadedAt: '2026-12-09T08:00:00.000Z' });
    assert.equal((await readMarks(database)).sent, null);

    openCase(database, 'sent', '2026-12-08T08:00:00.000Z');
    assert.equal((await readMarks(database)).sent, '2026-12-09T08:00:00.000Z');

    database.prepare("UPDATE missing_document_cases SET closed_at = ?, closed_by_staff_id = 'staff-1', close_reason = 'received'").bind(CHANGED_AT).run();
    assert.equal((await readMarks(database)).sent, null);
});

test('the page needs at most one query per extra, and none when no row changed since submission', async () => {
    const database = createDatabase();
    addApplication(database, 'untouched', { updatedAt: SUBMITTED_AT });
    const originalPrepare = database.prepare.bind(database);
    let uploadQueries = 0;
    let reasonQueries = 0;
    database.prepare = (sql) => {
        if (sql.includes('AS candidate') && sql.includes('document_revisions')) uploadQueries += 1;
        else if (sql.includes('AS candidate')) reasonQueries += 1;
        return originalPrepare(sql);
    };
    await readMarks(database);
    assert.deepEqual([uploadQueries, reasonQueries], [0, 0]);
    for (const id of ['a', 'b', 'c']) addApplication(database, id);
    await readMarks(database);
    assert.deepEqual([uploadQueries, reasonQueries], [1, 1]);
});

test('the shared name cell shows the upload badge with its date beside the other badges', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    assert.equal(createStudentNameWithMissingDocBadge(document, 'Test Öğrenci', { studentDocumentUploadedAt: null }), 'Test Öğrenci');
    const cell = createStudentNameWithMissingDocBadge(document, 'Test Öğrenci', {
        studentDocumentUploadedAt: '2026-12-10T08:00:00.000Z', missingDocumentOpen: true
    });
    const badge = cell.querySelector('[data-student-upload-badge]');
    assert.equal(badge.textContent, 'Yeni belge yüklendi');
    assert.match(badge.title, /10\.12\.2026 11:00/);
    assert.ok(cell.querySelector('[data-missing-doc-badge="open"]'));
});
