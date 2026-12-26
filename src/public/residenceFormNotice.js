import { checkHealthInsurancePages, checkResidenceForm, HEALTH_INSURANCE_CODE, RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import { readBulkDocumentFileText } from './bulkDocumentText.js';

const CHECK_TIMEOUT_MS = 8000;
const CHECKS = new Map([[RESIDENCE_FORM_CODE, checkResidenceForm], [HEALTH_INSURANCE_CODE, checkHealthInsurancePages]]);

/** Tells whether a document of this kind is checked while the student uploads it. */
export function hasUploadCheck(code) {
    return CHECKS.has(code);
}

async function readNoticeKeys(code, file, { loadPdfJs, now } = {}) {
    // An image is uploaded as one page; several images are merged into one PDF before this point.
    const facts = file.type?.startsWith('image/')
        ? { pageCount: 1 }
        : await readBulkDocumentFileText(file, { loadPdfJs, maxPages: 1 });
    return CHECKS.get(code)(facts, now);
}

/**
 * Lists what makes a residence form or insurance policy not worth sending again. An unreadable or slow check never stands in the way.
 * @param {string} code Requirement code.
 * @param {File} file Chosen file.
 * @param {{ loadPdfJs?: () => Promise<object>, now?: Date, timeoutMs?: number }} [options] Overrides.
 * @returns {Promise<string[]>} Message keys; empty when the file can be sent as it is.
 */
export async function findUploadProblems(code, file, { timeoutMs = CHECK_TIMEOUT_MS, ...options } = {}) {
    if (!hasUploadCheck(code) || !file) return [];
    let timer;
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve([]), timeoutMs); });
    const keys = await Promise.race([readNoticeKeys(code, file, options).catch(() => []), timeout]);
    clearTimeout(timer);
    // A form that is only close to its deadline is still the right one to send.
    return keys.filter((key) => key !== 'residenceFormNearDeadline');
}

/**
 * Checks a chosen residence form or insurance policy next to its upload and shows the result on the card. It never delays or blocks the upload.
 * @param {string} code Requirement code.
 * @param {{ file: File|null, noticeKeys?: string[] }} task Upload task that carries the notices.
 * @param {() => void} onNotice Redraws the card.
 * @param {{ loadPdfJs?: () => Promise<object>, now?: Date }} [options] Overrides.
 * @returns {Promise<void>}
 */
export async function attachUploadNotice(code, task, onNotice, options = {}) {
    if (!hasUploadCheck(code) || !task?.file) return;
    task.noticeKeys = await readNoticeKeys(code, task.file, options);
    if (task.noticeKeys.length > 0) onNotice();
}
