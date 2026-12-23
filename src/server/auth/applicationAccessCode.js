import { createTrackingReference, readIstanbulDay } from '../domain/physical-tracking-policy.js';
import { parseApplicationReference } from '../../shared/applicationReference.js';

const encoder = new TextEncoder();

/**
 * Normalizes an application reference number to its stored form; spaces and dashes may be missing or misplaced.
 * @param {string} reference Raw user input.
 * @returns {string} Canonical reference, or the trimmed uppercase input when it is not a valid code.
 */
export function normalizeApplicationReference(reference) {
    if (typeof reference !== 'string') return '';
    return parseApplicationReference(reference)?.reference ?? reference.trim().toUpperCase();
}

/**
 * Checks if a string is a canonical application reference: `ITU-YY-XXXXXXX`, or the older `ITU-XXXX-XXXX`.
 * @param {string} reference Candidate string.
 * @returns {boolean} True if format matches.
 */
export function isValidApplicationReference(reference) {
    if (typeof reference !== 'string') return false;
    return parseApplicationReference(reference)?.reference === reference.trim().toUpperCase();
}

/**
 * Generates a non-guessable application reference in the same `ITU-YY-XXXXXXX` format as in-person receipts.
 * Not derived from any personal data. 31^7 ≈ 2.75 * 10^10 combinations per year; callers check both record kinds
 * for a collision, and access additionally needs the student number and is rate limited.
 * @param {Date} [instant] Creation time; the year is the Istanbul calendar year.
 * @returns {string} Formatted reference, e.g. "ITU-26-7K9M4X2".
 */
export function generateApplicationReference(instant = new Date()) {
    return createTrackingReference(readIstanbulDay(instant));
}

/**
 * Performs a constant-time comparison of two hex hashes to prevent timing attacks.
 * @param {string} hashA First hex string.
 * @param {string} hashB Second hex string.
 * @returns {boolean} True if identical.
 */
export function constantTimeCompare(hashA, hashB) {
    if (typeof hashA !== 'string' || typeof hashB !== 'string') return false;
    if (hashA.length !== hashB.length) return false;
    const bufA = encoder.encode(hashA);
    const bufB = encoder.encode(hashB);
    if (typeof crypto?.subtle?.timingSafeEqual === 'function') {
        return crypto.subtle.timingSafeEqual(bufA, bufB);
    }
    let mismatch = 0;
    for (let i = 0; i < bufA.length; i++) {
        mismatch |= bufA[i] ^ bufB[i];
    }
    return mismatch === 0;
}

const ACCESS_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function generateAccessCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(26));
    const chars = [];
    for (let i = 0; i < 26; i++) {
        chars.push(ACCESS_CODE_ALPHABET[bytes[i] & 0x1f]);
    }
    return [
        chars.slice(0, 5).join(''),
        chars.slice(5, 10).join(''),
        chars.slice(10, 15).join(''),
        chars.slice(15, 20).join(''),
        chars.slice(20, 26).join('')
    ].join('-');
}

export function normalizeAccessCode(code) {
    if (typeof code !== 'string') return '';
    return code.trim().toUpperCase().replace(/[^2-9A-HJ-NP-Z]/g, '');
}

export function isValidAccessCodeFormat(code) {
    if (typeof code !== 'string') return false;
    const normalized = normalizeAccessCode(code);
    return normalized.length === 26 && /^[2-9A-HJ-NP-Z]{26}$/.test(normalized);
}

export async function hashAccessCode(code) {
    const normalized = normalizeAccessCode(code);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(normalized)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function verifyAccessCode(submittedCode, storedHash) {
    if (!submittedCode || !storedHash) return false;
    const submittedHash = await hashAccessCode(submittedCode);
    return constantTimeCompare(submittedHash, storedHash);
}
