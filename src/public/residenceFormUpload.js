/** Page state of the residence form in the documents step: which pages are there and what still blocks. */

import { RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import { getResidenceFormPrefillMessages } from './i18n/residence-form-prefill-messages.js';
import { createFormPagesNotice, formatFormPagesText } from './residenceFormPrefill.js';

// A download on a slow phone may take long, but a check that never ends must not keep the student.
const CHECK_TIMEOUT_MS = 45_000;
const REVIEW_RETRY_DELAY_MS = 1000;
/** One failure asks for a retry; after the second one the student goes on without the check. */
const MAX_BLOCKING_FAILURES = 1;
const STATUS_TEXT_KEYS = { checking: 'pagesChecking', 'check-failed': 'pagesCheckFailed', 'file-unreadable': 'pagesFileUnreadable' };

/** Status line of the box while the form is not finished; it takes the place of "uploaded, the office will review it". */
export const FORM_RECEIVED_MESSAGES = Object.freeze({
    tr: Object.freeze({ checking: 'Dosyanız alındı.', incomplete: 'Dosyanız alındı. Formunuz henüz tamam değil.' }),
    en: Object.freeze({ checking: 'We have your file.', incomplete: 'We have your file. Your form isn’t complete yet.' }),
    ru: Object.freeze({ checking: 'Файл получен.', incomplete: 'Файл получен, но форма пока неполная.' }),
    tk: Object.freeze({ checking: 'Faýlyňyz alyndy.', incomplete: 'Faýlyňyz alyndy. Formaňyz entek doly däl.' }),
    ar: Object.freeze({ checking: 'وصل ملفك.', incomplete: 'وصل ملفك. نموذجك غير مكتمل بعد.' })
});

/** The student's own uploaded document; the owner cookie authorizes the request. */
export async function downloadCurrentDocument(code, signal) {
    const response = await fetch(`/api/public/applications/current/documents/${code}/preview`, { credentials: 'same-origin', cache: 'no-store', signal });
    if (!response.ok) throw new Error('The uploaded document could not be downloaded.');
    const blob = await response.blob();
    const type = (response.headers.get('Content-Type') || blob.type).split(';')[0].trim();
    return new File([blob], `${code}.pdf`, { type });
}

const downloadCurrentForm = (signal) => downloadCurrentDocument(RESIDENCE_FORM_CODE, signal);

/** Runs `work` for at most `CHECK_TIMEOUT_MS`; also ends when the work itself does not listen to the signal. */
export async function runWithinTimeLimit(work) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error('The page check took too long.'));
        }, CHECK_TIMEOUT_MS);
    });
    try {
        return await Promise.race([work(controller.signal), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

/** Some phones give a PDF without a media type; the server needs it. */
function withPdfType(file) {
    return !file.type && /\.pdf$/iu.test(file.name) ? new File([file], file.name, { type: 'application/pdf' }) : file;
}

/**
 * @param {object} options
 * @param {Document} options.document
 * @param {() => Promise<object>} [options.loadPdfJs] PDF.js loader override.
 * @param {() => object|null} options.readRequirement The form's requirement row; null outside a draft application.
 * @param {(requirement: object) => boolean} options.isFinalized Whether the server holds a usable revision.
 * @param {() => boolean} options.hasRetryButton Whether the document box, and with it the retry button, is on the screen.
 * @param {() => void} options.onChange Called when a check in the background ended.
 */
export function createResidenceFormUpload({ document, loadPdfJs, readRequirement, isFinalized, hasRetryButton, onChange }) {
    /** Pages of the revision on the server: { key, status, summary, notices, file, failures }. Kept per revision, so it is read once. */
    let pages = null;
    /** What was wrong with the file chosen last. */
    let problem = null;

    /** The revision the page rule applies to. Staff already looked at an approved one. */
    function readCheckedKey() {
        const requirement = readRequirement();
        if (!requirement || !isFinalized(requirement)) return null;
        if (requirement.revision_status === 'approved' || requirement.review_status === 'approved') return null;
        return String(requirement.revision_number);
    }

    function readCurrentPages() {
        const key = readCheckedKey();
        return key !== null && pages?.key === key ? pages : null;
    }

    async function check(key, file = null) {
        const known = pages?.key === key ? pages : null;
        const checked = { key, status: 'checking', summary: null, notices: known?.notices ?? [], file, failures: known?.failures ?? 0 };
        pages = checked;
        let result;
        try {
            result = await runWithinTimeLimit(async (signal) => {
                checked.file ??= await downloadCurrentForm(signal);
                const { inspectResidenceFormFile } = await import('./residenceFormDocument.js');
                return inspectResidenceFormFile(checked.file, { loadPdfJs, signal, isAccepted: true });
            });
        } catch {
            result = { status: 'failed', summary: null };
        }
        // A newer revision or a delete made this answer worthless.
        if (pages !== checked) return;
        checked.summary = result.summary;
        if (result.status === 'ok') checked.status = 'ready';
        else if (result.status === 'encrypted' || result.status === 'corrupt') checked.status = 'file-unreadable';
        else {
            checked.failures += 1;
            checked.status = isGivenUp(checked) ? 'unchecked' : 'check-failed';
            if (checked.status === 'check-failed' && !hasRetryButton()) {
                retryLater(checked);
                return;
            }
        }
        onChange();
    }

    function isGivenUp({ failures }) {
        return failures > MAX_BLOCKING_FAILURES;
    }

    /** The review step has no retry button, so the second try happens there by itself. */
    function retryLater(failed) {
        failed.status = 'checking';
        setTimeout(() => {
            if (pages === failed) void check(failed.key, failed.file);
        }, REVIEW_RETRY_DELAY_MS);
    }

    /** Starts reading the pages of a revision that is not known yet, for example after a reload. */
    function sync() {
        const key = readCheckedKey();
        if (key === null) return;
        if (pages?.key !== key) void check(key);
        else if (pages.status === 'check-failed' && !hasRetryButton()) retryLater(pages);
    }

    function retry() {
        const current = readCurrentPages();
        if (!['check-failed', 'unchecked'].includes(current?.status)) return;
        void check(current.key, current.file);
        onChange();
    }

    async function readBaseFile() {
        const current = readCurrentPages();
        const file = current?.file ?? await downloadCurrentForm();
        if (current) current.file = file;
        return file;
    }

    /** New files that are numbered, and only with numbers the uploaded form lacks, complete it instead of replacing it. */
    async function areMissingPages(files, inspect) {
        const { status, summary } = readCurrentPages() || {};
        if (status !== 'ready' || summary.isComplete) return false;
        for (const file of files) {
            const { descriptors } = await inspect(file, { loadPdfJs });
            if (!descriptors.length || !descriptors.every(({ label }) => summary.missing.includes(label))) return false;
        }
        return true;
    }

    /** While the form lacks the printed code, a single page is that page, whichever button the student used. */
    async function isAwaitedCodePage(files, inspect) {
        if (!readCurrentPages()?.summary?.needsCodePage || files.length !== 1) return false;
        const { descriptors } = await inspect(files[0], { loadPdfJs });
        if (descriptors.length !== 1) return false;
        const [{ label, hasText, isForm, isUnknownText }] = descriptors;
        return (label === null || label === 1) && (!hasText || isForm || isUnknownText === true);
    }

    function readProblem(error, files) {
        if (error.code !== 'INVALID_FILE') return null;
        if (error.isOtherDocument) return 'not-form';
        return files.every(({ type }) => type === 'application/pdf' || type?.startsWith('image/')) ? 'file-unreadable' : null;
    }

    /**
     * Builds the document that will be uploaded.
     * @param {File[]} chosenFiles
     * @param {'auto'|'add'|'code-page'} mode 'auto' replaces the form, or completes it when only its missing pages were chosen.
     * @returns {Promise<{ file: File, summary: object|null, notices: string[] }>}
     * @throws {Error} With a `code`; `isShown` tells that the notice in the document box already explains it.
     */
    async function prepare(chosenFiles, mode) {
        const files = chosenFiles.map(withPdfType);
        problem = null;
        const maxByteSize = readRequirement().max_byte_size;
        const isSinglePdf = files.length === 1 && files[0].type === 'application/pdf';
        let composeMode = mode === 'auto' ? 'replace' : mode;
        try {
            const { composeResidenceForm, inspectResidenceFormFile } = await import('./residenceFormDocument.js');
            if (mode === 'auto' && await areMissingPages(files, inspectResidenceFormFile)) composeMode = 'add';
            else if (mode === 'auto' && await isAwaitedCodePage(files, inspectResidenceFormFile)) composeMode = 'code-page';
            const baseFile = composeMode === 'replace' ? null : await readBaseFile();
            return await composeResidenceForm({ mode: composeMode, baseFile, addedFiles: files, maxByteSize, loadPdfJs, document });
        } catch (error) {
            // One PDF needs no assembling, so a device that cannot do it still sends the student's own file.
            const isBuildFailure = !error.code || error.code === 'MULTI_FILE_PROCESSING_FAILED';
            if (composeMode === 'replace' && isSinglePdf && isBuildFailure && files[0].size <= maxByteSize) {
                return { file: files[0], summary: null, notices: [] };
            }
            problem = readProblem(error, files);
            throw Object.assign(error, { isShown: problem !== null });
        }
    }

    /** The prepared file is now the revision on the server. */
    function commit({ file, summary, notices }) {
        const key = readCheckedKey();
        problem = null;
        pages = { key, status: 'ready', summary, notices, file, failures: 0 };
        if (key !== null && !summary) void check(key, file);
    }

    function describeText(locale, status, summary) {
        const messages = getResidenceFormPrefillMessages(locale);
        if (STATUS_TEXT_KEYS[status]) return messages[STATUS_TEXT_KEYS[status]];
        if (!summary) return '';
        if (!summary.isComplete) return formatFormPagesText(locale, summary);
        return summary.needsCodePage ? messages.codePageNeeded : '';
    }

    /** Whether the uploaded form still stops the student, and why. */
    function describe(locale) {
        const current = readCurrentPages();
        if (!current || (isGivenUp(current) && ['checking', 'unchecked'].includes(current.status))) return { isBlocking: false, text: '' };
        const text = describeText(locale, current.status, current.summary);
        return { isBlocking: text !== '', text };
    }

    return {
        sync,
        retry,
        prepare,
        commit,
        reset() {
            pages = null;
            problem = null;
        },
        describe,
        /** @returns {string} Neutral line for the box while "uploaded, the office will review it" would be too early; else ''. */
        describeReceived(locale) {
            if (!describe(locale).isBlocking) return '';
            const messages = FORM_RECEIVED_MESSAGES[locale] || FORM_RECEIVED_MESSAGES.tr;
            return ['ready', 'file-unreadable'].includes(readCurrentPages().status) ? messages.incomplete : messages.checking;
        },
        /**
         * @param {string} locale
         * @param {object|undefined} task Upload task of the form.
         * @returns {HTMLElement|null}
         */
        createNotice(locale, task) {
            if (task?.isComposing) return createFormPagesNotice(document, { locale, status: 'combining' });
            if (['selected', 'preparing', 'uploading', 'verifying'].includes(task?.state)) return null;
            const current = readCurrentPages();
            if (!current) return problem ? createFormPagesNotice(document, { locale, status: problem }) : null;
            const status = current.status === 'ready' ? problem ?? 'ready' : current.status;
            return createFormPagesNotice(document, { locale, status, summary: current.summary, notices: current.notices });
        }
    };
}
