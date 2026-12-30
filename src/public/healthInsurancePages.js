/** Number of pages of the uploaded health insurance, for a hint on the last step. It never blocks anything. */

import { HEALTH_INSURANCE_CODE } from '../shared/residenceFormCheck.js';
import { readBulkDocumentFileText } from './bulkDocumentText.js';
import { downloadCurrentDocument, runWithinTimeLimit } from './residenceFormUpload.js';

/**
 * @param {object} options
 * @param {() => Promise<object>} [options.loadPdfJs] PDF.js loader override.
 * @param {() => string|null} options.readRevision Key of the usable revision on the server; null without one.
 * @param {() => void} options.onChange Called when a count became known.
 */
export function createHealthInsurancePages({ loadPdfJs, readRevision, onChange }) {
    /** One read per revision: { key, count }; the count stays null while it is unknown and when it cannot be read. */
    let known = null;

    async function read(key, file) {
        const current = { key, count: null };
        known = current;
        try {
            current.count = await runWithinTimeLimit(async (signal) => {
                const document = file ?? await downloadCurrentDocument(HEALTH_INSURANCE_CODE, signal);
                if (document.type.startsWith('image/')) return 1;
                return (await readBulkDocumentFileText(document, { loadPdfJs, maxPages: 1 })).pageCount || null;
            });
        } catch {
            // Without the count there is nothing to say.
        }
        if (known === current && current.count !== null) onChange();
    }

    return {
        /** Reads a revision that is not known yet, for example after a reload. */
        sync() {
            const key = readRevision();
            if (key !== null && known?.key !== key) void read(key);
        },
        /** The file that was just stored needs no download. */
        remember(file) {
            const key = readRevision();
            if (key !== null) void read(key, file);
        },
        /** @returns {number|null} */
        readCount() {
            const key = readRevision();
            return key !== null && known?.key === key ? known.count : null;
        }
    };
}
