import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';

const MAX_BULK_PDF_PAGES = 3;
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

/**
 * Reads up to the first 3 pages of a PDF file using a lazily loaded PDF.js instance.
 * Returns `{ text: '' }` for images and non-PDF files without loading PDF.js or running OCR.
 *
 * @param {File} file Dropped or picked browser file.
 * @param {{ loadPdfJs?: () => Promise<object> }} [options] Optional PDF.js loader override for tests.
 * @returns {Promise<{ text: string, pageCount?: number }>}
 */
export async function readBulkDocumentFileText(file, { loadPdfJs } = {}) {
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
            return { text: '' };
        }
        const worker = getSharedPdfWorker(pdfjsLib);
        loadingTask = pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: bytes,
            ...(worker ? { worker } : {})
        }));
        pdf = await loadingTask.promise;
        const pageCount = Number.isInteger(pdf?.numPages) ? pdf.numPages : 0;
        const pagesToRead = Math.min(MAX_BULK_PDF_PAGES, pageCount);
        const pageTexts = [];
        for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            try {
                const content = await page.getTextContent();
                const pageText = extractPageText(content?.items);
                if (pageText) pageTexts.push(pageText);
            } finally {
                page.cleanup?.();
            }
        }
        return { text: pageTexts.join('\n'), pageCount };
    } catch {
        return { text: '' };
    } finally {
        try {
            await pdf?.destroy?.();
        } catch {
            // Best-effort cleanup after text extraction.
        }
        try {
            await loadingTask?.destroy?.();
        } catch {
            // Best-effort cleanup after text extraction.
        }
    }
}

/**
 * Creates a `readFileText` callback bound to an optional PDF.js loader override.
 *
 * @param {{ loadPdfJs?: () => Promise<object> }} [options]
 * @returns {(file: File) => Promise<{ text: string, pageCount?: number }>}
 */
export function createBulkDocumentTextReader(options = {}) {
    const { loadPdfJs, ...restOptions } = options || {};
    let cachedPdfJsPromise = null;
    const cachedLoadPdfJs = typeof loadPdfJs === 'function'
        ? async () => {
            if (!cachedPdfJsPromise) {
                cachedPdfJsPromise = Promise.resolve().then(() => loadPdfJs()).catch((error) => {
                    cachedPdfJsPromise = null;
                    throw error;
                });
            }
            return cachedPdfJsPromise;
        }
        : undefined;
    const readerOptions = cachedLoadPdfJs ? { ...restOptions, loadPdfJs: cachedLoadPdfJs } : options;
    return (file) => readBulkDocumentFileText(file, readerOptions);
}
