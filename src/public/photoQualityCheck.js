/**
 * On-device blur check for photographed residence forms.
 * Decodes small, draws a grayscale copy capped at `PHOTO_QUALITY_LONG_EDGE`, lazily loads `src/shared/photoQuality.js`,
 * releases decoded bitmaps and canvases immediately, and resolves to `{ isBlurred: false }` on any failure or timeout.
 */

const DEFAULT_TIMEOUT_MS = 3000;
const JPEG_SOF_MASK = 0xf0;

function readUint16BE(bytes, offset) {
    return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint16LE(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8);
}

function readUint32BE(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function readUint24LE(bytes, offset) {
    return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

/** Reads raw pixel dimensions from a PNG, WebP or JPEG header so small photos are not upscaled during bitmap resize. */
function readImageDimensions(bytes) {
    if (bytes.length < 24) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) };
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
        && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
        if (bytes.length >= 30 && bytes[12] === 0x56 && bytes[13] === 0x50 && bytes[14] === 0x38) {
            if (bytes[15] === 0x58) return { width: readUint24LE(bytes, 24) + 1, height: readUint24LE(bytes, 27) + 1 };
            if (bytes[15] === 0x20) return { width: readUint16LE(bytes, 26) & 0x3fff, height: readUint16LE(bytes, 28) & 0x3fff };
            if (bytes[15] === 0x4c) {
                const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
                return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
            }
        }
        return null;
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
        let offset = 2;
        while (offset + 8 < bytes.length) {
            if (bytes[offset] !== 0xff) break;
            while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
            if (offset >= bytes.length) break;
            const marker = bytes[offset];
            offset += 1;
            if (marker === 0xd9 || marker === 0xda) break;
            if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) continue;
            if (offset + 2 > bytes.length) break;
            const length = readUint16BE(bytes, offset);
            if ((marker & JPEG_SOF_MASK) === 0xc0 && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                if (offset + 7 <= bytes.length) {
                    return { width: readUint16BE(bytes, offset + 5), height: readUint16BE(bytes, offset + 3) };
                }
                break;
            }
            offset += length;
        }
    }
    return null;
}

/** Pixel size from the file header, before any EXIF rotation; null when it is unknown. */
export async function readFileDimensions(file) {
    try {
        if (typeof file.slice !== 'function') return null;
        const head = file.slice(0, 65536);
        if (typeof head.arrayBuffer !== 'function') return null;
        return readImageDimensions(new Uint8Array(await head.arrayBuffer()));
    } catch {
        return null;
    }
}

async function openWithBitmap(file, longEdge) {
    if (typeof globalThis.createImageBitmap !== 'function') return null;
    const dimensions = await readFileDimensions(file);
    const attempts = [{ imageOrientation: 'from-image' }, undefined];
    if (dimensions && Math.max(dimensions.width, dimensions.height) > longEdge) {
        const resize = dimensions.width >= dimensions.height
            ? { resizeWidth: longEdge, resizeQuality: 'medium' }
            : { resizeHeight: longEdge, resizeQuality: 'medium' };
        attempts.unshift({ imageOrientation: 'from-image', ...resize });
    }
    for (const options of attempts) {
        try {
            const bitmap = options
                ? await globalThis.createImageBitmap(file, options)
                : await globalThis.createImageBitmap(file);
            return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close?.() };
        } catch {
            // Try simpler decode options before falling back to an image element.
        }
    }
    return null;
}

async function openWithImageElement(file, document, signal) {
    const view = document?.defaultView || globalThis;
    const URLApi = view.URL || globalThis.URL;
    if (!document || typeof URLApi?.createObjectURL !== 'function') throw new Error('Image decoding unavailable');
    const url = URLApi.createObjectURL(file);
    const release = () => URLApi.revokeObjectURL?.(url);
    const image = document.createElement('img');
    try {
        image.decoding = 'async';
        image.src = url;
        if (typeof image.decode === 'function') {
            await image.decode();
        } else {
            await new Promise((resolve, reject) => {
                const onAbort = () => {
                    image.onload = null;
                    image.onerror = null;
                    image.src = '';
                    reject(new Error('Aborted'));
                };
                if (signal?.aborted) {
                    onAbort();
                    return;
                }
                signal?.addEventListener('abort', onAbort, { once: true });
                image.onload = () => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve();
                };
                image.onerror = (event) => {
                    signal?.removeEventListener('abort', onAbort);
                    reject(event);
                };
            });
        }
        return { image, width: image.naturalWidth, height: image.naturalHeight, release };
    } catch (error) {
        release();
        throw error;
    }
}

/** Decodes a photo upright, no larger than about `longEdge` where the browser can do that. */
export async function decodePhoto(file, longEdge, document, signal) {
    return (await openWithBitmap(file, longEdge)) || openWithImageElement(file, document, signal);
}

/** Small grey copy of a decoded photo; null when the canvas is not available. */
export function toGrayscale({ image, width, height }, longEdge, document) {
    if (!width || !height || !document) return null;
    const maxEdge = Math.max(width, height);
    const scale = maxEdge > longEdge ? longEdge / maxEdge : 1;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    try {
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return null;
        context.fillStyle = '#fff';
        context.fillRect(0, 0, targetWidth, targetHeight);
        context.drawImage(image, 0, 0, targetWidth, targetHeight);
        const { data } = context.getImageData(0, 0, targetWidth, targetHeight);
        const pixelCount = targetWidth * targetHeight;
        const gray = new Uint8Array(pixelCount);
        for (let i = 0, p = 0; i < pixelCount; i += 1, p += 4) {
            gray[i] = (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2] + 128) >> 8;
        }
        return { gray, width: targetWidth, height: targetHeight };
    } finally {
        canvas.width = 0;
        canvas.height = 0;
    }
}

function isGrayBuffer(value) {
    return value instanceof Uint8Array || value instanceof Uint8ClampedArray;
}

/**
 * Checks whether a photo File/Blob looks too blurred for OCR, completely on the device.
 * Never throws and never contacts the server; any failure or timeout resolves to `{ isBlurred: false }`.
 * @param {Blob|File} file
 * @param {object} [options]
 * @param {Document} [options.document]
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeoutMs]
 * @param {(file: Blob, context: { document: Document, signal: AbortSignal, maxLongEdge: number }) => Promise<object|null>} [options.decode]
 * @param {(input: { gray: Uint8Array|Uint8ClampedArray, width: number, height: number }) => { isBlurred: boolean }|Promise<{ isBlurred: boolean }>} [options.assess]
 * @returns {Promise<{ isBlurred: boolean }>}
 */
export async function checkPhotoQuality(file, options = {}) {
    const {
        document = globalThis.document,
        signal,
        timeoutMs = DEFAULT_TIMEOUT_MS,
        decode,
        assess
    } = options;
    if (!file || signal?.aborted) return { isBlurred: false };

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    let timer;
    const limit = new Promise((resolve) => {
        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                controller.abort();
                resolve({ isBlurred: false });
            }, timeoutMs);
        }
    });

    const runCheck = async () => {
        let decoded = null;
        try {
            const { PHOTO_QUALITY_LONG_EDGE, assessPhotoQuality } = await import('../shared/photoQuality.js');
            if (controller.signal.aborted) return { isBlurred: false };
            decoded = decode
                ? await decode(file, { document, signal: controller.signal, maxLongEdge: PHOTO_QUALITY_LONG_EDGE })
                : await decodePhoto(file, PHOTO_QUALITY_LONG_EDGE, document, controller.signal);
            if (controller.signal.aborted || !decoded) return { isBlurred: false };
            const input = isGrayBuffer(decoded.gray)
                ? { gray: decoded.gray, width: decoded.width, height: decoded.height }
                : toGrayscale(decoded, PHOTO_QUALITY_LONG_EDGE, document);
            if (controller.signal.aborted || !input) return { isBlurred: false };
            const assessor = assess || assessPhotoQuality;
            const result = await assessor(input);
            return { isBlurred: Boolean(result?.isBlurred) };
        } catch {
            return { isBlurred: false };
        } finally {
            decoded?.release?.();
        }
    };

    try {
        return await (timeoutMs > 0 ? Promise.race([runCheck(), limit]) : runCheck());
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
    }
}
