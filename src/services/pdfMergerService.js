import { loadPdfJs } from './pdfjs-loader.js';
import { optimizeDocumentImage } from './optimize-document-image.js';
import { PDFDocument, PageSizes } from 'pdf-lib';
import { DOCUMENT_IMAGE_LONG_EDGE } from '../config/mobile-transfer-policy.js';
import { buildPdfJsDocumentOptions } from '../shared/pdfjs-options.js';

const A4_PORTRAIT = PageSizes.A4;
const A4_LANDSCAPE = [PageSizes.A4[1], PageSizes.A4[0]];
const PAGE_MARGIN = 20;
const YOKSIS_SAFE_LIMIT_BYTES = 9 * 1024 * 1024;
const INITIAL_COMPRESSION_PERCENT = 40;
const COMPRESSION_STEP_PERCENT = 5;
const MAX_COMPRESSION_PERCENT = 95;
// Encrypted sources are rasterized at a fixed, readable quality when no compression profile applies.
const ENCRYPTED_PDF_RASTER_PROFILE = Object.freeze({ dpi: 180, quality: 0.85 });

function readCompressionProfile(compressionPercent) {
    const step = (compressionPercent - INITIAL_COMPRESSION_PERCENT) / COMPRESSION_STEP_PERCENT;
    return {
        dpi: Math.max(60, Math.round(180 * (0.9 ** step))),
        quality: Math.max(0.18, Number((0.72 - (step * 0.06)).toFixed(2)))
    };
}

async function readBytes(input) {
    if (input instanceof Blob) return new Uint8Array(await input.arrayBuffer());
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    return new Uint8Array(input);
}

function getFilePayload(file) {
    if (file instanceof Blob) return file;
    const payload = file.bytes;
    if (payload instanceof Blob || payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) return payload;
    return file;
}

function getInputSize(file) {
    if (Number.isSafeInteger(file.size)) return file.size;
    const input = getFilePayload(file);
    if (input instanceof Blob) return input.size;
    return input.byteLength ?? 0;
}

async function ensureJpegBytes(bytesOrBlob, mediaType = 'image/jpeg', profile) {
    const blob = bytesOrBlob instanceof Blob ? bytesOrBlob : new Blob([bytesOrBlob], { type: mediaType });
    const longEdge = profile ? Math.round(DOCUMENT_IMAGE_LONG_EDGE * profile.dpi / 300) : DOCUMENT_IMAGE_LONG_EDGE;
    // The first fast pass keeps small in-bounds JPEGs untouched; only later size-driven passes force re-encoding.
    const optimized = await optimizeDocumentImage(blob, { longEdge, quality: profile?.quality, forceCompression: Boolean(profile) && !profile.initial });
    return new Uint8Array(await optimized.arrayBuffer());
}

function getPageSize(width, height) {
    const ratio = width / height;
    const isLandscape = ratio > 1;
    const [pageWidth, pageHeight] = isLandscape ? A4_LANDSCAPE : A4_PORTRAIT;
    const maxWidth = pageWidth - PAGE_MARGIN * 2;
    const maxHeight = pageHeight - PAGE_MARGIN * 2;
    const scale = Math.min(maxWidth / width, maxHeight / height, 1);
    return { pageWidth, pageHeight, drawWidth: width * scale, drawHeight: height * scale };
}

async function appendJpegToPdf(pdfDoc, jpegBytes) {
    const image = await pdfDoc.embedJpg(jpegBytes);
    const { pageWidth, pageHeight, drawWidth, drawHeight } = getPageSize(image.width, image.height);
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    page.drawImage(image, { x: (pageWidth - drawWidth) / 2, y: (pageHeight - drawHeight) / 2, width: drawWidth, height: drawHeight });
}

async function rasterizePdfPages(bytes, fileName, profile, onProgress) {
    const pdfjs = await loadPdfJs();
    const loadingTask = pdfjs.getDocument(buildPdfJsDocumentOptions({ data: bytes }));
    const pages = [];
    try {
        const sourcePdf = await loadingTask.promise;
        for (let pageNumber = 1; pageNumber <= sourcePdf.numPages; pageNumber += 1) {
            onProgress?.({ message: `${fileName}: sayfa ${pageNumber}/${sourcePdf.numPages} sıkıştırılıyor…` });
            pages.push(await rasterizePage(sourcePdf, pageNumber, profile, fileName));
        }
        return pages;
    } catch (error) {
        console.error('PDF input could not be rendered.', { errorName: error.name });
        throw new Error(`${fileName} okunamadı; hiçbir belge atlanarak PDF oluşturulmadı.`, { cause: error });
    } finally {
        await loadingTask.destroy?.();
    }
}

const BLANK_CHANNEL_MIN_VALUE = 250;
const BLANK_MIN_WHITE_RATIO = 0.999;

/**
 * Reports whether a rendered canvas is (almost) entirely white. Pixels are read from the canvas itself,
 * so tainted, zero-sized or otherwise unreadable canvases return false: uncertainty never flags a page.
 * @param {HTMLCanvasElement|{ width: number, height: number, getContext?: Function }} canvas
 * @returns {boolean}
 */
export function isCanvasMostlyBlank(canvas) {
    try {
        const width = canvas?.width ?? 0;
        const height = canvas?.height ?? 0;
        if (!(width > 0 && height > 0)) return false;
        const context = canvas.getContext?.('2d');
        if (typeof context?.getImageData !== 'function') return false;
        const { data } = context.getImageData(0, 0, width, height);
        const pixelCount = width * height;
        let whitePixels = 0;
        for (let index = 0; index < pixelCount; index += 1) {
            const offset = index * 4;
            if (data[offset] >= BLANK_CHANNEL_MIN_VALUE
                && data[offset + 1] >= BLANK_CHANNEL_MIN_VALUE
                && data[offset + 2] >= BLANK_CHANNEL_MIN_VALUE) whitePixels += 1;
        }
        return whitePixels / pixelCount >= BLANK_MIN_WHITE_RATIO;
    } catch {
        return false;
    }
}

/** A page with no painting operators is legitimately blank; anything else that renders white is suspicious. */
async function pageHasPaintingOperators(page) {
    try {
        const operatorList = await page.getOperatorList();
        return operatorList.fnArray.length > 0;
    } catch {
        return true;
    }
}

async function rasterizePage(sourcePdf, pageNumber, profile, fileName = 'Belge') {
    const page = await sourcePdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: profile.dpi / 72 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    try {
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        // A page that paints content but renders white usually means a decoder (JBIG2/JPEG 2000/CID font) failed.
        // Stop the merge instead of silently producing a blank page.
        if (isCanvasMostlyBlank(canvas) && await pageHasPaintingOperators(page)) {
            throw new Error(`${fileName} sayfa ${pageNumber} görüntülenemedi (boş beyaz çıktı); hiçbir belge atlanarak PDF oluşturulmadı.`);
        }
        const blob = await canvasToJpeg(canvas, profile.quality);
        const size = page.getViewport({ scale: 1 });
        return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: size.width, height: size.height };
    } finally {
        page.cleanup?.();
        canvas.width = 0;
        canvas.height = 0;
    }
}

async function appendRasterizedPages(pdfDoc, pages) {
    for (const { jpeg, width, height } of pages) {
        const image = await pdfDoc.embedJpg(jpeg);
        const outputPage = pdfDoc.addPage([width, height]);
        outputPage.drawImage(image, { x: 0, y: 0, width, height });
    }
}

/**
 * Appends a source PDF's pages. Unencrypted pages are copied losslessly. ignoreEncryption lets pdf-lib load an encrypted
 * file but does not decrypt it, so copying its pages would write still-encrypted streams (blank or corrupt output);
 * encrypted sources are therefore always rasterized through pdf.js, unless the caller explicitly refused rasterization.
 * @returns {Promise<{ rasterized: boolean }>}
 */
async function appendVectorPdf(pdfDoc, bytes, fileName, { profile, onProgress, allowEncryptedRasterize }) {
    let sourcePdf;
    try {
        sourcePdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
    } catch (error) {
        console.error('PDF input could not be read.', { errorName: error.name });
        throw new Error(`${fileName} okunamadı; hiçbir belge atlanarak PDF oluşturulmadı.`, { cause: error });
    }
    if (sourcePdf.isEncrypted) {
        if (!allowEncryptedRasterize) {
            throw new Error(`${fileName} şifreli bir PDF; rasterizePdfs: false ile birleştirilemedi, hiçbir belge atlanarak PDF oluşturulmadı.`);
        }
        const pages = await rasterizePdfPages(bytes, fileName, profile || ENCRYPTED_PDF_RASTER_PROFILE, onProgress);
        await appendRasterizedPages(pdfDoc, pages);
        return { rasterized: true };
    }
    try {
        const pages = await pdfDoc.copyPages(sourcePdf, sourcePdf.getPageIndices());
        pages.forEach(page => pdfDoc.addPage(page));
    } catch (error) {
        console.error('PDF input could not be read.', { errorName: error.name });
        throw new Error(`${fileName} okunamadı; hiçbir belge atlanarak PDF oluşturulmadı.`, { cause: error });
    }
    return { rasterized: false };
}

function canvasToJpeg(canvas, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PDF sayfası görüntüye dönüştürülemedi.')), 'image/jpeg', quality);
    });
}

function isPdfFile(file) {
    return (file.mediaType || file.type || '').toLowerCase().includes('pdf') || (file.name || '').toLowerCase().endsWith('.pdf');
}

const IMAGE_PREPARATION_CONCURRENCY = 3;

/** Runs async jobs with a small concurrency cap so decoding overlaps without exhausting phone memory. */
function createLimiter(limit) {
    let active = 0;
    const queue = [];
    const next = () => {
        if (active >= limit || queue.length === 0) return;
        active += 1;
        const { job, resolve, reject } = queue.shift();
        job().then(resolve, reject).finally(() => { active -= 1; next(); });
    };
    return (job) => new Promise((resolve, reject) => { queue.push({ job, resolve, reject }); next(); });
}

async function buildPdf(files, profile, onProgress, options) {
    const mergedPdf = await PDFDocument.create();
    // Browsers decode and encode images off the main thread, so preparing photos concurrently shortens the wait;
    // pages are still embedded strictly in the selected order.
    const limit = createLimiter(IMAGE_PREPARATION_CONCURRENCY);
    let aborted = false;
    const preparedImages = new Map();
    files.forEach((file, index) => {
        if (isPdfFile(file)) {
            if (!(profile && options.rasterizePdfs !== false)) return;
            const rasterJob = limit(async () => {
                if (aborted) return null;
                return rasterizePdfPages(await readBytes(getFilePayload(file)), file.name || 'Belge', profile, onProgress);
            });
            rasterJob.catch(() => {});
            preparedImages.set(index, rasterJob);
            return;
        }
        const mediaType = (file.mediaType || file.type || '').toLowerCase();
        const job = limit(async () => {
            if (aborted) return null;
            return ensureJpegBytes(await readBytes(getFilePayload(file)), mediaType, profile);
        });
        job.catch(() => {});
        preparedImages.set(index, job);
    });
    let rasterizedPdfs = false;
    try {
        for (let index = 0; index < files.length; index += 1) {
            const file = files[index];
            const fileName = file.name || 'Belge';
            const isPdf = isPdfFile(file);
            onProgress?.({ current: index + 1, total: files.length, message: `İşleniyor (${index + 1}/${files.length}): ${fileName}` });
            if (isPdf) {
                if (profile && options.rasterizePdfs !== false) {
                    await appendRasterizedPages(mergedPdf, await preparedImages.get(index));
                    rasterizedPdfs = true;
                } else {
                    const outcome = await appendVectorPdf(mergedPdf, await readBytes(getFilePayload(file)), fileName, {
                        profile,
                        onProgress,
                        allowEncryptedRasterize: options.allowEncryptedRasterize === true
                    });
                    rasterizedPdfs ||= outcome.rasterized;
                }
            } else {
                await appendJpegToPdf(mergedPdf, await preparedImages.get(index));
            }
        }
    } catch (error) {
        aborted = true;
        throw error;
    }
    if (mergedPdf.getPageCount() === 0) throw new Error('Hiçbir geçerli sayfa birleştirilemedi.');
    return { bytes: await mergedPdf.save({ useObjectStreams: true }), rasterizedPdfs };
}

/**
 * Builds an ordered PDF, preserving source PDF pages unless staged compression is needed to meet the YÖKSİS size limit.
 * Encrypted PDFs are never copied as-is: they are rasterized, or the call throws when `rasterizePdfs: false` was passed.
 * @param {Array<{ name?: string, bytes?: Uint8Array|ArrayBuffer|Blob, mediaType?: string, type?: string, size?: number, isValidatedTransferPhoto?: boolean }|Blob>} files
 * @param {(progress: { current?: number, total?: number, message: string }) => void} [onProgress]
 * @param {{ rasterizePdfs?: boolean }} [options]
 * @returns {Promise<{ bytes: Uint8Array, metrics: { inputBytes: number, outputBytes: number, ratio: number, targetReached: boolean, yoksisLimitReached: boolean, rasterizedPdfs: boolean, compressionPercent: number|null, warning: string|null }}>}
 */
export async function mergeDocumentsToPdf(files, onProgress, options = {}) {
    if (!Array.isArray(files) || files.length === 0) throw new Error('Birleştirilecek dosya bulunamadı.');
    const inputBytes = files.reduce((total, file) => total + getInputSize(file), 0);
    const containsPdf = files.some(isPdfFile);
    const containsImages = files.some(file => !isPdfFile(file));
    const initialProfile = containsImages ? { ...readCompressionProfile(INITIAL_COMPRESSION_PERCENT), initial: true } : null;
    // The internal first pass copies unencrypted PDFs (rasterizePdfs is false there). Whether the caller refused
    // rasterization is kept separately, so an encrypted source is still rasterized when the caller did not refuse it.
    const initialOptions = { rasterizePdfs: false, allowEncryptedRasterize: options.rasterizePdfs !== false };
    let bytes = null;
    let rasterizedPdfs = false;
    let compressionPercent = containsImages ? INITIAL_COMPRESSION_PERCENT : null;
    try {
        onProgress?.({ message: containsImages
            ? `PDF hızlıca birleştiriliyor; görseller için %${INITIAL_COMPRESSION_PERCENT} kademesi uygulanıyor…`
            : 'PDF sayfaları korunarak hızlıca birleştiriliyor…' });
        const initialPass = await buildPdf(files, initialProfile, onProgress, initialOptions);
        bytes = initialPass.bytes;
        rasterizedPdfs = initialPass.rasterizedPdfs;
    } catch (error) {
        if (!containsPdf || options.rasterizePdfs === false) throw error;
    }
    if (!bytes || bytes.byteLength > YOKSIS_SAFE_LIMIT_BYTES) {
        const canRasterizePdfs = options.rasterizePdfs !== false;
        const firstCompressionPercent = containsPdf && canRasterizePdfs
            ? INITIAL_COMPRESSION_PERCENT
            : INITIAL_COMPRESSION_PERCENT + COMPRESSION_STEP_PERCENT;
        for (let level = firstCompressionPercent; level <= MAX_COMPRESSION_PERCENT; level += COMPRESSION_STEP_PERCENT) {
            if (!containsImages && (!containsPdf || !canRasterizePdfs)) break;
            onProgress?.({ message: `PDF 10 MB sınırını aşıyor; %${level} sıkıştırma kademesi deneniyor…` });
            const compressionPass = await buildPdf(files, readCompressionProfile(level), onProgress,
                { ...options, rasterizePdfs: canRasterizePdfs, allowEncryptedRasterize: canRasterizePdfs });
            bytes = compressionPass.bytes;
            rasterizedPdfs = compressionPass.rasterizedPdfs;
            compressionPercent = level;
            if (bytes.byteLength <= YOKSIS_SAFE_LIMIT_BYTES) break;
        }
    }
    if (!bytes) throw new Error('PDF oluşturulamadı.');
    const ratio = inputBytes > 0 ? bytes.byteLength / inputBytes : 1;
    const yoksisLimitReached = bytes.byteLength <= YOKSIS_SAFE_LIMIT_BYTES;
    const targetReached = yoksisLimitReached;
    const warning = targetReached ? null
        : `%${MAX_COMPRESSION_PERCENT} sıkıştırma kademesinde de PDF 10 MB sınırının altına inmedi. Sayfa sayısını azaltıp tekrar deneyin.`;
    return {
        bytes,
        metrics: {
            inputBytes,
            outputBytes: bytes.byteLength,
            ratio,
            targetReached,
            yoksisLimitReached,
            rasterizedPdfs,
            compressionPercent,
            warning
        }
    };
}

/** Downloads a Uint8Array or Blob as a file in the browser. */
export function downloadPdfFile(pdfBytesOrBlob, filename = 'birlestirilmis_belgeler.pdf') {
    const blob = pdfBytesOrBlob instanceof Blob ? pdfBytesOrBlob : new Blob([pdfBytesOrBlob], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
