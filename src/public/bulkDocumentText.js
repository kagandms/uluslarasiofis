import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';

export const MAX_BULK_PDF_PAGES = 60;
const THUMBNAIL_WIDTH_PX = 120;
// Large view: wide enough to read a scanned A4 page when zoomed, small enough for a phone's canvas memory.
const LARGE_VIEW_WIDTH_PX = 1600;
const LARGE_VIEW_MAX_PIXELS = 5_000_000;
const sharedPdfWorkers = new WeakMap();

function isPdfFile(file) {
    if (!file) return false;
    if (file.type === 'application/pdf') return true;
    return !file.type && /\.pdf$/i.test(file.name || '');
}

function getSharedPdfWorker(pdfjsLib) {
    if (typeof pdfjsLib?.PDFWorker !== 'function') return undefined;
    if (typeof globalThis.window?.__getSharedPdfWorker === 'function') {
        return globalThis.window.__getSharedPdfWorker(pdfjsLib);
    }
    let worker = sharedPdfWorkers.get(pdfjsLib);
    if (!worker || worker.destroyed) {
        worker = new pdfjsLib.PDFWorker();
        sharedPdfWorkers.set(pdfjsLib, worker);
    }
    return worker;
}

/**
 * Reconstructs readable page text from PDF.js text items without breaking words when
 * Turkish characters are split across adjacent glyph runs on the same baseline.
 * Falls back to space joining when items omit PDF.js geometry.
 */
function extractPageText(items) {
    if (!Array.isArray(items) || items.length === 0) return '';
    let out = '';
    let prev = null;
    for (const item of items) {
        const str = typeof item?.str === 'string' ? item.str : '';
        if (!str) {
            if (item?.hasEOL && out && !out.endsWith('\n')) out += '\n';
            continue;
        }
        if (prev) {
            const hasGeom = Array.isArray(prev.transform) && prev.transform.length >= 6
                && Array.isArray(item.transform) && item.transform.length >= 6
                && typeof prev.width === 'number' && Number.isFinite(prev.width);
            if (!hasGeom) {
                out += ' ';
            } else {
                const fontSize = Math.hypot(prev.transform[0], prev.transform[1])
                    || Math.hypot(prev.transform[2], prev.transform[3])
                    || 10;
                const dy = Math.abs(item.transform[5] - prev.transform[5]);
                const gap = item.transform[4] - (prev.transform[4] + prev.width);
                if (prev.hasEOL || dy > fontSize * 0.5) {
                    if (!out.endsWith('\n')) out += '\n';
                } else if (gap > fontSize * 0.18 || gap < -fontSize * 0.5) {
                    if (!/\s$/.test(out) && !/^\s/.test(str)) out += ' ';
                }
            }
        }
        out += str;
        prev = item;
    }
    return out;
}

async function defaultLoadPdfJs() {
    const { loadPdfJs } = await import('../services/pdfjs-loader.js');
    return loadPdfJs();
}

function wrapCachedPdfJsLoader(loadPdfJs) {
    if (typeof loadPdfJs !== 'function') return undefined;
    let cachedPdfJsPromise = null;
    return async () => {
        if (!cachedPdfJsPromise) {
            cachedPdfJsPromise = Promise.resolve().then(() => loadPdfJs()).catch((error) => {
                cachedPdfJsPromise = null;
                throw error;
            });
        }
        return cachedPdfJsPromise;
    };
}

async function destroyPdfResources(pdf, loadingTask) {
    try {
        await pdf?.destroy?.();
    } catch {
        // Best-effort cleanup after PDF.js usage.
    }
    try {
        await loadingTask?.destroy?.();
    } catch {
        // Best-effort cleanup after PDF.js usage.
    }
}

/**
 * Reads up to 60 pages of a PDF file using a lazily loaded PDF.js instance, returning both
 * the joined text and per-page text entries. Returns `{ text: '' }` for images, non-PDF files
 * and empty files without loading PDF.js or running OCR.
 *
 * When PDF.js fails to load, open or read a PDF, returns `{ text: '', readFailed: true }` so the
 * caller can tell a read failure apart from a PDF that simply has no text.
 *
 * @param {File} file Dropped or picked browser file.
 * @param {{ loadPdfJs?: () => Promise<object>, maxPages?: number }} [options] Optional PDF.js loader override and page cap.
 * @returns {Promise<{ text: string, readFailed?: boolean, pageCount?: number, pageTexts?: string[], truncated?: boolean }>}
 */
export async function readBulkDocumentFileText(file, { loadPdfJs, maxPages = MAX_BULK_PDF_PAGES } = {}) {
    if (!isPdfFile(file) || typeof file.arrayBuffer !== 'function') {
        return { text: '' };
    }

    let loadingTask = null;
    let pdf = null;
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.byteLength === 0) {
            return { text: '' };
        }
        const pdfjsLib = typeof loadPdfJs === 'function' ? await loadPdfJs() : await defaultLoadPdfJs();
        if (typeof pdfjsLib?.getDocument !== 'function') {
            return { text: '', readFailed: true };
        }
        const worker = getSharedPdfWorker(pdfjsLib);
        loadingTask = pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: bytes,
            ...(worker ? { worker } : {})
        }));
        pdf = await loadingTask.promise;
        const pageCount = Number.isInteger(pdf?.numPages) ? pdf.numPages : 0;
        const effectiveMaxPages = Number.isInteger(maxPages) && maxPages > 0 ? maxPages : MAX_BULK_PDF_PAGES;
        const pagesToRead = Math.min(effectiveMaxPages, pageCount);
        const pageTexts = [];
        const nonEmptyTexts = [];
        for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            try {
                const content = await page.getTextContent();
                const pageText = extractPageText(content?.items);
                pageTexts.push(pageText);
                if (pageText) nonEmptyTexts.push(pageText);
            } finally {
                page.cleanup?.();
            }
        }
        return {
            text: nonEmptyTexts.join('\n'),
            pageCount,
            pageTexts,
            truncated: pageCount > pagesToRead
        };
    } catch {
        // Only PDF paths reach this try block (non-PDF files return early above), so a failure here is a PDF read failure.
        return { text: '', readFailed: true };
    } finally {
        await destroyPdfResources(pdf, loadingTask);
    }
}

/** Maps a PDF.js open failure to a read status; a worker script that did not load is not the file's fault. */
function classifyPdfOpenError(error) {
    if (error?.name === 'PasswordException') return 'encrypted';
    return /worker/i.test(error?.message || '') ? 'unavailable' : 'corrupt';
}

function toPositionedItem(item, originX, originY) {
    return {
        str: item.str,
        x: item.transform[4] - originX,
        y: item.transform[5] - originY,
        width: Number.isFinite(item.width) ? item.width : 0,
        height: Math.hypot(item.transform[2], item.transform[3]) || item.height || 0
    };
}

// A scan fills its sheet, also when it is stored in strips; a photo, logo or QR code on a real page stays far below.
const PICTURE_AREA_RATIO = 0.6;
const INVISIBLE_TEXT_MODE = 3;

function multiplyMatrices([a, b, c, d, e, f], [a2, b2, c2, d2, e2, f2]) {
    return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

/** Tells whether a page with text is a scan: one big picture, or text that is only there to be searched. */
async function isPicturePage(page, { width, height }, OPS) {
    const { fnArray, argsArray } = await page.getOperatorList();
    const imageOperators = new Set([OPS.paintImageXObject, OPS.paintImageMaskXObject, OPS.paintInlineImageXObject]);
    const saved = [];
    let matrix = [1, 0, 0, 1, 0, 0];
    let isTextInvisible = false;
    let imageArea = 0;
    let invisibleRuns = 0;
    let visibleRuns = 0;
    fnArray.forEach((operator, index) => {
        const args = argsArray[index];
        if (operator === OPS.save || operator === OPS.paintFormXObjectBegin) saved.push([matrix, isTextInvisible]);
        if (operator === OPS.restore || operator === OPS.paintFormXObjectEnd) [matrix, isTextInvisible] = saved.pop() || [matrix, isTextInvisible];
        if (operator === OPS.transform) matrix = multiplyMatrices(matrix, args);
        if (operator === OPS.paintFormXObjectBegin && args?.[0]) matrix = multiplyMatrices(matrix, args[0]);
        if (operator === OPS.setTextRenderingMode) isTextInvisible = args[0] === INVISIBLE_TEXT_MODE;
        if (operator === OPS.showText && isTextInvisible) invisibleRuns += 1;
        if (operator === OPS.showText && !isTextInvisible) visibleRuns += 1;
        // An image is drawn into the unit square of the current matrix.
        if (imageOperators.has(operator)) imageArea += Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]);
    });
    return imageArea >= width * height * PICTURE_AREA_RATIO || invisibleRuns > visibleRuns;
}

async function readPositionedPage(pdf, pageNumber, { OPS, needsPictureCheck }) {
    const result = { pageNumber, width: 0, height: 0, text: '', items: [] };
    let page = null;
    try {
        page = await pdf.getPage(pageNumber);
        const [left = 0, bottom = 0, right = 0, top = 0] = page.view || [];
        result.width = right - left;
        result.height = top - bottom;
        const items = (await page.getTextContent())?.items || [];
        result.items = items
            .filter((item) => typeof item?.str === 'string' && item.str.trim() && item.transform?.length >= 6)
            .map((item) => toPositionedItem(item, left, bottom));
        result.text = extractPageText(items);
        if (needsPictureCheck?.(result)) {
            // A page that cannot be judged counts as a picture: no student may be stopped by a guess.
            result.isPicture = await isPicturePage(page, result, OPS).catch(() => true);
        }
    } catch {
        // One unreadable page must not cost the student the other pages.
        result.items = [];
        result.text = '';
    } finally {
        page?.cleanup?.();
    }
    return result;
}

/**
 * Reads PDF pages with the position of every text run (PDF user space from the page's lower left
 * corner, y grows upwards). The whole read, including loading PDF.js, must finish within `timeoutMs`.
 *
 * @param {File} file
 * @param {{ loadPdfJs?: () => Promise<object>, maxPages?: number, timeoutMs?: number, signal?: AbortSignal, onOpen?: () => void,
 *   needsPictureCheck?: (page: object) => boolean }} [options]
 *   `onOpen` is called once the file is open and its pages are about to be read. For a page that `needsPictureCheck`
 *   picks, `isPicture` tells whether it is a scan with a text layer; the check costs time, so it is not run for all.
 * @returns {Promise<{
 *   status: 'ok'|'encrypted'|'corrupt'|'timeout'|'unavailable'|'aborted',
 *   pageCount: number,
 *   pages: Array<{ pageNumber: number, width: number, height: number, text: string, isPicture?: boolean,
 *     items: Array<{ str: string, x: number, y: number, width: number, height: number }> }>
 * }>}
 */
export async function readPdfPagesWithPositions(file, {
    loadPdfJs = defaultLoadPdfJs,
    maxPages = MAX_BULK_PDF_PAGES,
    timeoutMs = 8000,
    signal,
    onOpen,
    needsPictureCheck
} = {}) {
    const fail = (status) => ({ status, pageCount: 0, pages: [] });
    if (signal?.aborted) return fail('aborted');
    if (!isPdfFile(file) || typeof file.arrayBuffer !== 'function') return fail('corrupt');

    let loadingTask = null;
    let pdf = null;
    let stopped = false;

    async function read() {
        let bytes;
        try {
            bytes = new Uint8Array(await file.arrayBuffer());
        } catch {
            return fail('corrupt');
        }
        if (bytes.byteLength === 0) return fail('corrupt');
        let pdfjsLib = null;
        try {
            pdfjsLib = await loadPdfJs();
        } catch {
            return fail('unavailable');
        }
        if (typeof pdfjsLib?.getDocument !== 'function') return fail('unavailable');
        if (stopped) return fail('aborted');
        try {
            const worker = getSharedPdfWorker(pdfjsLib);
            loadingTask = pdfjsLib.getDocument(buildPdfJsDocumentOptions({
                data: bytes,
                ...(worker ? { worker } : {})
            }));
            pdf = await loadingTask.promise;
        } catch (error) {
            return fail(classifyPdfOpenError(error));
        }
        const pageCount = Number.isInteger(pdf?.numPages) ? pdf.numPages : 0;
        if (pageCount === 0) return fail('corrupt');
        if (!stopped) onOpen?.();
        const pages = [];
        for (let pageNumber = 1; pageNumber <= Math.min(maxPages, pageCount) && !stopped; pageNumber += 1) {
            pages.push(await readPositionedPage(pdf, pageNumber, { OPS: pdfjsLib.OPS, needsPictureCheck }));
        }
        return { status: 'ok', pageCount, pages };
    }

    let timer = null;
    let onAbort = null;
    const interrupted = new Promise((resolve) => {
        timer = setTimeout(() => resolve(fail('timeout')), timeoutMs);
        onAbort = () => resolve(fail('aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([read(), interrupted]);
    } finally {
        stopped = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        // Not awaited: a hung document may never confirm its cleanup, and the student must not wait for it.
        void destroyPdfResources(pdf, loadingTask);
    }
}

/**
 * Renders small (~120px wide) thumbnail data URLs lazily for requested PDF pages,
 * releasing each page, temporary canvas, and PDF.js document immediately after use.
 *
 * @param {File} file
 * @param {number[]} pageNumbers 1-based page numbers to render.
 * @param {{
 *   loadPdfJs?: () => Promise<object>,
 *   width?: number,
 *   document?: Document,
 *   onThumbnail?: (pageNumber: number, dataUrl: string) => void,
 *   signal?: AbortSignal
 * }} [options]
 * @returns {Promise<Map<number, string>>}
 */
export async function readBulkPdfThumbnails(file, pageNumbers, {
    loadPdfJs,
    width = THUMBNAIL_WIDTH_PX,
    document: doc = globalThis.document,
    onThumbnail,
    signal
} = {}) {
    const thumbnails = new Map();
    if (!isPdfFile(file) || typeof file.arrayBuffer !== 'function'
        || !Array.isArray(pageNumbers) || pageNumbers.length === 0 || signal?.aborted) {
        return thumbnails;
    }

    let loadingTask = null;
    let pdf = null;
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.byteLength === 0 || signal?.aborted) {
            return thumbnails;
        }
        const pdfjsLib = typeof loadPdfJs === 'function' ? await loadPdfJs() : await defaultLoadPdfJs();
        if (typeof pdfjsLib?.getDocument !== 'function' || signal?.aborted) {
            return thumbnails;
        }
        const worker = getSharedPdfWorker(pdfjsLib);
        loadingTask = pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: bytes,
            ...(worker ? { worker } : {})
        }));
        pdf = await loadingTask.promise;
        if (signal?.aborted) {
            return thumbnails;
        }

        const targetWidth = Number.isFinite(width) && width > 0 ? width : THUMBNAIL_WIDTH_PX;
        for (const pageNumber of pageNumbers) {
            if (signal?.aborted) break;
            if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > (pdf.numPages || 0)) {
                continue;
            }
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                if (signal?.aborted) break;
                const baseViewport = page.getViewport?.({ scale: 1 });
                if (!baseViewport || !(baseViewport.width > 0) || !(baseViewport.height > 0)) {
                    continue;
                }
                const scale = targetWidth / baseViewport.width;
                const viewport = page.getViewport({ scale });
                canvas = doc?.createElement?.('canvas');
                const ctx = canvas?.getContext?.('2d');
                if (!canvas || !ctx) {
                    continue;
                }
                canvas.width = Math.max(1, Math.round(viewport.width));
                canvas.height = Math.max(1, Math.round(viewport.height));
                await page.render({ canvasContext: ctx, viewport }).promise;
                if (signal?.aborted) break;
                const dataUrl = typeof canvas.toDataURL === 'function'
                    ? canvas.toDataURL('image/jpeg', 0.72)
                    : '';
                if (dataUrl) {
                    thumbnails.set(pageNumber, dataUrl);
                    onThumbnail?.(pageNumber, dataUrl);
                }
            } finally {
                page.cleanup?.();
                if (canvas) {
                    canvas.width = 0;
                    canvas.height = 0;
                }
            }
        }
        return thumbnails;
    } catch {
        return thumbnails;
    } finally {
        await destroyPdfResources(pdf, loadingTask);
    }
}

function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
}

function fitWithin(sourceWidth, sourceHeight, targetWidth, maxPixels, { allowUpscale }) {
    let scale = targetWidth / sourceWidth;
    if (!allowUpscale) scale = Math.min(1, scale);
    const pixels = sourceWidth * sourceHeight * scale * scale;
    if (pixels > maxPixels) scale *= Math.sqrt(maxPixels / pixels);
    return scale;
}

/**
 * Decodes an image file on the device and draws a reduced copy to a canvas. The object URL lives only
 * until the browser has decoded the image. The caller releases the returned canvas.
 *
 * @returns {Promise<HTMLCanvasElement|null>} `null` when the image cannot be decoded or the signal aborts.
 */
async function drawReducedImage(file, { document: doc, signal, width, maxPixels }) {
    const view = doc?.defaultView;
    if (signal?.aborted || typeof view?.URL?.createObjectURL !== 'function') return null;
    const image = doc.createElement('img');
    const objectUrl = view.URL.createObjectURL(file);
    let onAbort = null;
    try {
        const isLoaded = await new Promise((resolve) => {
            onAbort = () => resolve(false);
            signal?.addEventListener('abort', onAbort, { once: true });
            image.addEventListener('load', () => resolve(true), { once: true });
            image.addEventListener('error', () => resolve(false), { once: true });
            image.src = objectUrl;
        });
        if (!isLoaded || signal?.aborted || !(image.naturalWidth > 0) || !(image.naturalHeight > 0)) return null;
        const scale = fitWithin(image.naturalWidth, image.naturalHeight, width, maxPixels, { allowUpscale: false });
        const canvas = doc.createElement('canvas');
        const ctx = canvas.getContext?.('2d');
        if (!ctx) return null;
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        // Transparent PNG/WebP areas would turn black in the JPEG thumbnail.
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas;
    } catch {
        return null;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        image.removeAttribute('src');
        view.URL.revokeObjectURL(objectUrl);
    }
}

async function readBulkImageThumbnail(file, {
    width = THUMBNAIL_WIDTH_PX,
    document: doc = globalThis.document,
    onThumbnail,
    signal
} = {}) {
    const thumbnails = new Map();
    const canvas = await drawReducedImage(file, { document: doc, signal, width, maxPixels: width * width * 3 });
    if (!canvas) return thumbnails;
    try {
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        thumbnails.set(1, dataUrl);
        onThumbnail?.(1, dataUrl);
    } finally {
        releaseCanvas(canvas);
    }
    return thumbnails;
}

/**
 * Opens one dropped file for the large view. Pages are drawn only when asked for, and nothing leaves the device.
 *
 * @param {File} file
 * @param {{ loadPdfJs?: () => Promise<object>, document?: Document, signal?: AbortSignal }} [options]
 * @returns {Promise<{ pageCount: number, renderPage: (pageNumber: number, options?: { signal?: AbortSignal }) => Promise<HTMLCanvasElement|null>, destroy: () => Promise<void> }|null>}
 *   `null` when the file cannot be opened. The caller releases every returned canvas and calls `destroy`.
 */
export async function openBulkDocumentPreview(file, { loadPdfJs, document: doc = globalThis.document, signal } = {}) {
    if (!isPdfFile(file)) {
        return {
            pageCount: 1,
            renderPage: (_pageNumber, { signal: renderSignal } = {}) => drawReducedImage(file, {
                document: doc,
                signal: renderSignal,
                width: LARGE_VIEW_WIDTH_PX,
                maxPixels: LARGE_VIEW_MAX_PIXELS
            }),
            destroy: async () => {}
        };
    }

    let loadingTask = null;
    let pdf = null;
    const destroy = () => destroyPdfResources(pdf, loadingTask);
    try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const pdfjsLib = typeof loadPdfJs === 'function' ? await loadPdfJs() : await defaultLoadPdfJs();
        if (signal?.aborted) return null;
        const worker = getSharedPdfWorker(pdfjsLib);
        loadingTask = pdfjsLib.getDocument(buildPdfJsDocumentOptions({ data: bytes, ...(worker ? { worker } : {}) }));
        pdf = await loadingTask.promise;
        if (signal?.aborted) {
            await destroy();
            return null;
        }
    } catch {
        await destroy();
        return null;
    }

    return {
        pageCount: pdf.numPages,
        async renderPage(pageNumber, { signal: renderSignal } = {}) {
            let page = null;
            let canvas = null;
            let onAbort = null;
            try {
                page = await pdf.getPage(pageNumber);
                if (renderSignal?.aborted) return null;
                const base = page.getViewport({ scale: 1 });
                const viewport = page.getViewport({
                    scale: fitWithin(base.width, base.height, LARGE_VIEW_WIDTH_PX, LARGE_VIEW_MAX_PIXELS, { allowUpscale: true })
                });
                canvas = doc.createElement('canvas');
                canvas.width = Math.max(1, Math.round(viewport.width));
                canvas.height = Math.max(1, Math.round(viewport.height));
                const renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport });
                onAbort = () => renderTask.cancel?.();
                renderSignal?.addEventListener('abort', onAbort, { once: true });
                await renderTask.promise;
                if (renderSignal?.aborted) {
                    releaseCanvas(canvas);
                    return null;
                }
                return canvas;
            } catch {
                releaseCanvas(canvas);
                return null;
            } finally {
                renderSignal?.removeEventListener('abort', onAbort);
                page?.cleanup?.();
            }
        },
        destroy
    };
}

/**
 * Creates a `readFileText` callback bound to an optional PDF.js loader override.
 *
 * @param {{ loadPdfJs?: () => Promise<object>, maxPages?: number }} [options]
 * @returns {(file: File) => Promise<{ text: string, readFailed?: boolean, pageCount?: number, pageTexts?: string[], truncated?: boolean }>}
 */
export function createBulkDocumentTextReader(options = {}) {
    const { loadPdfJs, ...restOptions } = options || {};
    const cachedLoadPdfJs = wrapCachedPdfJsLoader(loadPdfJs);
    const readerOptions = cachedLoadPdfJs ? { ...restOptions, loadPdfJs: cachedLoadPdfJs } : options;
    return (file) => readBulkDocumentFileText(file, readerOptions);
}

/**
 * Creates a lazy thumbnail renderer bound to an optional PDF.js loader override.
 * Image files produce a single reduced copy, reported as page 1.
 *
 * @param {{ loadPdfJs?: () => Promise<object>, width?: number }} [options]
 * @returns {(file: File, pageNumbers: number[], callOptions?: object) => Promise<Map<number, string>>}
 */
export function createBulkDocumentThumbnailReader(options = {}) {
    const { loadPdfJs, ...restOptions } = options || {};
    const cachedLoadPdfJs = wrapCachedPdfJsLoader(loadPdfJs);
    const baseOptions = cachedLoadPdfJs ? { ...restOptions, loadPdfJs: cachedLoadPdfJs } : restOptions;
    return (file, pageNumbers, callOptions = {}) => (isPdfFile(file)
        ? readBulkPdfThumbnails(file, pageNumbers, { ...baseOptions, ...callOptions })
        : readBulkImageThumbnail(file, { ...baseOptions, ...callOptions }));
}

/**
 * Creates the large-view opener bound to an optional PDF.js loader override.
 *
 * @param {{ loadPdfJs?: () => Promise<object> }} [options]
 * @returns {(file: File, callOptions?: { document?: Document, signal?: AbortSignal }) => ReturnType<typeof openBulkDocumentPreview>}
 */
export function createBulkDocumentPreviewOpener({ loadPdfJs } = {}) {
    const cachedLoadPdfJs = wrapCachedPdfJsLoader(loadPdfJs);
    return (file, callOptions = {}) => openBulkDocumentPreview(file, { ...callOptions, loadPdfJs: cachedLoadPdfJs });
}
