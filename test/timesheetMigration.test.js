import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { TestD1Database } from './helpers/d1-test-binding.js';

const MIGRATIONS_URL = new URL('../migrations/', import.meta.url);
const TARGET = '0055_staff_timesheet_management.sql';
// The statement of the Worker that is live while the migration runs.
const PREVIOUS_WORKER_SAVE = `
    INSERT INTO staff_work_hours (id, staff_key, work_date, minutes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(staff_key, work_date) DO UPDATE SET minutes = excluded.minutes, updated_at = excluded.updated_at`;

function migrateWithRows() {
    const database = new TestD1Database();
    const files = readdirSync(MIGRATIONS_URL).filter((file) => file.endsWith('.sql') && file < TARGET).sort();
    for (const file of files) database.exec(readFileSync(new URL(file, MIGRATIONS_URL), 'utf8'));
    const save = database.prepare(PREVIOUS_WORKER_SAVE);
    save.bind('row-1', 'oguz', '2026-10-01', 450, 'created-1', 'updated-1').run();
    save.bind('row-2', 'asaf', '2026-10-01', 0, 'created-2', 'updated-2').run();
    database.exec(readFileSync(new URL(TARGET, MIGRATIONS_URL), 'utf8'));
    return database;
}

test('migration 0055 keeps every hour record, the index and the row rules', () => {
    const database = migrateWithRows();
    const rows = database.prepare('SELECT * FROM staff_work_hours ORDER BY id').all().results.map((row) => ({ ...row }));
    assert.deepEqual(rows, [
        { id: 'row-1', staff_key: 'oguz', work_date: '2026-10-01', minutes: 450, created_at: 'created-1', updated_at: 'updated-1', source: 'recorded' },
        { id: 'row-2', staff_key: 'asaf', work_date: '2026-10-01', minutes: 0, created_at: 'created-2', updated_at: 'updated-2', source: 'recorded' }
    ]);
    const index = database.prepare("SELECT tbl_name FROM sqlite_master WHERE type='index' AND name='idx_staff_work_hours_date'").first();
    assert.equal(index.tbl_name, 'staff_work_hours');

    const insert = (key, date, minutes, source) => database.prepare(`INSERT INTO staff_work_hours
        (id, staff_key, work_date, minutes, created_at, updated_at, source) VALUES (?, ?, ?, ?, 'now', 'now', ?)`)
        .bind(crypto.randomUUID(), key, date, minutes, source).run();
    insert('new_person', '2026-10-02', 540, 'planned');
    assert.throws(() => insert('asaf', '2026-10-01', 30, 'recorded'), /UNIQUE/);
    assert.throws(() => insert('asaf', '2026-10-03', 15, 'recorded'), /CHECK/);
    assert.throws(() => insert('asaf', '2026-10-03', 1470, 'recorded'), /CHECK/);
    assert.throws(() => insert('asaf', '2026-10-03', 30, 'guessed'), /CHECK/);
});

test('the previous Worker insert and update still work after migration 0055', () => {
    const database = migrateWithRows();
    const save = database.prepare(PREVIOUS_WORKER_SAVE);
    save.bind('row-3', 'eray', '2026-10-02', 300, 'now', 'now').run();
    save.bind('row-4', 'eray', '2026-10-02', 330, 'now', 'later').run();
    const row = database.prepare("SELECT id, minutes, source FROM staff_work_hours WHERE staff_key='eray'").first();
    assert.deepEqual({ ...row }, { id: 'row-3', minutes: 330, source: 'recorded' });
});

test('migration 0055 seeds the known people without personal details and keeps a removed person inactive', () => {
    const database = migrateWithRows();
    const people = database.prepare('SELECT * FROM staff_timesheet_people ORDER BY sort_order').all().results;
    assert.deepEqual(people.map((person) => [person.staff_key, person.active]), [
        ['kagan_samet', 1], ['asaf', 1], ['eyup', 1], ['oguz', 0], ['eray', 1]
    ]);
    assert.ok(people.every((person) => person.full_name === '' && person.department === '' && person.class_year === ''));
    assert.ok(people.every((person) => person.unit === 'Uluslararası Ofis' && Boolean(person.removed_at) === !person.active));
    const settings = database.prepare('SELECT id, head_name, secretary_name FROM staff_timesheet_settings').all().results;
    assert.deepEqual(settings.map((row) => ({ ...row })), [{ id: 1, head_name: '', secretary_name: '' }]);
});
