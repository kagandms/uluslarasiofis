/**
 * D1 Database automated snapshot backup service for R2 bucket storage.
 * Streams all user tables into one gzip-compressed JSON snapshot, so memory use does not grow with the database.
 */

/** Rows per read. D1 rejects a query whose result exceeds 50 MB, so a table is never read in one query. */
const PAGE_ROWS = 1000;
/** R2 multipart rule: every part except the last has the same size, at least 5 MiB. */
const PART_BYTES = 8 * 1024 * 1024;
const CURSOR_COLUMN = '__backup_rowid';

/** The older `latest.json` holds a full uncompressed snapshot, so the pointer uses its own name and never overwrites it. */
const latestPointerKey = (environmentName) => `backups/${environmentName}/latest-snapshot.json`;

/**
 * Yields the rows of one table in pages.
 * @param {object} database D1 binding.
 * @param {{ name: string, sql: string }} table Table name and its CREATE statement.
 * @returns {AsyncGenerator<Array<object>>}
 */
async function* readTablePages(database, { name, sql }) {
    if (/WITHOUT\s+ROWID\s*;?\s*$/iu.test(sql)) {
        // No rowid to page by. The only such table is a counter with one row per status.
        yield (await database.prepare(`SELECT * FROM "${name}"`).all()).results ?? [];
        return;
    }
    const firstPage = `SELECT rowid AS ${CURSOR_COLUMN}, * FROM "${name}" ORDER BY rowid LIMIT ${PAGE_ROWS}`;
    const nextPage = `SELECT rowid AS ${CURSOR_COLUMN}, * FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE_ROWS}`;
    let cursor = null;
    while (true) {
        const statement = cursor === null ? database.prepare(firstPage) : database.prepare(nextPage).bind(cursor);
        const rows = (await statement.all()).results ?? [];
        if (rows.length) cursor = rows.at(-1)[CURSOR_COLUMN];
        yield rows.map(({ [CURSOR_COLUMN]: _cursor, ...row }) => row);
        if (rows.length < PAGE_ROWS) return;
    }
}

/**
 * Uploads a byte stream to R2 in equal parts. The object appears only after the whole stream has been uploaded.
 * @param {object} storage R2 binding.
 * @param {string} key Object key.
 * @param {ReadableStream<Uint8Array>} stream Bytes to store.
 * @param {object} options R2 HTTP and custom metadata.
 * @returns {Promise<number>} Stored size in bytes.
 */
async function uploadStream(storage, key, stream, options) {
    const upload = await storage.createMultipartUpload(key, options);
    const parts = [];
    let buffer = new Uint8Array(PART_BYTES);
    let filled = 0;
    let sizeBytes = 0;
    try {
        for await (const chunk of stream) {
            let offset = 0;
            while (offset < chunk.length) {
                const length = Math.min(chunk.length - offset, PART_BYTES - filled);
                buffer.set(chunk.subarray(offset, offset + length), filled);
                filled += length;
                offset += length;
                if (filled === PART_BYTES) {
                    parts.push(await upload.uploadPart(parts.length + 1, buffer));
                    sizeBytes += filled;
                    buffer = new Uint8Array(PART_BYTES);
                    filled = 0;
                }
            }
        }
        if (filled) {
            parts.push(await upload.uploadPart(parts.length + 1, buffer.subarray(0, filled)));
            sizeBytes += filled;
        }
        await upload.complete(parts);
        return sizeBytes;
    } catch (error) {
        // Keep the original error; an unfinished upload is not visible as an object either way.
        await upload.abort().catch(() => {});
        throw error;
    }
}

/**
 * Performs a full snapshot of all user tables in D1 and persists it to R2.
 * The snapshot is `{ metadata, tables: { [table]: rows }, stats }` as gzip-compressed JSON. `latest-snapshot.json` is
 * a small pointer to the newest complete snapshot and is written last, so a failed run keeps the previous pointer.
 * @param {object} options
 * @param {object} options.database Cloudflare D1 binding (env.DB).
 * @param {object} options.storage Cloudflare R2 bucket binding (env.DOCUMENTS).
 * @param {string} [options.environmentName] Target environment name ('local' | 'production').
 * @returns {Promise<{success: boolean, backupKey: string, latestKey: string, tableCount: number, stats: Record<string, number>, sizeBytes: number}>}
 */
export async function backupD1ToR2({ database, storage, environmentName = 'production' }) {
    if (!database || typeof database.prepare !== 'function') {
        throw new Error('D1 database binding is required for backup.');
    }
    if (!storage || typeof storage.put !== 'function') {
        throw new Error('R2 storage binding is required for backup.');
    }

    // Discover all user tables excluding SQLite internal and D1 migration metadata
    const tablesQuery = await database.prepare(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_migrations' ORDER BY name ASC"
    ).all();
    const tables = (tablesQuery.results || []).filter(({ name }) => /^[a-zA-Z0-9_]+$/.test(name));

    const createdAt = new Date().toISOString();
    const metadata = { timestamp: createdAt, environment: environmentName, tableCount: tables.length };
    const stats = {};
    const backupKey = `backups/${environmentName}/${createdAt.slice(0, 10)}/d1-backup-${createdAt.replace(/[:.]/g, '-')}.json.gz`;
    const latestKey = latestPointerKey(environmentName);
    const customMetadata = { environment: environmentName, createdAt, tableCount: String(tables.length) };

    const gzip = new CompressionStream('gzip');
    const writer = gzip.writable.getWriter();
    const encoder = new TextEncoder();
    const write = (text) => writer.write(encoder.encode(text));

    const writeSnapshot = async () => {
        try {
            await write(`{"metadata":${JSON.stringify(metadata)},"tables":{`);
            for (const [index, table] of tables.entries()) {
                await write(`${index ? ',' : ''}${JSON.stringify(table.name)}:[`);
                stats[table.name] = 0;
                for await (const rows of readTablePages(database, table)) {
                    if (!rows.length) continue;
                    const separator = stats[table.name] ? ',' : '';
                    await write(separator + rows.map((row) => JSON.stringify(row)).join(','));
                    stats[table.name] += rows.length;
                }
                await write(']');
            }
            await write(`},"stats":${JSON.stringify(stats)}}`);
            await writer.close();
        } catch (error) {
            // Fails the upload too, so a partial snapshot is never completed.
            await writer.abort(error).catch(() => {});
            throw error;
        }
    };

    const [written, uploaded] = await Promise.allSettled([
        writeSnapshot(),
        uploadStream(storage, backupKey, gzip.readable, {
            httpMetadata: { contentType: 'application/gzip' },
            customMetadata
        }).catch(async (error) => {
            // Without a reader the writer would wait forever, for example when the upload could not be started.
            await gzip.readable.cancel(error).catch(() => {});
            throw error;
        })
    ]);
    if (uploaded.status === 'rejected') throw uploaded.reason;
    if (written.status === 'rejected') throw written.reason;
    const sizeBytes = uploaded.value;
    const recordCount = Object.values(stats).reduce((a, b) => a + b, 0);

    await storage.put(latestKey, JSON.stringify({ backupKey, ...metadata, recordCount, sizeBytes }), {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: {
            ...customMetadata,
            recordCount: String(recordCount),
            sizeBytes: String(sizeBytes),
            originalKey: backupKey
        }
    });

    return { success: true, backupKey, latestKey, tableCount: tables.length, stats, sizeBytes };
}

/**
 * Retrieves metadata about the latest backup stored in R2.
 * @param {object} storage R2 bucket binding.
 * @param {string} environmentName Environment name.
 * @returns {Promise<object|null>}
 */
export async function getLatestBackupMetadata(storage, environmentName = 'production') {
    if (!storage || typeof storage.head !== 'function') return null;
    const latestKey = latestPointerKey(environmentName);
    const object = await storage.head(latestKey);
    if (!object) return null;
    return {
        key: latestKey,
        originalKey: object.customMetadata?.originalKey || latestKey,
        createdAt: object.customMetadata?.createdAt || object.uploaded?.toISOString?.(),
        tableCount: object.customMetadata?.tableCount ? Number(object.customMetadata.tableCount) : null,
        recordCount: object.customMetadata?.recordCount ? Number(object.customMetadata.recordCount) : null,
        sizeBytes: Number(object.customMetadata?.sizeBytes ?? object.size)
    };
}

/** A manual backup reads every row of every table, so repeated manual snapshots are skipped inside this window. */
export const MANUAL_BACKUP_MIN_INTERVAL_MS = 3 * 60 * 60 * 1000;

/**
 * Runs a manual backup only when the latest snapshot is older than the minimum interval (or when forced).
 * The scheduled nightly backup calls backupD1ToR2 directly and is not affected.
 * @param {object} options Same as backupD1ToR2 plus minIntervalMs, force and now.
 * @returns {Promise<object>} The new backup result, or { success: true, skipped: true, latest } for a recent snapshot.
 */
export async function backupD1ToR2IfStale({ database, storage, environmentName = 'production',
    minIntervalMs = MANUAL_BACKUP_MIN_INTERVAL_MS, force = false, now = Date.now() }) {
    if (!force) {
        const latest = await getLatestBackupMetadata(storage, environmentName);
        const createdAt = Date.parse(latest?.createdAt || '');
        if (Number.isFinite(createdAt) && now - createdAt >= 0 && now - createdAt < minIntervalMs) {
            return { success: true, skipped: true, reason: 'RECENT_BACKUP', latest };
        }
    }
    return backupD1ToR2({ database, storage, environmentName });
}
