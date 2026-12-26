/**
 * Pure helpers that read the taxpayer from an İnternet Vergi Dairesi payment receipt and compare it with a person.
 *
 * Only the "Unvan (Name-Surname / Firm Name)" column is read. The cardholder is deliberately ignored: a relative may
 * pay by card. Whenever the name is not clearly readable the helpers give no answer instead of guessing.
 */
import { fastLevenshtein } from './fuzzyNameMatch.js';

const LATIN_FOLDS = Object.freeze({ ı: 'i', ə: 'e', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ß: 'ss' });

export function fold(value) {
    return String(value)
        .toLowerCase()
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/[ıəøłđðþæœß]/g, (letter) => LATIN_FOLDS[letter])
        .replace(/[’‘`´ʻʼ]/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

const NAME_HEADER_PATTERN = /\bunvan|\bfirm name|\bname\s?-\s?surname/;
const NAME_HEADER_END_PATTERN = /\bfirm name\s?\)?/g;
// A table row starts with the tax type code, e.g. "9207-...". OCR may put other cells between the code and its text.
const TAX_ROW_PATTERN = /(?<![\d/.-])9\d{3}\s?[-–—]/g;
// Labels printed after the name: other column headers (OCR may read column by column), totals, card details, footer.
const REGION_END_PATTERN = /\b(?:donem|period|taksit|tutar|amount|tax type|tax id|vergi turu|vergi kimlik|toplam|total|kart sahibi|cardholder|kart no|card|odenen|paid|odeme|payment|tahsilat|banka|bank|aciklama|unvan)\b|gib\.\s?gov/;
const MAX_REGION_LENGTH = 300;
// The cardholder's name stands next to its label; a card paid by the applicant does not make the receipt theirs.
const CARDHOLDER_PATTERN = /\b(?:kart sahibi|cardholder)\b.{0,80}/g;

// Fee, tax-office and currency words that can stand in the same row as the name.
const NON_NAME_WORDS = new Set([
    'ikm', 'tezdef', 'ikamet', 'izni', 'tezkeresi', 'defter', 'defteri', 'bedeli', 'harc', 'harci', 'harclar', 'kart', 'karti',
    'belge', 'degerli', 'kagit', 'vergi', 'dairesi', 'mudurlugu', 'yabanci', 'yillik', 'aylik', 'pesin', 'tl', 'try', 'no'
]);

/** Splits folded text into name words. Chunks holding digits, dots or masking stars are not names. */
export function nameWords(foldedText) {
    return foldedText
        .split(/[\s|,;:/()[\]]+/)
        .map((chunk) => chunk.replace(/^[^a-z]+|[^a-z]+$/g, (edge) => (/[\d*]/.test(edge) ? edge : '')))
        .filter((chunk) => /^[a-z]+(?:['-][a-z]+)*$/.test(chunk))
        .flatMap((chunk) => chunk.replace(/'/g, '').split('-'))
        .filter((word) => word.length >= 2 && !NON_NAME_WORDS.has(word));
}

function wordsInRegion(folded, start) {
    const region = folded.slice(start, start + MAX_REGION_LENGTH);
    const end = region.search(REGION_END_PATTERN);
    return nameWords(end === -1 ? region : region.slice(0, end));
}

function isReadableName(words) {
    return words.length >= 2 && words.filter((word) => word.length >= 3 && /[aeiouy]/.test(word)).length >= 2;
}

/**
 * Reads the taxpayer name words of every receipt row.
 * The PDF.js text layer and row-wise OCR give "9207-... tax number NAME period amount". Column-wise OCR separates the
 * name from its row, so the text right under the column header is used when no row holds a readable name.
 * @param {string} text Extracted receipt text.
 * @returns {string[][]} One folded word list per readable name; empty when no name can be read reliably.
 */
export function readReceiptTaxpayerNames(text) {
    if (typeof text !== 'string') return [];
    const folded = fold(text);
    if (!NAME_HEADER_PATTERN.test(folded)) return [];
    const rows = [...folded.matchAll(TAX_ROW_PATTERN)];
    if (rows.length === 0) return [];
    const fromRows = rows.map((match, index) => {
        const start = match.index + match[0].length;
        return wordsInRegion(folded.slice(0, rows[index + 1]?.index), start);
    }).filter(isReadableName);
    if (fromRows.length > 0) return fromRows;
    return [...folded.matchAll(NAME_HEADER_END_PATTERN)]
        .map((match) => wordsInRegion(folded, match.index + match[0].length))
        .filter(isReadableName);
}

/** Reduces common transliteration variants (Mohammed/Muhammet, Yousef/Yusuf, Khalid/Halit) to one spelling. */
function soundKey(word) {
    return word
        .replace(/kh/g, 'h').replace(/sh/g, 's').replace(/ph/g, 'f').replace(/ou|oo/g, 'u').replace(/ee/g, 'i')
        .replace(/x/g, 'ks').replace(/q/g, 'k').replace(/w/g, 'v').replace(/y/g, 'i').replace(/o/g, 'u').replace(/d/g, 't')
        .replace(/(.)\1+/g, '$1');
}

export function wordsAlike(a, b) {
    if (a === b) return true;
    const keyA = soundKey(a);
    const keyB = soundKey(b);
    const shortest = Math.min(keyA.length, keyB.length);
    const allowed = shortest >= 8 ? 2 : shortest >= 4 ? 1 : 0;
    return fastLevenshtein(keyA, keyB, allowed) <= allowed;
}

/** Removes a word of `single` that equals two neighbouring words of `split` joined (ABDULRAHMAN / ABDUL RAHMAN). */
function removeJoinedWords(single, split) {
    for (let i = single.length - 1; i >= 0; i -= 1) {
        const j = split.findIndex((word, index) => index + 1 < split.length && wordsAlike(single[i], word + split[index + 1]));
        if (j !== -1) {
            single.splice(i, 1);
            split.splice(j, 2);
        }
    }
}

/** Same person unless both sides keep a word the other lacks; a middle name missing on one side is accepted. */
function isDifferentPerson(receiptWords, personWords) {
    const receipt = [...receiptWords];
    const person = [...personWords];
    removeJoinedWords(receipt, person);
    removeJoinedWords(person, receipt);
    for (const same of [(a, b) => a === b, wordsAlike]) {
        for (let i = person.length - 1; i >= 0; i -= 1) {
            const j = receipt.findIndex((word) => same(word, person[i]));
            if (j !== -1) {
                person.splice(i, 1);
                receipt.splice(j, 1);
            }
        }
    }
    // Two-letter leftovers are too small to tell a person from an OCR fragment.
    return person.some((word) => word.length >= 3) && receipt.some((word) => word.length >= 3);
}

/** Receipts of banks and tax offices use other layouts: the applicant's full name anywhere but the card line is enough. */
function namesPersonOutsideCard(text, personWords) {
    const written = nameWords(fold(text).replace(CARDHOLDER_PATTERN, ' '));
    return personWords.every((word) => written.some((other) => wordsAlike(word, other)));
}

/**
 * True only when a taxpayer name was read reliably and the receipt does not name the given person.
 * @param {string} text Extracted receipt text.
 * @param {string} fullName Applicant's name from the application.
 */
export function isReceiptForSomeoneElse(text, fullName) {
    if (typeof fullName !== 'string') return false;
    const foldedName = fold(fullName);
    // A name in another script cannot be compared with the Latin receipt.
    if (/[^\P{L}a-z]/u.test(foldedName)) return false;
    const person = nameWords(foldedName.replace(/\./g, ' '));
    if (person.length === 0) return false;
    const taxpayers = readReceiptTaxpayerNames(text);
    return taxpayers.length > 0 && taxpayers.every((words) => isDifferentPerson(words, person))
        && !namesPersonOutsideCard(text, person);
}
