import { readResidenceFormDate, RESIDENCE_FORM_CODE } from '../shared/residenceFormCheck.js';
import { evaluateApplicationPreReview, evaluateDocumentPreReview } from '../shared/documentPreReviewRules.js';
import { DETECTION_CONFIDENCE_THRESHOLD, detectDocumentKind } from '../shared/documentKindDetector.js';
import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';
import { toIstanbulIsoDate } from '../shared/tebligatPage.js';
import { isCanvasMostlyBlank } from '../services/pdfMergerService.js';

/** Upper bound on OCR calls (one page each) per pre-review run. */
export const MAX_OCR_PAGES_PER_RUN = 5;
/** Document codes whose scanned first page is worth an OCR call when there is no text layer. */
export const OCR_PRIORITY_CODES = Object.freeze([
    'residence_application_form', 'passport', 'student_certificate', 'residence_permit_fee', 'health_insurance'
]);
/**
 * High-risk text-layer flags that can stem from a garbled embedded scanner OCR layer on page 1.
 * When a priority PDF has a text layer yet raises one of these flags, Stage 2 re-reads page 1 via OCR.
 */
const TEXT_RETRY_FLAG_CODES = Object.freeze(new Set([
    'registration_number_missing',
    'student_university',
    'student_status',
    'student_term',
    'fee_unpaid_assessment'
]));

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
const sharedPdfWorkers = new WeakMap();

/**
 * Returns a single reusable PDFWorker per PDF.js library instance, delegating to the
 * tab-wide bootstrap getter when present so preview and pre-review share one Web Worker.
 * @param {{ PDFWorker?: new () => { destroyed?: boolean } }|null|undefined} pdfjsLib
 * @returns {{ destroyed?: boolean }|undefined}
 */
export function getSharedPdfWorker(pdfjsLib) {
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

function preReviewError(code, message) {
    return Object.assign(new Error(message), { code });
}

function hasCurrentRevision(document) {
    return document?.revision_number !== null && document?.revision_number !== undefined;
}

function fileLabel(file) {
    return file.entry_name || file.code;
}

/**
 * Gives the browser's UI thread a turn between pages and documents, so a long multi-page PDF run cannot freeze the tab.
 * @returns {Promise<void>}
 */
function yieldToMainThread() {
    return new Promise((resolve) => setTimeout(resolve, 0));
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

/** Rate-limit (429) and busy or offline (503) answers get one retry after this delay. */
const OCR_RETRY_DELAY_MS = 3000;
const OCR_RETRYABLE_STATUSES = Object.freeze([429, 503]);
// Tab-wide chain: parallel Stage 1 workers queue their OCR calls here so the office PC never sees a burst from one tab.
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
 * Computes `detectedKind` from already-extracted text when confidence reaches the threshold.
 * Host and student Yerleşim Yeri certificates share the same e-Devlet template, so an
 * `address_residence_certificate` match on `host_residence_certificate` is not treated as a mismatch.
 */
function applyDetectedKind(docInput, fileName = '') {
    if (typeof docInput.extractedText !== 'string' || !docInput.extractedText.trim()) {
        delete docInput.detectedKind;
        return;
    }
    const detection = detectDocumentKind({
        text: docInput.extractedText,
        fileName,
        pageCount: docInput.pageCount
    });
    const isSharedResidenceCertificateTemplate = docInput.code === 'host_residence_certificate'
        && detection.kind === 'address_residence_certificate';
    if (detection.kind && detection.confidence >= DETECTION_CONFIDENCE_THRESHOLD && !isSharedResidenceCertificateTemplate) {
        docInput.detectedKind = detection.kind;
    } else {
        delete docInput.detectedKind;
    }
}

// Statuses in which the office has already sent the file on, so its 30-day limit no longer runs.
const SENT_ON_STATUSES = Object.freeze(new Set(['sent_to_migration', 'migration_approved', 'completed']));

/**
 * Builds the pure rule-engine application context from a staff application record.
 */
function buildApplicationContext(application) {
    const fullName = [application.first_name, application.last_name].filter(Boolean).join(' ').trim();
    return {
        fullName: fullName || undefined,
        passportNumber: application.passport_number || undefined,
        applicationType: application.application_type || undefined,
        hostIsMarried: application.host_is_married || undefined,
        submittedDate: SENT_ON_STATUSES.has(application.status) ? toIstanbulIsoDate(application.submitted_at) || undefined : undefined
    };
}

/**
 * True when a priority PDF's extracted text layer triggers a high-risk text flag that page-1 OCR can verify.
 */
function hasRetryableTextFlag(docInput, applicationContext) {
    if (typeof docInput.extractedText !== 'string') return false;
    const { flags } = evaluateDocumentPreReview(docInput, applicationContext);
    return flags.some((flag) => TEXT_RETRY_FLAG_CODES.has(flag.code));
}

/**
 * True when page 1 of a PDF is eligible for an OCR call (priority code, non-blank page 1, non-zero budget).
 */
function isOcrEligiblePage({ code, pageCount, firstPageBlank, maxOcrPages }) {
    return maxOcrPages > 0
        && OCR_PRIORITY_CODES.includes(code)
        && pageCount >= 1
        && !firstPageBlank;
}

function ocrRenderLimits(code) {
    return code === 'residence_application_form'
        ? { longEdgePx: OCR_FORM_LONG_EDGE_PX, maxScale: OCR_FORM_MAX_SCALE }
        : { longEdgePx: OCR_LONG_EDGE_PX, maxScale: OCR_MAX_SCALE };
}

/**
 * Reconstructs readable page text from PDF.js text items without breaking words when browser Print-to-PDF
 * splits Turkish characters (such as İ, ş, ğ) into adjacent zero-gap glyph runs on the same baseline.
 * Falls back to space joining when items omit PDF.js geometry (e.g. lightweight test stubs).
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

/**
 * Reads one PDF once: page count, metadata, text layer of up to MAX_TEXT_PAGES pages and blank-page count.
 * It never calls OCR; the caller decides from the probe whether page 1 is an OCR candidate.
 * @returns {Promise<{ docInput: object, textLength: number, firstPageBlank: boolean }>}
 */
async function inspectPdf({ doc, bytes, sha256, pdfjsLib, createCanvas, applicationContext }) {
    let pdf = null;
    try {
        const worker = getSharedPdfWorker(pdfjsLib);
        pdf = await pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: bytes.slice(),
            ...(worker ? { worker } : {})
        })).promise;
    } catch {
        throw preReviewError('PRE_REVIEW_PDF_UNREADABLE', `“${doc.code}” belgesi okunamadı; ön kontrol durduruldu.`);
    }
    try {
        const pageCount = pdf.numPages;
        const metadataText = await readMetadataText(pdf);
        let text = '';
        let firstPageText = '';
        let blankPageCount = 0;
        let firstPageBlank = false;
        const sampledPages = Math.min(MAX_TEXT_PAGES, pageCount);
        for (let pageNumber = 1; pageNumber <= sampledPages; pageNumber += 1) {
            const page = await pdf.getPage(pageNumber);
            let canvas = null;
            try {
                const content = await page.getTextContent();
                const pageText = extractPageText(content.items);
                if (pageNumber === 1) firstPageText = pageText;
                if (pageText) text += ` ${pageText}`;
                canvas = await renderPageToCanvas(page, BLANK_CHECK_SCALE, createCanvas);
                if (isCanvasMostlyBlank(canvas)) {
                    blankPageCount += 1;
                    if (pageNumber === 1) firstPageBlank = true;
                }
            } finally {
                releaseCanvas(canvas);
                page.cleanup?.();
            }
            await yieldToMainThread();
        }

        const textLength = text.trim().length;
        let extractedText = textLength >= MIN_TEXT_LENGTH ? text : undefined;
        // Multi-page student_certificate uploads often append a transcript (with prior academic years) after page 1.
        // When page 1 alone is a clean, valid certificate, keep page 1's text so attached transcript pages do not poison it.
        if (doc.code === 'student_certificate' && pageCount > 1 && firstPageText.trim().length >= MIN_TEXT_LENGTH) {
            const page1Check = evaluateDocumentPreReview({ code: doc.code, extractedText: firstPageText }, applicationContext);
            if (page1Check.flags.length === 0) extractedText = firstPageText;
        }
        const docInput = { code: doc.code, sha256, pageCount, blankPageCount, metadataText, extractedText };
        const formDate = doc.code === RESIDENCE_FORM_CODE ? readResidenceFormDate(text) : null;
        if (formDate) docInput.formDate = formDate;
        applyDetectedKind(docInput, doc.filename || '');
        return {
            docInput,
            textLength,
            firstPageBlank
        };
    } finally {
        try {
            await pdf.destroy?.();
        } catch {
            // Releasing the worker is best effort after the result has been collected.
        }
    }
}

/** Shared argument checks for both entry points; they run before any file is read. */
function assertPreReviewInput({ application, documents, maxOcrPages }) {
    if (!application?.id) throw new TypeError('application.id is required.');
    if (!Array.isArray(documents)) throw new TypeError('documents must be an array.');
    if (!Number.isInteger(maxOcrPages) || maxOcrPages < 0) throw new TypeError('maxOcrPages must be a non-negative integer.');
}

/**
 * Stage 1 of every run: reads each current document exactly once (download, sha256, one PDF.js open, text layer,
 * blank-page check). A PDF that qualifies for OCR is kept together with its bytes, at most maxOcrPages of them, so the
 * OCR pass can reopen just those files without downloading or inspecting anything again.
 *
 * @returns {Promise<{ docInputs: object[], ocrCandidates: Array<{ doc: object, bytes: Uint8Array, docInput: object, index: number }>, total: number }>}
 */
async function collectApplicationDocuments({ application, documents, api, pdfjsLib, onProgress, createCanvas, maxOcrPages }) {
    const currentDocuments = documents.filter(hasCurrentRevision);
    const blocked = currentDocuments.find((doc) => BLOCKED_SCAN_STATUSES.includes(doc.scan_status));
    if (blocked) {
        throw preReviewError(`DOCUMENT_SCAN_${blocked.scan_status.toUpperCase()}`, 'Ön kontrol için tüm güncel belgelerin güvenlik taraması tamamlanmalı.');
    }

    const files = await readManifestFiles(api, application.id, currentDocuments);
    const fileByCode = new Map(files.map((file) => [file.code, file]));
    const applicationContext = buildApplicationContext(application);
    const docInputs = [];
    const textRetryCandidates = [];
    const textlessCandidates = [];
    const total = currentDocuments.length;

    for (const [offset, doc] of currentDocuments.entries()) {
        const file = fileByCode.get(doc.code);
        if (!file) continue;
        onProgress({ stage: 'document', code: doc.code, index: offset + 1, total });
        const bytes = await readFileBytes(api, application.id, file);
        const sha256 = await sha256Hex(bytes);
        if (file.media_type === 'application/pdf') {
            const inspected = await inspectPdf({ doc, bytes, sha256, pdfjsLib, createCanvas, applicationContext });
            docInputs.push(inspected.docInput);
            const eligible = isOcrEligiblePage({
                code: doc.code,
                pageCount: inspected.docInput.pageCount,
                firstPageBlank: inspected.firstPageBlank,
                maxOcrPages
            });
            if (eligible) {
                if (inspected.textLength < MIN_TEXT_LENGTH) {
                    if (textlessCandidates.length < maxOcrPages) {
                        textlessCandidates.push({ doc, bytes, docInput: inspected.docInput, index: offset + 1 });
                    }
                } else if (textRetryCandidates.length < maxOcrPages
                    && hasRetryableTextFlag(inspected.docInput, applicationContext)) {
                    textRetryCandidates.push({ doc, bytes, docInput: inspected.docInput, index: offset + 1 });
                }
            }
        } else {
            // Images are single pages without a text layer; the rules treat them as unreadable, not as risky.
            docInputs.push({ code: doc.code, sha256, pageCount: 1 });
        }
        await yieldToMainThread();
    }
    const ocrCandidates = [...textRetryCandidates, ...textlessCandidates].slice(0, maxOcrPages);
    return { docInputs, ocrCandidates, total };
}

/**
 * Reopens one retained OCR candidate from its bytes, renders only page 1 at the OCR scale, and returns the OCR text.
 * Every PDF.js object is released here, whether or not OCR succeeds.
 */
async function ocrFirstPage({ candidate, pdfjsLib, ocrFetch, createCanvas }) {
    let pdf = null;
    try {
        const worker = getSharedPdfWorker(pdfjsLib);
        pdf = await pdfjsLib.getDocument(buildPdfJsDocumentOptions({
            data: candidate.bytes.slice(),
            ...(worker ? { worker } : {})
        })).promise;
    } catch {
        throw preReviewError('PRE_REVIEW_PDF_UNREADABLE', `“${candidate.doc.code}” belgesi okunamadı; ön kontrol durduruldu.`);
    }
    try {
        const page = await pdf.getPage(1);
        let canvas = null;
        try {
            const base = page.getViewport({ scale: 1 });
            const limits = ocrRenderLimits(candidate.doc.code);
            const scale = Math.min(limits.maxScale, limits.longEdgePx / Math.max(base.width, base.height));
            canvas = await renderPageToCanvas(page, scale, createCanvas);
            const jpeg = await canvasToJpeg(canvas);
            return await ocrFetch(jpeg);
        } finally {
            releaseCanvas(canvas);
            page.cleanup?.();
        }
    } finally {
        try {
            await pdf.destroy?.();
        } catch {
            // Releasing the worker is best effort after the OCR text has been collected.
        }
    }
}

/**
 * OCR pass over the retained candidates, in document order. Each candidate's recognized text replaces its
 * extractedText on the docInput Stage 1 already collected. Returns the number of OCR calls made.
 */
async function runOcrPass({ candidates, total, pdfjsLib, ocrFetch, onProgress, createCanvas }) {
    let used = 0;
    for (const candidate of candidates) {
        onProgress({ stage: 'ocr', code: candidate.doc.code, index: candidate.index, total });
        const ocrText = await ocrFirstPage({ candidate, pdfjsLib, ocrFetch, createCanvas });
        used += 1;
        if (typeof ocrText === 'string' && ocrText.trim()) {
            candidate.docInput.extractedText = ocrText;
            applyDetectedKind(candidate.docInput, candidate.doc.filename || '');
        }
        await yieldToMainThread();
    }
    return used;
}

function evaluateCollected(application, docInputs, ocrPagesUsed) {
    const result = evaluateApplicationPreReview(docInputs, buildApplicationContext(application));
    return {
        overall_level: result.overallLevel,
        by_code: result.byCode,
        ocr_pages_used: ocrPagesUsed
    };
}

/**
 * Reads an application's current documents exactly like Stage 1 of Ön Kontrol (browser-side text only, no OCR, no save)
 * and reports, per document, only its slot code, whether readable text was found and the confident detected kind.
 * Detection is recomputed here without the filename hint so the measurement reflects content only.
 * No document text leaves this function.
 *
 * @param {object} input Same application/documents/api/pdfjsLib inputs as runApplicationPreReview.
 * @returns {Promise<Array<{ code: string, hasText: boolean, detectedKind: string|null }>>}
 */
export async function collectDocumentKindObservations({
    application,
    documents,
    api,
    pdfjsLib,
    createCanvas = createDocumentCanvas
} = {}) {
    assertPreReviewInput({ application, documents, maxOcrPages: 0 });
    const { docInputs } = await collectApplicationDocuments({
        application, documents, api, pdfjsLib, onProgress: () => {}, createCanvas, maxOcrPages: 0
    });
    return docInputs.map((docInput) => {
        const text = typeof docInput.extractedText === 'string' ? docInput.extractedText : '';
        if (!text.trim()) return { code: docInput.code, hasText: false, detectedKind: null };
        const detection = detectDocumentKind({ text, pageCount: docInput.pageCount });
        // Host and student Yerleşim Yeri certificates share one e-Devlet template, so that match is not a mismatch.
        const sharedTemplate = docInput.code === 'host_residence_certificate' && detection.kind === 'address_residence_certificate';
        const confident = detection.kind && detection.confidence >= DETECTION_CONFIDENCE_THRESHOLD;
        return {
            code: docInput.code,
            hasText: true,
            detectedKind: confident ? (sharedTemplate ? docInput.code : detection.kind) : null
        };
    });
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
    assertPreReviewInput({ application, documents, maxOcrPages });
    const { docInputs, ocrCandidates, total } = await collectApplicationDocuments({
        application, documents, api, pdfjsLib, onProgress, createCanvas, maxOcrPages
    });
    const ocrPagesUsed = await runOcrPass({ candidates: ocrCandidates, total, pdfjsLib, ocrFetch, onProgress, createCanvas });
    return evaluateCollected(application, docInputs, ocrPagesUsed);
}

/**
 * Two-stage Ön Kontrol. Every document is read once: Stage 1 runs the rules on browser-side text only (0 OCR calls).
 * Stage 2 (OCR) reads the scanned documents, because nothing else can tell what they are or whose they are; it reopens
 * them from their bytes, without downloading anything again. When reading fails the Stage 1 result carries `ocr_failed`. A transient Stage 2 failure keeps Stage 1.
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
    assertPreReviewInput({ application, documents, maxOcrPages });
    const { docInputs, ocrCandidates, total } = await collectApplicationDocuments({
        application, documents, api, pdfjsLib, onProgress, createCanvas, maxOcrPages
    });
    const stage1 = evaluateCollected(application, docInputs, 0);
    if (ocrCandidates.length === 0) return stage1;
    try {
        const ocrPagesUsed = await runOcrPass({ candidates: ocrCandidates, total, pdfjsLib, ocrFetch, onProgress, createCanvas });
        return evaluateCollected(application, docInputs, ocrPagesUsed);
    } catch {
        // Graceful fallback: a transient OCR error must not discard the browser-side Stage 1 result.
        return { ...stage1, ocr_failed: true };
    }
}
