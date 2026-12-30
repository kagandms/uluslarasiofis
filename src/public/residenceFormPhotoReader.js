/** Lets the office PCs read photographed or scanned form pages 1 and 2. Values are never stored or logged here. */

import { openBulkDocumentPreview } from './bulkDocumentText.js';

const READS_URL = '/api/public/residence-form-reads';
const PAGE_NUMBERS = [1, 2];
/** From the first moment to the last answer; then the student writes what is missing. */
const TOTAL_LIMIT_MS = 45_000;
/** Extra wait after the last page for the look at the picture. A name or address that it does not confirm in time stays empty. */
const CELL_CHECK_LIMIT_MS = 3000;
const DEFAULT_PAGE_SECONDS = 9;
const ESTIMATE_STEPS = [10, 15, 20, 30, 45];

// Limits of the server: 3,000,000 bytes and at least 600 px on the short side.
const MAX_IMAGE_BYTES = 3_000_000;
const GOOD_IMAGE_BYTES = 1_500_000;
const MIN_SHORT_EDGE = 600;
const MAX_LONG_EDGE = 2300;
// Tried in order; small print needs pixels more than it needs quality.
const IMAGE_PROFILES = [
    { longEdge: 2300, quality: 0.85 },
    { longEdge: 2300, quality: 0.7 },
    { longEdge: 2000, quality: 0.65 },
    { longEdge: 1700, quality: 0.55 }
];

function releaseCanvas(canvas) {
    canvas.width = 0;
    canvas.height = 0;
}

/** Decodes a photo upright, the way the student sees it. */
async function openPhoto(file, document) {
    if (typeof globalThis.createImageBitmap === 'function') {
        try {
            const image = await globalThis.createImageBitmap(file, { imageOrientation: 'from-image' });
            return { image, width: image.width, height: image.height, release: () => image.close() };
        } catch {
            // Some phones decode a format only through an image element.
        }
    }
    const { URL } = document.defaultView;
    const url = URL.createObjectURL(file);
    const release = () => URL.revokeObjectURL(url);
    try {
        const image = document.createElement('img');
        image.src = url;
        await image.decode();
        return { image, width: image.naturalWidth, height: image.naturalHeight, release };
    } catch (error) {
        release();
        throw error;
    }
}

function drawScaled(document, { image, width, height }, longEdge) {
    const scale = Math.max(Math.min(1, longEdge / Math.max(width, height)), MIN_SHORT_EDGE / Math.min(width, height));
    // A strip that cannot meet both limits is no page of a form.
    if (!(Math.max(width, height) * scale <= MAX_LONG_EDGE)) return null;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext('2d');
    // Transparent areas would turn black in a JPEG.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
}

/** @returns {Promise<{ blob: Blob, sentWidth: number, sentHeight: number }|null>} The best JPEG that is small enough to travel fast; null when none fits the server. */
async function encodePage(document, source) {
    let smallest = null;
    for (const { longEdge, quality } of IMAGE_PROFILES) {
        const canvas = drawScaled(document, source, longEdge);
        if (!canvas) return null;
        const sentWidth = canvas.width;
        const sentHeight = canvas.height;
        try {
            const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
            if (blob && blob.size <= MAX_IMAGE_BYTES && blob.size < (smallest?.blob.size ?? Infinity)) {
                smallest = { blob, sentWidth, sentHeight };
            }
        } finally {
            releaseCanvas(canvas);
        }
        if (smallest?.blob.size <= GOOD_IMAGE_BYTES) break;
    }
    return smallest;
}

/** Gives the pages one after the other, so only one large picture is in the phone's memory at a time. */
function createPageSource(files, { document, loadPdfJs, signal }) {
    const isPdf = files[0].type === 'application/pdf' || /\.pdf$/iu.test(files[0].name);
    let pdf = null;

    async function preparePhoto(pageNumber) {
        const file = files[pageNumber - 1];
        if (!file) return null;
        const photo = await openPhoto(file, document);
        try {
            const encoded = await encodePage(document, photo);
            return encoded ? { ...encoded, file } : null;
        } finally {
            photo.release();
        }
    }

    async function preparePdfPage(pageNumber) {
        pdf ??= await openBulkDocumentPreview(files[0], { loadPdfJs, document, signal });
        if (!pdf || pageNumber > pdf.pageCount) return null;
        const canvas = await pdf.renderPage(pageNumber, { signal });
        if (!canvas) return null;
        try {
            return await encodePage(document, { image: canvas, width: canvas.width, height: canvas.height });
        } finally {
            releaseCanvas(canvas);
        }
    }

    let queue = Promise.resolve();
    return {
        /** A page that cannot be prepared is null; the other page may still be readable. */
        prepare(pageNumber) {
            queue = queue
                .then(() => (signal.aborted ? null : (isPdf ? preparePdfPage : preparePhoto)(pageNumber)))
                .catch(() => null);
            return queue;
        },
        /** Re-renders one PDF page on the serialized queue so cell verification does not overlap with page preparation. */
        renderForCells(pageNumber, cellsSignal) {
            if (!isPdf) return Promise.resolve(null);
            queue = queue
                .then(() => (cellsSignal?.aborted || !pdf || pageNumber > pdf.pageCount
                    ? null
                    : pdf.renderPage(pageNumber, { signal: cellsSignal })))
                .catch(() => null);
            return queue;
        },
        /** Runs a photo cell check on the same serialized queue so two full-size bitmaps are never decoded at once. */
        runExclusive(work, cellsSignal) {
            const run = queue
                .then(() => (cellsSignal?.aborted ? null : work()))
                .catch(() => null);
            queue = run.then(() => null, () => null);
            return run;
        },
        release() {
            void queue.then(() => pdf?.destroy());
        }
    };
}

async function request(path, options) {
    const response = await fetch(`${READS_URL}${path}`, { credentials: 'same-origin', cache: 'no-store', ...options });
    return response.ok ? response.json() : null;
}

/** @returns {Promise<object|null>} null when reading is off, busy, refused or not reachable. */
async function requestGrant() {
    try {
        const answer = await request('', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        return answer?.read?.id ? answer.read : null;
    } catch {
        return null;
    }
}

async function sendPage(id, pageNumber, image, signal) {
    try {
        const answer = await request(`/${encodeURIComponent(id)}/pages/${pageNumber}`, {
            method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: image, signal
        });
        return answer?.page ?? null;
    } catch {
        return null;
    }
}

/** Frees the student's place in the queue; keepalive lets it leave even while the page closes. */
function endGrant(id) {
    void request(`/${encodeURIComponent(id)}`, { method: 'DELETE', keepalive: true }).catch(() => {});
}

function describeTime({ estimated_wait_seconds: wait, estimated_page_seconds: page }, pageCount) {
    const waitSeconds = wait > 0 ? wait : 0;
    const pageSeconds = page > 0 ? page : DEFAULT_PAGE_SECONDS;
    const total = waitSeconds + pageCount * pageSeconds;
    return {
        waitSeconds, pageSeconds,
        estimateSeconds: ESTIMATE_STEPS.find((step) => step >= total) ?? ESTIMATE_STEPS.at(-1)
    };
}

const DOT_CERTAIN_FIELD_NAMES = new Set(['first_name', 'last_name']);
const CONFIRMED_FIELD_NAMES = new Set([...DOT_CERTAIN_FIELD_NAMES, 'student_email']);
const TURKISH_SENSITIVE_NAME_PATTERN = /[IİÖÜŞÇĞ]/u;

/**
 * The e-mail address stays only when the picture confirmed it. Names stay when confirmed, or (without `dotCertain`) when
 * the picture check was undecided and the text contains no Turkish dot/diacritic-sensitive characters; explicit picture
 * rejections (`value: null`) always clear them.
 */
function applyCellResult(pageFields, cellResult) {
    const fields = { ...(pageFields || {}) };
    const dotCertain = new Set();
    for (const field of CONFIRMED_FIELD_NAMES) {
        if (!fields[field]) continue;
        const outcome = cellResult?.[field];
        if (outcome?.isDotCertain === true) continue;
        if (field === 'student_email' || outcome?.value === null || TURKISH_SENSITIVE_NAME_PATTERN.test(fields[field])) {
            fields[field] = null;
        }
    }
    if (!cellResult || typeof cellResult !== 'object') return { fields, dotCertain };
    for (const [field, outcome] of Object.entries(cellResult)) {
        if (CONFIRMED_FIELD_NAMES.has(field) && outcome?.isDotCertain !== true) continue;
        if (!outcome || typeof outcome !== 'object') continue;
        if (outcome.value === null) {
            fields[field] = null;
        } else if (typeof outcome.value === 'string') {
            fields[field] = outcome.value;
            if (outcome.isDotCertain === true && DOT_CERTAIN_FIELD_NAMES.has(field)) dotCertain.add(field);
        }
    }
    return { fields, dotCertain };
}

/** Each value stands on one of the two pages; two different answers for it are not certain. */
function mergePages(entries) {
    const fields = {};
    const certainDots = new Set();
    for (const { page, cellResult } of entries) {
        if (!page.is_form) continue;
        const { fields: pageFields, dotCertain } = applyCellResult(page.fields, cellResult);
        for (const [name, value] of Object.entries(pageFields)) {
            if (value === null || typeof value !== 'string') fields[name] ??= null;
            else if (fields[name] === undefined || fields[name] === null) fields[name] = value;
            else if (fields[name] !== value) fields[name] = '';
        }
        for (const name of dotCertain) {
            if (fields[name] && fields[name] === pageFields[name]) certainDots.add(name);
        }
    }
    const mergedFields = Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, value || null]));
    const dotCertainFields = [...DOT_CERTAIN_FIELD_NAMES].filter((name) => mergedFields[name] && certainDots.has(name));
    return { fields: mergedFields, dotCertainFields };
}

/**
 * Reads pages 1 and 2 of the form. It ends after 45 seconds at the latest and never fails: what was read until then is kept.
 * @param {File[]} files Photos in page order, or one PDF without usable text.
 * @param {object} options
 * @param {Document} options.document
 * @param {AbortSignal} [options.signal] Cancels the read, here and on the office PC.
 * @param {(stage: 'received'|'granted'|'page'|'writing', details?: object) => void} [options.onProgress]
 *   'granted' comes with `{ waitSeconds, pageSeconds, estimateSeconds, pageCount }`, 'page' with `{ page }`.
 * @param {() => Promise<object>} [options.loadPdfJs]
 * @param {(source: object, cells: object, options: { signal: AbortSignal, document: Document }) => Promise<object>} [options.checkCells]
 * @param {number} [options.limitMs] Time that is left of the 45 seconds.
 * @returns {Promise<{ status: 'filled', source: 'photo', fields: Record<string, string|null>, dotCertainFields?: string[] }|{ status: 'unreadable'|'unavailable' }>}
 *   'unavailable': nothing was tried, because the PCs cannot read now.
 */
export async function readResidenceFormPhotos(files, {
    document, signal, onProgress = () => {}, loadPdfJs, checkCells, limitMs = TOTAL_LIMIT_MS
}) {
    const view = document.defaultView;
    const deadline = Date.now() + limitMs;
    const controller = new AbortController();
    const cellsController = new AbortController();
    const STOPPED = Symbol('stopped');
    let grantId = null;
    let isOver = false;
    let ocrComplete = false;

    /** Safe to call twice; only the first call reaches the server. */
    function finish({ isComplete = false } = {}) {
        if (isOver) return;
        isOver = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', finish);
        view.removeEventListener('pagehide', finish);
        controller.abort();
        cellsController.abort();
        if (grantId && !isComplete && !ocrComplete) endGrant(grantId);
    }

    const stopped = new Promise((resolve) => controller.signal.addEventListener('abort', () => resolve(STOPPED), { once: true }));
    const untilStopped = (work) => Promise.race([work, stopped]);
    const timer = setTimeout(finish, Math.max(0, limitMs));
    signal?.addEventListener('abort', finish, { once: true });
    view.addEventListener('pagehide', finish);
    if (signal?.aborted) finish();

    const source = createPageSource(files, { document, loadPdfJs, signal: controller.signal });
    const entries = [];
    const cellTasks = [];

    function startCellCheck(entry, pageNumber, prepared, cells) {
        if (!entry.page.is_form || !cells?.items?.length) return;
        const task = (async () => {
            let canvas = null;
            try {
                const runCheck = checkCells || (await import('./residenceFormCells.js')).checkCells;
                if (cellsController.signal.aborted) return;
                let result;
                if (prepared.file) {
                    const checkSource = { file: prepared.file, document, sentWidth: prepared.sentWidth, sentHeight: prepared.sentHeight };
                    result = await source.runExclusive(
                        () => runCheck(checkSource, cells, { signal: cellsController.signal, document }),
                        cellsController.signal
                    );
                } else {
                    canvas = await source.renderForCells(pageNumber, cellsController.signal);
                    if (!canvas || cellsController.signal.aborted) return;
                    const checkSource = { canvas, document, sentWidth: prepared.sentWidth, sentHeight: prepared.sentHeight };
                    result = await runCheck(checkSource, cells, { signal: cellsController.signal, document });
                }
                if (!cellsController.signal.aborted && result && typeof result === 'object') {
                    entry.cellResult = result;
                }
            } catch {
                // Without the picture's word the names and the address of this page stay empty.
            } finally {
                if (canvas) releaseCanvas(canvas);
            }
        })();
        cellTasks.push(task);
    }

    try {
        if (isOver) return { status: 'unreadable' };
        onProgress('received');
        let image = source.prepare(1);
        // Not aborted with the rest: only its answer tells which place in the queue has to be given back.
        const grant = await untilStopped(requestGrant().then((answer) => {
            if (answer && isOver) endGrant(answer.id);
            return answer;
        }));
        if (grant === STOPPED) return { status: 'unreadable' };
        if (!grant) return { status: 'unavailable' };
        grantId = grant.id;
        const pageNumbers = files.length === 1 && files[0].type.startsWith('image/') ? [1] : PAGE_NUMBERS;
        const { waitSeconds, pageSeconds, estimateSeconds } = describeTime(grant, pageNumbers.length);
        if (Date.now() + (waitSeconds + pageSeconds) * 1000 >= deadline) return { status: 'unavailable' };
        onProgress('granted', { waitSeconds, pageSeconds, estimateSeconds, pageCount: pageNumbers.length });

        let isComplete = true;
        for (const page of pageNumbers) {
            const prepared = await untilStopped(image);
            if (prepared === STOPPED) break;
            // The next page gets ready while the PC reads this one.
            image = page < pageNumbers.length ? source.prepare(page + 1) : null;
            if (!prepared) {
                isComplete = false;
                continue;
            }
            onProgress('page', { page });
            const answer = await untilStopped(sendPage(grantId, page, prepared.blob, controller.signal));
            if (answer === STOPPED) break;
            if (!answer) {
                isComplete = false;
                break;
            }
            const entry = { page: answer, cellResult: null };
            entries.push(entry);
            startCellCheck(entry, page, prepared, answer.cells);
        }
        ocrComplete = isComplete;
        if (!isComplete && grantId && !isOver) {
            endGrant(grantId);
            grantId = null;
        }
        if (cellTasks.length > 0 && !isOver) {
            const waitMs = Math.min(CELL_CHECK_LIMIT_MS, Math.max(0, deadline - Date.now()));
            if (waitMs > 0) {
                let graceTimer = null;
                const graceExpired = new Promise((resolve) => { graceTimer = setTimeout(resolve, waitMs); });
                try {
                    await Promise.race([Promise.allSettled(cellTasks), graceExpired, stopped]);
                } finally {
                    clearTimeout(graceTimer);
                }
            }
        }
        // After a stop this changes nothing: the place in the queue was given back already.
        if (isComplete) finish({ isComplete });
    } finally {
        finish();
        source.release();
    }
    if (signal?.aborted) return { status: 'unreadable' };
    const { fields, dotCertainFields } = mergePages(entries);
    if (!Object.values(fields).some(Boolean)) return { status: 'unreadable' };
    onProgress('writing');
    return { status: 'filled', source: 'photo', fields, ...(dotCertainFields.length ? { dotCertainFields } : {}) };
}
