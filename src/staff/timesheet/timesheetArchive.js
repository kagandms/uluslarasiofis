import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';

function uniqueName(fileName, taken) {
    const extensionStart = fileName.lastIndexOf('.');
    const [base, extension] = [fileName.slice(0, extensionStart), fileName.slice(extensionStart)];
    let candidate = fileName;
    // Windows and macOS treat names that differ only in case as the same file.
    for (let copy = 2; taken.has(candidate.normalize('NFC').toLowerCase()); copy += 1) {
        candidate = `${base}-${copy}${extension}`;
    }
    taken.add(candidate.normalize('NFC').toLowerCase());
    return candidate;
}

/**
 * Packs the filled forms into one ZIP archive.
 *
 * @param {string} month Month in YYYY-MM format.
 * @param {Array<{ fileName: string, bytes: Uint8Array }>} files
 * @returns {Promise<{ fileName: string, bytes: Uint8Array }>}
 */
export async function zipTimesheets(month, files) {
    const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
    const taken = new Set();
    for (const { fileName, bytes } of files) {
        await writer.add(uniqueName(fileName, taken), new Uint8ArrayReader(bytes), { extendedTimestamp: false });
    }
    return { fileName: `Puantajlar_${month}.zip`, bytes: await writer.close() };
}
