import { ApiError } from './errors.js';
import { requireScannerIdentifier } from './scanner-policy.js';
import { DETECTION_CONFIDENCE_THRESHOLD, detectDocumentKind } from '../../shared/documentKindDetector.js';
import { evaluateDocumentPreReview } from '../../shared/documentPreReviewRules.js';

export const MAX_OCR_BODY_BYTES = 256 * 1024;
const MAX_TEXT_CHARS = 40_000;
const MIN_TEXT_CHARS = 20;
const BODY_KEYS = 'engine,page_count,runner_id,sha256,text';

/** Validates one OCR reading. @param {object} body Request body. @returns {object} The same reading. @throws {ApiError} Malformed input. */
export function validateOfficeOcr(body) {
    const isValid = Object.keys(body).sort().join(',') === BODY_KEYS
        && typeof body.sha256 === 'string' && /^[a-f0-9]{64}$/.test(body.sha256)
        && typeof body.engine === 'string' && /^[\w.-]{1,64}$/.test(body.engine)
        && Number.isInteger(body.page_count) && body.page_count >= 1 && body.page_count <= 1000
        && typeof body.text === 'string' && body.text.length <= MAX_TEXT_CHARS;
    if (!isValid) throw new ApiError(400, 'INVALID_SCANNER_INPUT', 'Tarama isteği doğrulanamadı.');
    requireScannerIdentifier(body.runner_id);
    return body;
}

/**
 * Reduces OCR text to facts that hold no personal data: the recognised kind and the rule codes it triggers.
 * @param {{ text: string, page_count: number }} reading Validated reading.
 * @param {{ code: string, application_type: string }} document Slot the file was uploaded to.
 * @returns {{ hasText: boolean, detectedKind: string|null, flagCodes: string[] }}
 */
export function summarizeOfficeOcr({ text, page_count: pageCount }, { code, application_type: applicationType }) {
    if (text.trim().length < MIN_TEXT_CHARS) return { hasText: false, detectedKind: null, flagCodes: [] };
    const detection = detectDocumentKind({ text, pageCount });
    // Host and student Yerleşim Yeri certificates share one e-Devlet template, so that match is not a mismatch.
    const isSharedTemplate = code === 'host_residence_certificate' && detection.kind === 'address_residence_certificate';
    const isConfident = detection.kind && detection.confidence >= DETECTION_CONFIDENCE_THRESHOLD;
    const detectedKind = isConfident ? (isSharedTemplate ? code : detection.kind) : null;
    const { flags } = evaluateDocumentPreReview({
        code, pageCount, extractedText: text, ...(detectedKind ? { detectedKind } : {})
    }, { applicationType });
    return { hasText: true, detectedKind, flagCodes: [...new Set(flags.map((flag) => flag.code))] };
}
