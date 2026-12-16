import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';

export const MAX_BULK_PDF_PAGES = 60;
const THUMBNAIL_WIDTH_PX = 120;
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
 *
 * @param {{ loadPdfJs?: () => Promise<object>, width?: number }} [options]
 * @returns {(file: File, pageNumbers: number[], callOptions?: object) => Promise<Map<number, string>>}
 */
export function createBulkDocumentThumbnailReader(options = {}) {
    const { loadPdfJs, ...restOptions } = options || {};
    const cachedLoadPdfJs = wrapCachedPdfJsLoader(loadPdfJs);
    const baseOptions = cachedLoadPdfJs ? { ...restOptions, loadPdfJs: cachedLoadPdfJs } : restOptions;
    return (file, pageNumbers, callOptions = {}) => readBulkPdfThumbnails(file, pageNumbers, {
        ...baseOptions,
        ...callOptions
    });
}
