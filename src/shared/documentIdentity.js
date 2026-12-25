/**
 * Pure helpers that compare a document's text with the applicant. They answer "different" only when the text is clear;
 * a doubtful or short text gives no answer, so a poor scan never accuses anybody.
 */
import { fold, nameWords, wordsAlike } from './receiptTaxpayerName.js';
import { fastLevenshtein } from './fuzzyNameMatch.js';

const MIN_READABLE_LETTERS = 250;
// Second line of a passport's machine-readable zone: number, check digit, country, birth date, check digit, sex, expiry, check digit.
const MRZ_LINE_PATTERN = /([A-Z0-9<]{9})(\d)[A-Z<]{3}(\d{6})(\d)[MFX<](\d{6})(\d)/;
const FORM_PASSPORT_LABEL_PATTERN = /(?:pasaport|belge)\s*(?:no|numaras[ıi])|passport\s*(?:no|number)|document\s*number/i;

function checkDigit(value) {
    const total = [...value].reduce((sum, character, index) => {
        const weight = [7, 3, 1][index % 3];
        const amount = character === '<' ? 0 : /\d/.test(character) ? Number(character) : character.charCodeAt(0) - 55;
        return sum + amount * weight;
    }, 0);
    return total % 10;
}

function numberKey(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/I/g, '1');
}

/** The holder's number from a passport's machine-readable zone with three correct check digits, otherwise ''. A visa has the same second line. */
export function readMrzPassportNumber(text) {
    const lines = String(text || '').toUpperCase().replace(/«/g, '<<').split('\n').map((line) => line.replace(/\s/g, '')).filter(Boolean);
    for (const [index, line] of lines.entries()) {
        const match = MRZ_LINE_PATTERN.exec(line);
        if (match && lines[index - 1]?.startsWith('P') && [[1, 2], [3, 4], [5, 6]].every(([part, digit]) => checkDigit(match[part]) === Number(match[digit]))) {
            return match[1].replace(/</g, '');
        }
    }
    return '';
}

/**
 * True when the document clearly carries another passport number than the application.
 * @param {string} code Document code. @param {string} text Document text. @param {string} passportNumber Applicant's number.
 */
export function hasOtherPassportNumber(code, text, passportNumber) {
    const expected = numberKey(passportNumber);
    if (expected.length < 6 || typeof text !== 'string') return false;
    if (numberKey(text).includes(expected)) return false;
    if (code === 'passport') {
        const written = numberKey(readMrzPassportNumber(text));
        // Some countries leave the series letters out of the machine-readable line.
        return written.length >= 6 && !written.includes(expected) && !expected.includes(written);
    }
    if (code !== 'residence_application_form') return false;
    const lines = text.split('\n');
    const candidates = lines.flatMap((line, index) => (FORM_PASSPORT_LABEL_PATTERN.test(line) ? lines.slice(index, index + 4) : []))
        .flatMap((line) => line.toUpperCase().match(/\b[A-Z]{0,3}\s?\d{6,9}\b/g) || []).map(numberKey);
    return candidates.length > 0 && candidates.every((number) => fastLevenshtein(number, expected, 3) >= 3);
}

/**
 * True when a readable document names neither the applicant's first nor last name, even allowing for spelling variants.
 * @param {string} text Document text. @param {string} fullName Applicant's name.
 */
export function isApplicantMissing(text, fullName) {
    if (typeof text !== 'string' || typeof fullName !== 'string') return false;
    const folded = fold(text);
    if (folded.replace(/[^a-z]/g, '').length < MIN_READABLE_LETTERS) return false;
    const foldedName = fold(fullName);
    if (/[^\P{L}a-z]/u.test(foldedName)) return false;
    const person = nameWords(foldedName.replace(/\./g, ' ')).filter((word) => word.length >= 3);
    if (person.length === 0) return false;
    const written = nameWords(folded);
    const joined = folded.replace(/[^a-z]/g, '');
    return person.every((word) => !(word.length >= 5 && joined.includes(word)) && !written.some((other) => wordsAlike(word, other)));
}
