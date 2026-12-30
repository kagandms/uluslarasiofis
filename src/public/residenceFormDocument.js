/** Reads and assembles the residence form document in the student's browser. */

import {
    acceptUnknownText,
    arrangeResidenceFormPages,
    describeResidenceFormPage,
    needsPictureCheck,
    summarizeResidenceFormPages
} from '../shared/residenceFormPages.js';
import { readPdfPagesWithPositions } from './bulkDocumentText.js';

const FORM_FILE_NAME = 'residence_application_form_sayfalar.pdf';
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_SOURCE_BYTES = 100 * 1024 * 1024;
const PAGE_SIZE_A4 = Object.freeze([595.28, 841.89]);
// Tried in order until the document fits. Four phone photos fit with the first one.
const PHOTO_PROFILES = Object.freeze([
    { longEdge: 2480, quality: 0.82 },
    { longEdge: 2300, quality: 0.7 },
    { longEdge: 2000, quality: 0.6 },
    { longEdge: 1700, quality: 0.5 },
    { longEdge: 1400, quality: 0.45 }
]);
const PHOTO_PAGE = describeResidenceFormPage(null);
// Pages beyond the reader's limit: a file that long is not a form, so they count as another document.
const UNREAD_PAGE = Object.freeze({ hasText: true, isForm: false, label: null });

class ResidenceFormError extends Error {
    constructor(code, cause) {
        super(code, { cause });
        this.code = code;
    }
}

function isPdf(file) {
    return file?.type === 'application/pdf' || (!file?.type && /\.pdf$/i.test(file?.name || ''));
}

/** PDF.js does not work on every device. Its pages are then only counted, like a scan, so that no student is stuck. */
async function describeWithoutPdfJs(file, status) {
    let PDFDocument;
    try {
        ({ PDFDocument } = await import('pdf-lib'));
    } catch {
        // Neither library could be loaded: the connection failed, not the file.
        return { status, descriptors: [] };
    }
    try {
        const source = await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true, updateMetadata: false });
        return { status: 'ok', descriptors: Array(source.getPageCount()).fill(PHOTO_PAGE) };
    } catch {
        return { status: 'corrupt', descriptors: [] };
    }
}

/**
 * Tells which form pages a chosen file holds. A photo is one page without text.
 * @param {File} file
 * @param {{ loadPdfJs?: () => Promise<object>, signal?: AbortSignal, isAccepted?: boolean }} [options]
 *   `isAccepted`: the file already is the student's form document, so its pages with unknown text count as scans.
 * @returns {Promise<{ status: string, descriptors: object[], summary: object|null }>} `summary` is null unless status is 'ok'.
 */
export async function inspectResidenceFormFile(file, { loadPdfJs, signal, isAccepted = false } = {}) {
    if (IMAGE_TYPES.has(file?.type)) {
        return { status: 'ok', descriptors: [PHOTO_PAGE], summary: summarizeResidenceFormPages([PHOTO_PAGE]) };
    }
    const { status: readStatus, pageCount, pages } = await readPdfPagesWithPositions(file, { loadPdfJs, signal, needsPictureCheck });
    let status = readStatus;
    let descriptors = pages.map(describeResidenceFormPage);
    while (descriptors.length < pageCount) descriptors.push(UNREAD_PAGE);
    if (status === 'timeout' || status === 'unavailable') ({ status, descriptors } = await describeWithoutPdfJs(file, status));
    if (status !== 'ok') return { status, descriptors: [], summary: null };
    if (isAccepted) descriptors = acceptUnknownText(descriptors);
    return { status, descriptors, summary: summarizeResidenceFormPages(descriptors) };
}

async function readFormPages(file, options) {
    const { status, descriptors } = await inspectResidenceFormFile(file, options);
    if (status === 'encrypted' || status === 'corrupt') throw new ResidenceFormError('INVALID_FILE');
    if (status !== 'ok') throw new ResidenceFormError('MULTI_FILE_PROCESSING_FAILED');
    return descriptors.map((descriptor, index) => ({ file, index, pageCount: descriptors.length, descriptor }));
}

function summarizeAccepted(descriptors) {
    return summarizeResidenceFormPages(acceptUnknownText(descriptors));
}

/** The one PDF that already is the wanted document, page for page. */
function findUntouchedPdf(pages) {
    const [{ file, pageCount }] = pages;
    const isWhole = pages.length === pageCount && pages.every((page, index) => page.file === file && page.index === index);
    return isWhole && isPdf(file) ? file : null;
}

/** Decodes a photo the way it is shown to the student, with its EXIF rotation applied. */
async function decodePhoto(file, document) {
    if (typeof globalThis.createImageBitmap === 'function') {
        try {
            const image = await globalThis.createImageBitmap(file, { imageOrientation: 'from-image' });
            return { image, width: image.width, height: image.height, release: () => image.close() };
        } catch {
            // Some phones decode a format only through an image element.
        }
    }
    const image = document.createElement('img');
    const url = URL.createObjectURL(file);
    try {
        image.src = url;
        await image.decode();
        return { image, width: image.naturalWidth, height: image.naturalHeight, release: () => URL.revokeObjectURL(url) };
    } catch (error) {
        URL.revokeObjectURL(url);
        throw new ResidenceFormError('INVALID_FILE', error);
    }
}

async function encodePhoto(file, { longEdge, quality }, document) {
    const { image, width, height, release } = await decodePhoto(file, document);
    const canvas = document.createElement('canvas');
    try {
        const scale = Math.min(1, longEdge / Math.max(width, height));
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const context = canvas.getContext('2d');
        // Transparent PNG areas would turn black in a JPEG.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
        if (!blob) throw new ResidenceFormError('MULTI_FILE_PROCESSING_FAILED');
        return new Uint8Array(await blob.arrayBuffer());
    } finally {
        release();
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function addPhotoPage(output, bytes) {
    const image = await output.embedJpg(bytes);
    const [pageWidth, pageHeight] = image.width > image.height ? [...PAGE_SIZE_A4].reverse() : PAGE_SIZE_A4;
    const scale = Math.min(pageWidth / image.width, pageHeight / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    output.addPage([pageWidth, pageHeight])
        .drawImage(image, { x: (pageWidth - width) / 2, y: (pageHeight - height) / 2, width, height });
}

/** Redraws every PDF page as a picture and shrinks it. Its text is lost, so this is only for files that leave no other way. */
async function rasterizePdf(file) {
    const { mergeDocumentsToPdf } = await import('../services/pdfMergerService.js');
    return (await mergeDocumentsToPdf([file])).bytes;
}

/** pdf-lib cannot decrypt: copying pages of a PDF with an owner password would give blank pages. */
async function openPdfSource(PDFDocument, file) {
    try {
        const source = await PDFDocument.load(await file.arrayBuffer(), { ignoreEncryption: true });
        if (!source.isEncrypted) return { source, isRasterized: false };
    } catch {
        // PDF.js opened this file, so its pages can still be drawn.
    }
    return { source: await PDFDocument.load(await rasterizePdf(file)), isRasterized: true };
}

async function openPdfSources(PDFDocument, pages) {
    const sources = new Map();
    for (const { file } of pages) {
        if (isPdf(file) && !sources.has(file)) sources.set(file, await openPdfSource(PDFDocument, file));
    }
    return sources;
}

async function buildFormPdf(PDFDocument, pages, sources, profile, document) {
    const output = await PDFDocument.create();
    const copied = new Map();
    // One call per source keeps fonts and pictures shared between its pages.
    for (const [file, { source }] of sources) {
        const wanted = pages.filter((page) => page.file === file);
        const copies = await output.copyPages(source, wanted.map(({ index }) => index));
        wanted.forEach((page, index) => copied.set(page, copies[index]));
    }
    for (const page of pages) {
        if (copied.has(page)) output.addPage(copied.get(page));
        else await addPhotoPage(output, await encodePhoto(page.file, profile, document));
    }
    return output.save();
}

async function assembleForm(pages, maxByteSize, document) {
    const { PDFDocument } = await import('pdf-lib');
    const sources = await openPdfSources(PDFDocument, pages);
    const profiles = pages.some(({ file }) => !isPdf(file)) ? PHOTO_PROFILES : PHOTO_PROFILES.slice(0, 1);
    let largest = null;
    for (const profile of profiles) {
        const bytes = await buildFormPdf(PDFDocument, pages, sources, profile, document);
        if (bytes.byteLength <= maxByteSize) {
            return { bytes, isRasterized: (page) => sources.get(page.file)?.isRasterized === true };
        }
        largest ??= bytes;
    }
    if (sources.size > 0) {
        let bytes;
        try {
            // From the sharpest version: the pages are compressed once more here.
            bytes = await rasterizePdf(new File([largest], FORM_FILE_NAME, { type: 'application/pdf' }));
        } catch (error) {
            throw new ResidenceFormError('FILE_TOO_LARGE', error);
        }
        if (bytes.byteLength <= maxByteSize) return { bytes, isRasterized: () => true };
    }
    throw new ResidenceFormError('FILE_TOO_LARGE');
}

/**
 * Builds the form document from the chosen files. A PDF that is already right is returned as the same File object.
 * @param {{
 *   baseFile?: File|null, addedFiles: File[], mode: 'replace'|'add'|'code-page', maxByteSize: number,
 *   loadPdfJs?: () => Promise<object>, document?: Document
 * }} options `baseFile` is the uploaded form. 'replace' uses only the added files, 'add' completes the base, 'code-page' puts the added page in place of page 1.
 * @returns {Promise<{ file: File, summary: object, notices: string[] }>}
 * @throws {Error} With `code` FILE_TOO_LARGE, INVALID_FILE or MULTI_FILE_PROCESSING_FAILED. `isOtherDocument` is set when
 *   the files could be read but hold no page of the form.
 */
export async function composeResidenceForm({
    baseFile = null, addedFiles, mode, maxByteSize, loadPdfJs, document = globalThis.document
}) {
    const files = [...(mode === 'replace' || !baseFile ? [] : [baseFile]), ...(addedFiles || [])];
    if (!addedFiles?.length || files.some((file) => !(file?.size > 0) || !(isPdf(file) || IMAGE_TYPES.has(file.type)))) {
        throw new ResidenceFormError('INVALID_FILE');
    }
    if (files.reduce((total, file) => total + file.size, 0) > MAX_SOURCE_BYTES) throw new ResidenceFormError('FILE_TOO_LARGE');

    try {
        const pageLists = [];
        for (const file of files) {
            pageLists.push(await readFormPages(file, { loadPdfJs, isAccepted: file === baseFile }));
        }
        const basePages = files.length > addedFiles.length ? pageLists.shift() : [];
        const arranged = arrangeResidenceFormPages({ basePages, addedFiles: pageLists, mode });
        if (!arranged) throw Object.assign(new ResidenceFormError('INVALID_FILE'), { isOtherDocument: mode !== 'code-page' });
        const { pages, notices } = arranged;

        const untouched = findUntouchedPdf(pages);
        if (untouched && untouched.size <= maxByteSize) {
            return { file: untouched, summary: summarizeAccepted(pages.map(({ descriptor }) => descriptor)), notices };
        }
        const { bytes, isRasterized } = await assembleForm(pages, maxByteSize, document);
        // The summary describes the new file: a redrawn page has lost its printed number.
        const descriptors = pages.map((page) => (isRasterized(page) ? PHOTO_PAGE : page.descriptor));
        return {
            file: new File([bytes], FORM_FILE_NAME, { type: 'application/pdf' }),
            summary: summarizeAccepted(descriptors),
            notices
        };
    } catch (error) {
        if (error instanceof ResidenceFormError) throw error;
        throw new ResidenceFormError('MULTI_FILE_PROCESSING_FAILED', error);
    }
}
