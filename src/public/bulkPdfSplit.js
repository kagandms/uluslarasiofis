import { DETECTION_CONFIDENCE_THRESHOLD } from '../shared/documentKindDetector.js';

export const MAX_COMBINED_PDF_PAGES = 60;

// Inherently 1-2 page documents: a long PDF where only one of these is readable is a bundle, not one document.
export const SHORT_SINGLE_DOCUMENT_KINDS = new Set([
    'student_certificate',
    'residence_permit_fee',
    'uets',
    'dormitory_tax_certificate',
    'address_dormitory',
    'address_residence_certificate',
    'host_residence_certificate',
    'residence_card',
    'address_numbering',
    'address_dask',
    'address_title_deed',
    'home_utility_bill'
]);

/**
 * Resolves a detected document kind onto an application's available requirement slot codes.
 *
 * @param {{ kind?: string|null, confidence?: number }|null|undefined} detection
 * @param {Set<string>} requirementCodes
 * @returns {string|null}
 */
export function resolveRequirementSlotMatch(detection, requirementCodes) {
    if (!detection?.kind || (typeof detection.confidence === 'number' && detection.confidence < DETECTION_CONFIDENCE_THRESHOLD)) {
        return null;
    }
    if (!(requirementCodes instanceof Set)) {
        return detection.kind;
    }
    if (requirementCodes.has(detection.kind)) {
        return detection.kind;
    }
    if (detection.kind === 'address_residence_certificate' && requirementCodes.has('host_residence_certificate')) {
        return 'host_residence_certificate';
    }
    if (detection.kind === 'visa' && requirementCodes.has('passport')) {
        return 'passport';
    }
    return null;
}

function normalizePageDetection(entry, requirementCodes) {
    if (typeof entry === 'string') {
        const kind = entry.trim() || null;
        if (!kind) return { detectedKind: null, detectedSlot: null, confidence: 0 };
        const detection = { kind, confidence: 1 };
        return {
            detectedKind: kind,
            detectedSlot: resolveRequirementSlotMatch(detection, requirementCodes),
            confidence: 1
        };
    }
    if (!entry || typeof entry !== 'object') {
        return { detectedKind: null, detectedSlot: null, confidence: 0 };
    }
    const kind = typeof entry.kind === 'string' && entry.kind.trim() ? entry.kind.trim() : null;
    const confidence = typeof entry.confidence === 'number' && Number.isFinite(entry.confidence) ? entry.confidence : 0;
    if (!kind || confidence < DETECTION_CONFIDENCE_THRESHOLD) {
        return { detectedKind: null, detectedSlot: null, confidence };
    }
    return {
        detectedKind: kind,
        detectedSlot: resolveRequirementSlotMatch({ kind, confidence }, requirementCodes),
        confidence
    };
}

/**
 * Groups per-page detections for a PDF into either a collapsed single-document result
 * (when single-page or when every page confidently maps to the same kind/slot) or a
 * combined-PDF per-page plan in which unreadable pages stay unassigned for manual selection.
 *
 * @param {Array<{ kind?: string|null, confidence?: number }|string|null|undefined>} pageDetections
 * @param {{ requirementCodes?: Set<string>|string[] }} [options]
 * @returns {{
 *   isCombined: boolean,
 *   singleKind: string|null,
 *   singleSlot: string|null,
 *   singleConfidence: number,
 *   pages: Array<{
 *     pageNumber: number,
 *     detectedKind: string|null,
 *     detectedSlot: string|null,
 *     confidence: number,
 *     assignedCode: string,
 *     defaultCode: string,
 *     isAutoFilled: boolean,
 *     isForwardFilled: boolean
 *   }>
 * }}
 */
export function groupDetectedPages(pageDetections, { requirementCodes } = {}) {
    const reqSet = requirementCodes instanceof Set
        ? requirementCodes
        : (Array.isArray(requirementCodes) ? new Set(requirementCodes) : undefined);

    const normalized = (Array.isArray(pageDetections) ? pageDetections : []).map((entry, index) => ({
        pageNumber: index + 1,
        ...normalizePageDetection(entry, reqSet)
    }));

    if (normalized.length <= 1) {
        const only = normalized[0];
        return {
            isCombined: false,
            singleKind: only?.detectedKind ?? null,
            singleSlot: only?.detectedSlot ?? null,
            singleConfidence: only?.confidence ?? 0,
            pages: normalized.map((page) => ({
                ...page,
                assignedCode: page.detectedSlot || '',
                defaultCode: page.detectedSlot || '',
                isAutoFilled: Boolean(page.detectedSlot),
                isForwardFilled: false
            }))
        };
    }

    const allHaveKind = normalized.every((page) => page.detectedKind !== null);
    const uniqueKinds = new Set(normalized.map((page) => page.detectedKind));
    const allHaveSlot = normalized.every((page) => page.detectedSlot !== null);
    const uniqueSlots = new Set(normalized.map((page) => page.detectedSlot));

    if (allHaveKind && (uniqueKinds.size === 1 || (allHaveSlot && uniqueSlots.size === 1))) {
        const first = normalized[0];
        const minConfidence = normalized.reduce((min, page) => Math.min(min, page.confidence), 1);
        return {
            isCombined: false,
            singleKind: first.detectedKind,
            singleSlot: first.detectedSlot,
            singleConfidence: minConfidence,
            splittable: true,
            pages: normalized.map((page) => ({
                ...page,
                assignedCode: page.detectedSlot || '',
                defaultCode: page.detectedSlot || '',
                isAutoFilled: Boolean(page.detectedSlot),
                isForwardFilled: false
            }))
        };
    }

    const pages = normalized.map((page) => {
        if (page.detectedSlot) {
            return {
                ...page,
                assignedCode: page.detectedSlot,
                defaultCode: page.detectedSlot,
                isAutoFilled: true,
                isForwardFilled: false
            };
        }
        // Unreadable / low-confidence page, or a readable kind not requested in this application.
        // Never copy the previous page's slot onto it: the student picks these pages manually.
        return {
            ...page,
            assignedCode: '',
            defaultCode: '',
            isAutoFilled: false,
            isForwardFilled: false
        };
    });

    // Live test with 107 real student documents (2026-12-10): most multi-page PDFs are ONE scanned document.
    // - No page readable: show it as one ordinary file with no suggestion (it used to appear as a "combined PDF"
    //   with every page empty, so the student had to pick a slot for each page).
    // - Exactly one document kind readable: every page belongs to it, including text-less pages before it
    //   (a 5-page form whose first page had no text used to lose that page on upload).
    // The student can still split the pages by hand (`splittable`).
    const readableKinds = new Set(normalized.map((page) => page.detectedKind).filter(Boolean));
    if (readableKinds.size === 0) {
        // A long scanned bundle (6+ pages) opens directly in the page-by-page split grid.
        if (normalized.length >= 6) {
            return {
                isCombined: true,
                singleKind: null,
                singleSlot: null,
                singleConfidence: 0,
                pages
            };
        }
        return {
            isCombined: false,
            singleKind: null,
            singleSlot: null,
            singleConfidence: 0,
            splittable: true,
            pages
        };
    }
    const detectedPages = normalized.filter((page) => page.detectedSlot);
    const unreadableCount = normalized.length - detectedPages.length;
    const onlyKind = detectedPages[0]?.detectedKind;
    // A long bundle where only a short (1-2 page) document or a small minority of pages is readable must not be
    // swallowed into that one slot: only the detected pages are assigned, the rest stay for manual selection.
    const looksLikeBundle = detectedPages.length > 0 && (
        (SHORT_SINGLE_DOCUMENT_KINDS.has(onlyKind) && normalized.length >= 3)
        || (normalized.length >= 6 && unreadableCount >= 4 && detectedPages.length * 2 < normalized.length)
    );
    if (readableKinds.size === 1 && detectedPages.length > 0 && !looksLikeBundle) {
        const onlySlot = detectedPages[0].detectedSlot;
        return {
            isCombined: false,
            singleKind: detectedPages[0].detectedKind,
            singleSlot: onlySlot,
            singleConfidence: detectedPages.reduce((min, page) => Math.min(min, page.confidence), 1),
            splittable: true,
            pages: pages.map((page) => ({
                ...page,
                assignedCode: onlySlot,
                defaultCode: onlySlot,
                isAutoFilled: true,
                isForwardFilled: !page.detectedSlot
            }))
        };
    }

    return {
        isCombined: true,
        singleKind: null,
        singleSlot: null,
        singleConfidence: 0,
        pages
    };
}

/**
 * Groups assigned pages by slot code, preserving ascending page order within each slot
 * and ignoring unassigned pages.
 *
 * @param {Array<{ pageNumber: number, assignedCode?: string|null }>} pages
 * @returns {Array<{ code: string, pageNumbers: number[] }>}
 */
export function groupPagesByAssignedSlot(pages) {
    const bySlot = new Map();
    const sorted = [...(Array.isArray(pages) ? pages : [])]
        .filter((page) => page && Number.isInteger(page.pageNumber) && page.pageNumber >= 1 && typeof page.assignedCode === 'string' && page.assignedCode.trim())
        .sort((a, b) => a.pageNumber - b.pageNumber);

    for (const page of sorted) {
        const code = page.assignedCode.trim();
        if (!bySlot.has(code)) {
            bySlot.set(code, []);
        }
        const list = bySlot.get(code);
        if (!list.includes(page.pageNumber)) {
            list.push(page.pageNumber);
        }
    }

    return [...bySlot.entries()].map(([code, pageNumbers]) => ({ code, pageNumbers }));
}

// The upload API replaces non-ASCII filename characters with "_" ("Öğrenci" became "__renci"), so Turkish letters are
// folded to ASCII first; other scripts drop their diacritics where possible.
const TURKISH_ASCII = Object.freeze({ ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U' });

function sanitizeFilenameSegment(value, fallback, maxLength = 60) {
    const cleaned = String(value || '')
        .replace(/[çÇğĞıİöÖşŞüÜ]/gu, (char) => TURKISH_ASCII[char])
        .normalize('NFKD')
        .replace(/[̀-ͯ]/gu, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/gu, '-')
        .replace(/\s+/gu, '-')
        .replace(/-+/gu, '-')
        .replace(/^-+|-+$/gu, '')
        .slice(0, maxLength)
        .replace(/-+$/gu, '');
    return cleaned || fallback;
}

/**
 * Builds a clean PDF filename like `<originalName>-<slotLabel>.pdf`.
 *
 * @param {string} originalName
 * @param {string} slotLabel
 * @returns {string}
 */
export function buildSplitPdfFileName(originalName, slotLabel) {
    const withoutExtension = String(originalName || '').replace(/\.pdf$/i, '');
    const baseSegment = sanitizeFilenameSegment(withoutExtension, 'document', 60);
    const labelSegment = sanitizeFilenameSegment(slotLabel, 'slot', 60);
    return `${baseSegment}-${labelSegment}.pdf`;
}

async function toUint8Array(source) {
    if (source instanceof Uint8Array) return source;
    if (source instanceof ArrayBuffer) return new Uint8Array(source);
    if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    if (source && typeof source.arrayBuffer === 'function') {
        return new Uint8Array(await source.arrayBuffer());
    }
    throw new TypeError('PDF source must be a File, Blob, ArrayBuffer, or Uint8Array');
}

/**
 * Splits a multi-page PDF into one PDF `File` per assigned slot using `pdf-lib`,
 * keeping selected pages in their original ascending order.
 *
 * @param {File|Blob|Uint8Array|ArrayBuffer} pdfSource
 * @param {Array<{ code: string, pageNumbers: number[], label?: string }>} slotAssignments
 * @param {{ originalName?: string, slotLabelsByCode?: Map<string, string>|Record<string, string>, FileConstructor?: typeof File }} [options]
 * @returns {Promise<Array<{ code: string, file: File, pageNumbers: number[], byteLength: number }>>}
 */
export async function splitPdfBySlotAssignments(pdfSource, slotAssignments, options = {}) {
    const validAssignments = (Array.isArray(slotAssignments) ? slotAssignments : [])
        .filter((entry) => entry && typeof entry.code === 'string' && entry.code.trim() && Array.isArray(entry.pageNumbers) && entry.pageNumbers.length > 0);
    if (validAssignments.length === 0) {
        return [];
    }

    const bytes = await toUint8Array(pdfSource);
    const { PDFDocument } = await import('pdf-lib');
    const sourcePdf = await PDFDocument.load(bytes);
    const totalPages = sourcePdf.getPageCount();

    const originalName = options.originalName || (typeof pdfSource?.name === 'string' ? pdfSource.name : 'document.pdf');
    const labelsMap = options.slotLabelsByCode instanceof Map
        ? options.slotLabelsByCode
        : new Map(Object.entries(options.slotLabelsByCode || {}));
    const FileCtor = options.FileConstructor
        || (typeof pdfSource?.constructor === 'function' && typeof globalThis.File === 'function' && pdfSource instanceof Blob ? pdfSource.constructor : null)
        || globalThis.File;

    const results = [];
    for (const assignment of validAssignments) {
        const orderedPages = [...new Set(assignment.pageNumbers)]
            .filter((pageNumber) => Number.isInteger(pageNumber) && pageNumber >= 1 && pageNumber <= totalPages)
            .sort((a, b) => a - b);
        if (orderedPages.length === 0) continue;

        const targetPdf = await PDFDocument.create();
        const copiedPages = await targetPdf.copyPages(sourcePdf, orderedPages.map((pageNumber) => pageNumber - 1));
        for (const page of copiedPages) {
            targetPdf.addPage(page);
        }
        const outBytes = await targetPdf.save();
        const slotLabel = assignment.label || labelsMap.get(assignment.code) || assignment.code;
        const fileName = buildSplitPdfFileName(originalName, slotLabel);
        const file = new FileCtor([outBytes], fileName, { type: 'application/pdf' });
        results.push({
            code: assignment.code,
            file,
            pageNumbers: orderedPages,
            byteLength: outBytes.byteLength
        });
    }
    return results;
}
