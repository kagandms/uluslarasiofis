import { checkResidenceForm, RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import { readBulkDocumentFileText } from './bulkDocumentText.js';

/**
 * Checks a chosen residence form next to its upload and shows the result on the card. It never delays or blocks the upload.
 * @param {string} code Requirement code.
 * @param {{ file: File|null, noticeKeys?: string[] }} task Upload task that carries the notices.
 * @param {() => void} onNotice Redraws the card.
 * @param {{ loadPdfJs?: () => Promise<object>, now?: Date }} [options] Overrides.
 * @returns {Promise<void>}
 */
export async function attachResidenceFormNotice(code, task, onNotice, { loadPdfJs, now } = {}) {
    if (code !== RESIDENCE_FORM_CODE || !task?.file) return;
    // An image is uploaded as one page; several images are merged into one PDF before this point.
    const facts = task.file.type?.startsWith('image/')
        ? { pageCount: 1 }
        : await readBulkDocumentFileText(task.file, { loadPdfJs, maxPages: 1 });
    task.noticeKeys = checkResidenceForm(facts, now);
    if (task.noticeKeys.length > 0) onNotice();
}
