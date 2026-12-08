import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPhysicalReceiptRepository } from '../src/server/repositories/d1/physical-receipt-repository.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const NOW = '2026-12-08T10:00:00.000Z';

function createDatabase({ withMissingDocumentTables }) {
    const database = new TestD1Database();
    applyAllMigrations(database);
    if (!withMissingDocumentTables) {
        // Simulates code that ships before migration 0051 reaches the database.
        database.exec('DROP TABLE missing_document_messages; DROP TABLE missing_document_cases;');
    }
    database.prepare(`
        INSERT INTO staff_users (id, username, normalized_username, password_hash, display_name, role)
        VALUES ('staff-1', 'staff-one', 'staff-one', 'h', 'Staff', 'reviewer')
    `).run();
    database.prepare(`
        INSERT INTO physical_intakes (
            id, student_number, first_name, last_name, passport_number, application_type,
            submitted_at, updated_at, created_by_staff_id, status
        ) VALUES ('intake-1', '2299990001', 'Demo', 'Öğrenci', 'U1', 'renewal', ?, ?, 'staff-1', 'under_review')
    `).bind(NOW, NOW).run();
    return database;
}

const closeInput = {
    intakeId: 'intake-1', version: 1, now: NOW, staffId: 'staff-1',
    reason: 'Dosya tamamlandı', requestId: 'req-1', isReopening: false
};

test('closing a physical file works before migration 0051 creates the missing-document tables', async () => {
    const database = createDatabase({ withMissingDocumentTables: false });
    const closed = await createPhysicalReceiptRepository(database).closeProcessing(closeInput);
    assert.equal(closed, true);
    const row = database.prepare('SELECT processing_closed_at FROM physical_intakes WHERE id = ?').bind('intake-1').first();
    assert.equal(row.processing_closed_at, NOW);
});

test('closing a physical file still closes its open missing-document case when the table exists', async () => {
    const database = createDatabase({ withMissingDocumentTables: true });
    database.prepare(`
        INSERT INTO missing_document_cases (
            id, record_kind, record_id, opened_at, opened_by_staff_id, documents_json, last_message_at
        ) VALUES ('case-1', 'physical', 'intake-1', ?, 'staff-1', '[]', ?)
    `).bind(NOW, NOW).run();
    const closed = await createPhysicalReceiptRepository(database).closeProcessing(closeInput);
    assert.equal(closed, true);
    const caseRow = database.prepare('SELECT closed_at, close_reason FROM missing_document_cases WHERE id = ?').bind('case-1').first();
    assert.equal(caseRow.closed_at, NOW);
    assert.equal(caseRow.close_reason, 'record_closed');
});
