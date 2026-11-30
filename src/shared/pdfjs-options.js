import { PDFJS_VERSION as CONFIGURED_PDFJS_VERSION } from '../config/pdfjs-version.js';

/** Must match the pdfjs-dist version pinned in package.json; served from /pdfjs-support/<version>/ by vite.config.js. */
export const PDFJS_VERSION = CONFIGURED_PDFJS_VERSION;

const PDFJS_SUPPORT_URL = `/pdfjs-support/${PDFJS_VERSION}`;

/**
 * Builds PDF.js getDocument options that load CMaps, standard fonts and WASM decoders
 * (JBIG2, OpenJPEG for JPEG 2000, QCMS) from our own origin. Without these, scanned,
 * CID-font and JPEG 2000 pages fail to decode and render as a white page.
 * @param {Record<string, unknown>} [extra] Caller-specific options such as `data` or `url`.
 * @returns {Record<string, unknown>}
 */
export function buildPdfJsDocumentOptions(extra = {}) {
    return {
        ...extra,
        cMapUrl: `${PDFJS_SUPPORT_URL}/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${PDFJS_SUPPORT_URL}/standard_fonts/`,
        wasmUrl: `${PDFJS_SUPPORT_URL}/wasm/`
    };
}
