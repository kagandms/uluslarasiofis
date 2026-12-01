import { evaluateApplicationPreReview } from '../shared/documentPreReviewRules.js';
import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';
import { isCanvasMostlyBlank } from '../services/pdfMergerService.js';

/** Upper bound on OCR calls (one page each) per pre-review run. */
export const MAX_OCR_PAGES_PER_RUN = 3;
/** Document codes whose scanned first page is worth an OCR call when there is no text layer. */
export const OCR_PRIORITY_CODES = Object.freeze(['residence_application_form', 'student_certificate', 'residence_permit_fee', 'health_insurance']);

const MAX_TEXT_PAGES = 6;
const MIN_TEXT_LENGTH = 20;
const BLANK_CHECK_SCALE = 0.5;
const OCR_LONG_EDGE_PX = 2000;
const OCR_MAX_SCALE = 3;
// The residence form carries a small printed application number; a higher render resolution keeps it legible to OCR.
const OCR_FORM_LONG_EDGE_PX = 2600;
const OCR_FORM_MAX_SCALE = 3.5;
const OCR_JPEG_QUALITY = 0.92;
const BLOCKED_SCAN_STATUSES = Object.freeze(['pending', 'unsafe', 'failed']);

function preReviewError(code, message) {
    return Object.assign(new Error(message), { code });
}

function hasCurrentRevision(document) {
    return document?.revision_number !== null && document?.revision_number !== undefined;
}

function fileLabel(file) {
    return file.entry_name || file.code;
}

async function sha256Hex(bytes) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function createDocumentCanvas(width, height) {
    const canvas = globalThis.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

async function renderPageToCanvas(page, scale, createCanvas) {
    const viewport = page.getViewport({ scale });
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas;
}

function releaseCanvas(canvas) {
    if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
    }
}

function canvasToJpeg(canvas) {
    return new Promise((resolve, reject) => canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(preReviewError('PRE_REVIEW_OCR_RENDER_FAILED', 'Ön kontrol için sayfa görüntüsü oluşturulamadı.'));
    }, 'image/jpeg', OCR_JPEG_QUALITY));
}

function readOcrText(payload) {
    return payload?.responses?.[0]?.textAnnotations?.[0]?.description
        || payload?.responses?.[0]?.fullTextAnnotation?.text
        || '';
}

/** Azure F0 rate-limit (429) and overload (503) answers get one retry after this delay. */
const OCR_RETRY_DELAY_MS = 3000;
const OCR_RETRYABLE_STATUSES = Object.freeze([429, 503]);
// Tab-wide chain: parallel Stage 1 workers queue their OCR calls here so Azure never sees a burst from one tab.
let ocrCallChain = Promise.resolve();

function enqueueOcrCall(task) {
    const run = ocrCallChain.then(task);
    ocrCallChain = run.then(() => {}, () => {});
    return run;
}

function postOcrPage(blob) {
    return fetch('/api/ocr', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob
    });
}

/**
 * Default OCR transport: the endpoint reads the raw image body, so no multipart envelope is sent.
 * Calls run one at a time per tab. A 429/503 answer is retried once after retryDelayMs; the wait stays inside the
 * queue slot so the other workers back off too.
 */
export function recognizePageText(blob, { retryDelayMs = OCR_RETRY_DELAY_MS } = {}) {
    return enqueueOcrCall(async () => {
        let response = await postOcrPage(blob);
        if (OCR_RETRYABLE_STATUSES.includes(response.status)) {
            await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
            response = await postOcrPage(blob);
        }
        if (!response.ok) throw preReviewError('PRE_REVIEW_OCR_FAILED', 'Ön kontrol OCR okuması tamamlanamadı.');
        return readOcrText(await response.json());
    });
}

async function readMetadataText(pdf) {
    try {
        const { info, metadata } = (await pdf.getMetadata()) ?? {};
        const rawXmp = typeof metadata?.getRaw === 'function' ? metadata.getRaw() : '';
        return [info ? JSON.stringify(info) : '', typeof rawXmp === 'string' ? rawXmp : ''].join('\n');
    } catch {
        // Metadata is optional evidence; an unreadable block must not invent or hide a flag.
        return '';
    }
}

async function readManifestFiles(api, applicationId, documents) {
    if (documents.length === 0) return [];
    const manifest = await api.createArchiveManifest(applicationId);
    if (!Array.isArray(manifest?.files)) {
        throw preReviewError('PRE_REVIEW_MANIFEST_INVALID', 'Ön kontrol için belge listesi okunamadı.');
    }
    return manifest.files;
}

async function readFileBytes(api, applicationId, file) {
    const response = await api.readArchiveFile(applicationId, file);
    if (!response?.ok) {
        throw preReviewError('PRE_REVIEW_FILE_UNAVAILABLE', `“${fileLabel(file)}” alınamadı; ön kontrol durduruldu.`);
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength !== file.byte_size) {
        throw preReviewError('PRE_REVIEW_FILE_SIZE_MISMATCH', `“${fileLabel(file)}” boyutu doğrulanamadı; ön kontrol durduruldu.`);
    }
    return bytes;
}

/**
 * Decides whether page 1 of a PDF gets one OCR call. Zero OCR calls are allowed by passing maxOcrPages = 0.
 */
function shouldRunOcr({ code, textLength, pageCount, firstPageBlank, budgetUsed, maxOcrPages }) {
    return textLength < MIN_TEXT_LENGTH
        && OCR_PRIORITY_CODES.includes(code)
        && budgetUsed < maxOcrPages
        && pageCount >= 1
        && !firstPageBlank;
}

function ocrRenderLimits(code) {
    return code === 'residence_application_form'
        ? { longEdgePx: OCR_FORM_LONG_EDGE_PX, maxScale: OCR_FORM_MAX_SCALE }
        : { longEdgePx: OCR_LONG_EDGE_PX, maxScale: OCR_MAX_SCALE };
}

/**
 * Reads one PDF: page count, metadata, text layer of up to MAX_TEXT_PAGES pages, blank-page count,
 * and at most one bounded OCR call for page 1 of a scanned priority document (none when maxOcrPages is 0).
 */
async function inspectPdf({ doc, bytes, sha256, pdfjsLib, ocrFetch, createCanvas, budget, maxOcrPages }) {
    let pdf = null;
    try {
        pdf = await pdfjsLib.getDocument(buildPdfJsDocumentOptions({ data: bytes.slice() })).promise;
    } catch {
        throw preReviewError('PRE_REVIEW_PDF_UNREADABLE', `“${doc.code}” belgesi okunamadı; ön kontrol durduruldu.`);
    }
    try {
        const pageCount = pdf.numPages;
        const metadataText = await readMetadataText(pdf);
        let text = '';
        let blankPageCount = 0;
        let firstPageBlank = false;
        const sampledPages = Math.min(MAX_TEXT_PAGES, pageCount);
        for (let pageNumber = 1; pageNumber <= sampledPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const content = await page.getTextContent();
                text += ` ${content.items.map((item) => (typeof item.str === 'string' ? item.str : '')).join(' ')}`;
                canvas = await renderPageToCanvas(page, BLANK_CHECK_SCALE, createCanvas);
                if (isCanvasMostlyBlank(canvas)) {
                    blankPageCount += 1;
                    if (pageNumber === 1) firstPageBlank = true;
                }
            } finally {
                releaseCanvas(canvas);
                page.cleanup?.();
            }
        }

        let ocrText = '';
        const needsOcr = shouldRunOcr({
            code: doc.code,
            textLength: text.trim().length,
            pageCount,
            firstPageBlank,
            budgetUsed: budget.used,
            maxOcrPages
        });
        if (needsOcr) {
            const page = await pdf.getPage(1);
            let canvas = null;
            try {
                const base = page.getViewport({ scale: 1 });
                const limits = ocrRenderLimits(doc.code);
                const scale = Math.min(limits.maxScale, limits.longEdgePx / Math.max(base.width, base.height));
                canvas = await renderPageToCanvas(page, scale, createCanvas);
                const jpeg = await canvasToJpeg(canvas);
                budget.used += 1;
                ocrText = await ocrFetch(jpeg);
            } finally {
                releaseCanvas(canvas);
                page.cleanup?.();
            }
        }

        let extractedText;
        if (typeof ocrText === 'string' && ocrText.trim()) extractedText = ocrText;
        else if (text.trim().length >= MIN_TEXT_LENGTH) extractedText = text;

        return { code: doc.code, sha256, pageCount, blankPageCount, metadataText, extractedText };
    } finally {
        try {
            await pdf.destroy?.();
        } catch {
            // Releasing the worker is best effort after the result has been collected.
        }
    }
}

/**
 * Runs the pure pre-review rules over an application's current documents.
 * Documents are read through the archive manifest, so only current revisions the manifest exposes are checked.
 *
 * @param {object} input
 * @param {{ id: string, first_name?: string, last_name?: string, passport_number?: string, application_type?: string, host_is_married?: string }} input.application
 * @param {Array<{ code: string, revision_number?: number|null, scan_status?: string }>} input.documents Detail documents.
 * @param {{ createArchiveManifest: Function, readArchiveFile: Function }} input.api Staff API adapter.
 * @param {{ getDocument: Function }} input.pdfjsLib PDF.js library (already configured).
 * @param {(blob: Blob) => Promise<string>} [input.ocrFetch] Returns OCR text for one JPEG page. Defaults to POST /api/ocr.
 * @param {(progress: { stage: string, code?: string, index?: number, total?: number }) => void} [input.onProgress]
 * @param {(width: number, height: number) => HTMLCanvasElement} [input.createCanvas] Canvas factory (tests inject fakes).
 * @param {number} [input.maxOcrPages] OCR page budget for this run. 0 makes no OCR calls at all (batch mode).
 * @returns {Promise<{ overall_level: string, by_code: object, ocr_pages_used: number }>}
 */
export async function runApplicationPreReview({
    application,
    documents,
    api,
    pdfjsLib,
    ocrFetch = recognizePageText,
    onProgress = () => {},
    createCanvas = createDocumentCanvas,
    maxOcrPages = MAX_OCR_PAGES_PER_RUN
} = {}) {
    if (!application?.id) throw new TypeError('application.id is required.');
    if (!Array.isArray(documents)) throw new TypeError('documents must be an array.');
    if (!Number.isInteger(maxOcrPages) || maxOcrPages < 0) throw new TypeError('maxOcrPages must be a non-negative integer.');
    const currentDocuments = documents.filter(hasCurrentRevision);
    const blocked = currentDocuments.find((doc) => BLOCKED_SCAN_STATUSES.includes(doc.scan_status));
    if (blocked) {
        throw preReviewError(`DOCUMENT_SCAN_${blocked.scan_status.toUpperCase()}`, 'Ön kontrol için tüm güncel belgelerin güvenlik taraması tamamlanmalı.');
    }

    const files = await readManifestFiles(api, application.id, currentDocuments);
    const fileByCode = new Map(files.map((file) => [file.code, file]));
    const budget = { used: 0 };
    const docInputs = [];
    const total = currentDocuments.length;

    for (const [offset, doc] of currentDocuments.entries()) {
        const file = fileByCode.get(doc.code);
        if (!file) continue;
        onProgress({ stage: 'document', code: doc.code, index: offset + 1, total });
        const bytes = await readFileBytes(api, application.id, file);
        const sha256 = await sha256Hex(bytes);
        if (file.media_type === 'application/pdf') {
            docInputs.push(await inspectPdf({
                doc,
                bytes,
                sha256,
                pdfjsLib,
                ocrFetch: async (jpeg) => {
                    onProgress({ stage: 'ocr', code: doc.code, index: offset + 1, total });
                    return ocrFetch(jpeg);
                },
                createCanvas,
                budget,
                maxOcrPages
            }));
        } else {
            // Images are single pages without a text layer; the rules treat them as unreadable, not as risky.
            docInputs.push({ code: doc.code, sha256, pageCount: 1 });
        }
    }

    const fullName = [application.first_name, application.last_name].filter(Boolean).join(' ').trim();
    const result = evaluateApplicationPreReview(docInputs, {
        fullName: fullName || undefined,
        passportNumber: application.passport_number || undefined,
        applicationType: application.application_type || undefined,
        hostIsMarried: application.host_is_married || undefined
    });

    return {
        overall_level: result.overallLevel,
        by_code: result.byCode,
        ocr_pages_used: budget.used
    };
}

/**
 * Two-stage Ön Kontrol. Stage 1 runs the rules on browser-side text only (0 OCR calls). Stage 2 (Azure OCR) runs
 * only when Stage 1 is warning or high_risk and the OCR budget is non-zero; a transient Stage 2 failure keeps Stage 1.
 * The returned result is the final one: Stage 2 when it ran and succeeded, otherwise Stage 1.
 *
 * @param {object} input Same inputs as runApplicationPreReview; maxOcrPages defaults to MAX_OCR_PAGES_PER_RUN.
 * @returns {Promise<{ overall_level: string, by_code: object, ocr_pages_used: number }>}
 */
export async function runTwoStageApplicationPreReview({
    application,
    documents,
    api,
    pdfjsLib,
    ocrFetch = recognizePageText,
    onProgress = () => {},
    createCanvas = createDocumentCanvas,
    maxOcrPages = MAX_OCR_PAGES_PER_RUN
} = {}) {
    if (!Number.isInteger(maxOcrPages) || maxOcrPages < 0) throw new TypeError('maxOcrPages must be a non-negative integer.');
    const stage1 = await runApplicationPreReview({
        application, documents, api, pdfjsLib, ocrFetch, onProgress, createCanvas, maxOcrPages: 0
    });
    if (stage1.overall_level === 'clean' || maxOcrPages === 0) return stage1;
    try {
        return await runApplicationPreReview({
            application, documents, api, pdfjsLib, ocrFetch, onProgress, createCanvas, maxOcrPages
        });
    } catch {
        // Graceful fallback: a transient OCR error must not discard the browser-side Stage 1 result.
        return stage1;
    }
}
