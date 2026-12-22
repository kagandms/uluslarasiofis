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
