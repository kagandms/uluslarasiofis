import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { backupD1ToR2, backupD1ToR2IfStale, getLatestBackupMetadata } from '../src/server/services/d1BackupService.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const MIN_PART_BYTES = 5 * 1024 * 1024;

class MockR2Bucket {
    constructor() {
        this.storage = new Map();
    }

    async put(key, value, options = {}) {
        this.storage.set(key, {
            data: value,
            customMetadata: options.customMetadata || {},
            httpMetadata: options.httpMetadata || {},
            size: typeof value === 'string' ? Buffer.byteLength(value) : value.length,
            uploaded: new Date()
        });
        return { key, size: this.storage.get(key).size };
    }

    // Mirrors the R2 rules: nothing is visible before complete(), and all parts except the last share one size of at least 5 MiB.
    async createMultipartUpload(key, options = {}) {
        const uploaded = new Map();
        const bucket = this;
        return {
            async uploadPart(partNumber, value) {
                if (bucket.failUploads) throw new Error('synthetic upload failure');
                uploaded.set(partNumber, Buffer.from(value));
                return { partNumber, etag: `etag-${partNumber}` };
            },
            async complete(parts) {
                const buffers = parts.map((part) => uploaded.get(part.partNumber));
                for (const buffer of buffers.slice(0, -1)) {
                    assert.ok(buffer.length >= MIN_PART_BYTES);
                    assert.equal(buffer.length, buffers[0].length);
                }
                bucket.partCount = buffers.length;
                return bucket.put(key, Buffer.concat(buffers), options);
            },
            async abort() {
                bucket.aborted = true;
            }
        };
    }

    async head(key) {
        const item = this.storage.get(key);
        if (!item) return null;
        return {
            key,
            size: item.size,
            customMetadata: item.customMetadata,
            uploaded: item.uploaded
        };
    }

    async get(key) {
        const item = this.storage.get(key);
        if (!item) return null;
        return {
            key,
            customMetadata: item.customMetadata,
            async text() {
                return typeof item.data === 'string' ? item.data : item.data.toString();
            }
        };
    }
}

async function readSnapshot(storage, key) {
    return JSON.parse(gunzipSync(storage.storage.get(key).data).toString('utf8'));
}

/** Fails like D1 does when one query returns too much data. */
class ResultLimitedDatabase extends TestD1Database {
    constructor(maxRows) {
        super();
        this.maxRows = maxRows;
    }

    prepare(sql) {
        return this.#limit(super.prepare(sql));
    }

    #limit(statement) {
        return {
            bind: (...values) => this.#limit(statement.bind(...values)),
            run: () => statement.run(),
            first: () => statement.first(),
            all: () => {
                const result = statement.all();
                if (result.results.length > this.maxRows) throw new Error('D1_ERROR: query result is too large');
                return result;
            }
        };
    }
}

function insertAuditEvents(database, count, metadata = () => '{}') {
    const insert = database.database.prepare(`INSERT INTO audit_events
        (id, event_type, actor_type, request_id, safe_metadata_json) VALUES (?, 'synthetic.event', 'system', ?, ?)`);
    database.exec('BEGIN');
    for (let index = 0; index < count; index += 1) insert.run(`audit-${index}`, `request-${index}`, metadata(index));
    database.exec('COMMIT');
}

test('backupD1ToR2 captures all user tables into a dated snapshot and a latest pointer in R2', async () => {
    const database = new TestD1Database();
    applyAllMigrations(database);

    // Insert mock data into students and applications
    const studentId = 'student-test-01';
    database.prepare(`INSERT INTO students (id, student_number, normalized_student_number)
        VALUES (?, 'STD-100', 'STD-100')`).bind(studentId).run();
    database.prepare(`INSERT INTO applications (id, student_id, application_type, status)
        VALUES ('app-test-01', ?, 'initial', 'submitted')`).bind(studentId).run();

    const mockStorage = new MockR2Bucket();
    const result = await backupD1ToR2({
        database,
        storage: mockStorage,
        environmentName: 'production'
    });

    assert.equal(result.success, true);
    assert.ok(result.backupKey.startsWith('backups/production/'));
    assert.equal(result.latestKey, 'backups/production/latest-snapshot.json');
    assert.ok(result.tableCount > 5);
    assert.equal(result.stats.students, 1);
    assert.equal(result.stats.applications, 1);
    assert.ok(result.sizeBytes > 100);

    // Verify written data in R2
    const parsed = await readSnapshot(mockStorage, result.backupKey);
    assert.equal(parsed.metadata.environment, 'production');
    assert.equal(parsed.tables.students[0].student_number, 'STD-100');
    assert.equal(parsed.tables.applications[0].id, 'app-test-01');
    assert.equal(parsed.stats.students, 1);
    assert.equal(Object.keys(parsed.tables).length, result.tableCount);
    const pointer = JSON.parse(await (await mockStorage.get(result.latestKey)).text());
    assert.equal(pointer.backupKey, result.backupKey);

    // Verify metadata retrieval
    const metadata = await getLatestBackupMetadata(mockStorage, 'production');
    assert.ok(metadata);
    assert.equal(metadata.key, 'backups/production/latest-snapshot.json');
    assert.ok(metadata.recordCount >= 2);
    assert.equal(metadata.originalKey, result.backupKey);
    assert.equal(metadata.sizeBytes, result.sizeBytes);
});

test('backupD1ToR2 rejects invalid database or storage bindings', async () => {
    await assert.rejects(
        async () => backupD1ToR2({ database: null, storage: new MockR2Bucket() }),
        /D1 database binding is required/
    );
    await assert.rejects(
        async () => backupD1ToR2({ database: new TestD1Database(), storage: null }),
        /R2 storage binding is required/
    );
});

test('a manual backup is skipped inside the minimum interval, runs when stale or forced, and never blocks the direct nightly call', async () => {
    const database = new TestD1Database();
    await applyAllMigrations(database);
    const storage = new MockR2Bucket();
    const first = await backupD1ToR2IfStale({ database, storage, environmentName: 'production', now: Date.parse('2026-11-10T00:00:00Z') });
    assert.equal(first.success, true);
    assert.equal(first.skipped, undefined);
    const createdAt = Date.parse((await getLatestBackupMetadata(storage, 'production')).createdAt);

    const recent = await backupD1ToR2IfStale({ database, storage, environmentName: 'production', now: createdAt + 60 * 60 * 1000 });
    assert.equal(recent.skipped, true);
    assert.equal(recent.reason, 'RECENT_BACKUP');
    const keysAfterSkip = [...storage.storage.keys()].length;

    const forced = await backupD1ToR2IfStale({ database, storage, environmentName: 'production', force: true, now: createdAt + 60 * 60 * 1000 });
    assert.equal(forced.skipped, undefined);
    const stale = await backupD1ToR2IfStale({ database, storage, environmentName: 'production', now: createdAt + 4 * 60 * 60 * 1000 });
    assert.equal(stale.skipped, undefined);
    assert.ok([...storage.storage.keys()].length >= keysAfterSkip);

    const nightly = await backupD1ToR2({ database, storage, environmentName: 'production' });
    assert.equal(nightly.success, true);
});

test('a table larger than one query result is read in pages and can be restored completely', async () => {
    const database = new ResultLimitedDatabase(1000);
    applyAllMigrations(database);
    insertAuditEvents(database, 2500, (index) => JSON.stringify({ note: `ğüşİ-${index}` }));
    // A gap in the middle must not end or repeat a page.
    database.exec("DELETE FROM audit_events WHERE id IN ('audit-999', 'audit-1000', 'audit-1001')");
    const storage = new MockR2Bucket();

    const result = await backupD1ToR2({ database, storage });
    assert.equal(result.stats.audit_events, 2497);
    const snapshot = await readSnapshot(storage, result.backupKey);

    const restored = new TestD1Database();
    applyAllMigrations(restored);
    restored.exec('PRAGMA foreign_keys = OFF; PRAGMA recursive_triggers = OFF;');
    for (const { name } of restored.database.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all()) {
        restored.exec(`DROP TRIGGER "${name}"`);
    }
    for (const [table, rows] of Object.entries(snapshot.tables)) {
        restored.exec(`DELETE FROM "${table}"`);
        for (const row of rows) {
            const columns = Object.keys(row);
            restored.database.prepare(`INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')})
                VALUES (${columns.map(() => '?').join(', ')})`).run(...Object.values(row));
        }
    }
    for (const table of Object.keys(snapshot.tables)) {
        const read = (source) => source.database.prepare(`SELECT * FROM "${table}"`).all().map((row) => JSON.stringify(row)).sort();
        assert.deepEqual(read(restored), read(database), table);
    }
    assert.deepEqual(restored.database.prepare('PRAGMA foreign_key_check').all(), []);
});

test('a snapshot larger than one part is uploaded in equal parts', async () => {
    const database = new TestD1Database();
    applyAllMigrations(database);
    // Random text does not compress well, so the compressed snapshot exceeds one part.
    insertAuditEvents(database, 1500, () => JSON.stringify({ note: randomBytes(9000).toString('base64') }));
    const storage = new MockR2Bucket();
    const result = await backupD1ToR2({ database, storage });
    assert.ok(storage.partCount >= 2);
    assert.equal(result.sizeBytes, storage.storage.get(result.backupKey).size);
    assert.equal((await readSnapshot(storage, result.backupKey)).tables.audit_events.length, 1500);
});

test('a failed backup leaves the previous latest pointer untouched and aborts the upload', async () => {
    const database = new TestD1Database();
    applyAllMigrations(database);
    const storage = new MockR2Bucket();
    await storage.put('backups/production/latest.json', 'older full snapshot');
    const first = await backupD1ToR2({ database, storage });

    const failingRead = new ResultLimitedDatabase(1000);
    applyAllMigrations(failingRead);
    failingRead.maxRows = 0;
    const prepare = failingRead.prepare.bind(failingRead);
    failingRead.prepare = (sql) => (sql.includes('sqlite_master') ? database.prepare(sql) : prepare(sql));
    failingRead.database.exec("INSERT INTO students (id, student_number, normalized_student_number) VALUES ('s', 'S', 'S')");
    await assert.rejects(backupD1ToR2({ database: failingRead, storage }), /too large/);
    assert.equal(storage.aborted, true);

    const notStarted = new MockR2Bucket();
    notStarted.createMultipartUpload = async () => { throw new Error('synthetic start failure'); };
    await assert.rejects(backupD1ToR2({ database, storage: notStarted }), /synthetic start failure/);

    storage.aborted = false;
    storage.failUploads = true;
    await assert.rejects(backupD1ToR2({ database, storage }), /synthetic upload failure/);
    assert.equal(storage.aborted, true);
    assert.equal((await getLatestBackupMetadata(storage)).originalKey, first.backupKey);
    assert.equal(storage.storage.size, 3);
    assert.equal(storage.storage.get('backups/production/latest.json').data, 'older full snapshot');
});
