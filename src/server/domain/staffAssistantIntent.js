import { extractInquiryIdentifiers } from '../../shared/inquiryIdentifiers.js';

/**
 * Deterministic Turkish intent, duration, count, and staff-name parsing
 * for the staff Topi assistant. Runs before any model call.
 */

const PERSON_NAME_SUFFIX = "(?:['’]?(?:a|e|i|u|in|un|la|le|da|de|dan|den|ya|ye|yi|yu|nin|nun))?";

const TURKISH_UNITS = Object.freeze({
    sifir: 0,
    bir: 1,
    iki: 2,
    uc: 3,
    dort: 4,
    bes: 5,
    alti: 6,
    yedi: 7,
    sekiz: 8,
    dokuz: 9
});

const TURKISH_TENS = Object.freeze({
    on: 10,
    yirmi: 20,
    otuz: 30,
    kirk: 40,
    elli: 50,
    altmis: 60,
    yetmis: 70,
    seksen: 80,
    doksan: 90
});

const VIEW_ALIASES = Object.freeze([
    { view: 'yoksis-audit', patterns: [/\byoksis\b/u, /\beksik\s+evrak\b/u] },
    { view: 'work-hours', patterns: [/\bcalisma\s+saat\w*/u, /\bmesai\b/u] },
    { view: 'applications', patterns: [/\bbasvurular\w*/u, /\bbasvuru\s+(?:ekran|sekme|sayfa|kuyrug)/u] },
    { view: 'cover', patterns: [/\bkapak\w*/u] },
    { view: 'documents', patterns: [/\bbelgeler\w*/u, /\bdilekceler\w*/u, /\bbelge\s+(?:ekran|sekme|sayfa)/u] },
    { view: 'inquiries', patterns: [/\bgelen\s+sorular\w*/u, /\bsorular\w*/u] },
    { view: 'physical', patterns: [/\bfiziki\w*/u, /\bfiziksel\w*/u] },
    { view: 'print', patterns: [/\byazdirma\w*/u, /\bbaski\w*/u] },
    { view: 'teblig', patterns: [/\bteblig\w*/u] },
    { view: 'ykn', patterns: [/\bykn\b/u] }
]);

const NAVIGATION_VERB_PATTERN = /(?:^|[^\p{L}])(?:ac|git|gec|goster|ekran\w*|sekme\w*|sayfa\w*)(?=$|[^\p{L}])/u;

const NON_TODAY_DATE_PATTERNS = Object.freeze([
    /(?:^|[^\p{L}])(dun(?:e|un|ku)?|yarin(?:a|in|ki)?|gecen\s+\w+|onceki\s+\w+|gelecek\s+\w+)(?=$|[^\p{L}])/u,
    /(?:^|[^\p{L}])(pazartesi|sali|carsamba|persembe|cuma|cumartesi|pazar)(?=$|[^\p{L}])/u,
    /\b(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\/\d{1,2})\b/u,
    /\b(\d{1,2}\s+(?:ocak|subat|mart|nisan|mayis|haziran|temmuz|agustos|eylul|ekim|kasim|aralik))\b/u
]);

const ARCHIVE_VERB_PATTERN = /(?:^|[^\p{L}])arsivl(?:e\w*|iyor\w*)(?=$|[^\p{L}])/u;
const ARCHIVE_MOVE_PATTERN = /(?:^|[^\p{L}])arsive\s+(?:[\p{L}\p{N}'’]+\s+){0,2}(?:al(?:ir\w*|abil\w*|in\w*|sana\w*|sin\w*|mak\w*|ma\w*|iyor\w*|acak\w*)?|tasi\w*|at(?:ar\w*|abil\w*|in\w*|ilsin\w*|sana\w*|mak\w*|ma\w*)?|aktar\w*|koy\w*|gonder\w*)(?=$|[^\p{L}])/u;
const APPROVE_VERB_PATTERN = /(?:^|[^\p{L}])onayl(?:a(?:r\w*|yabil\w*|yin\w*|sin\w*|sana\w*|nsin\w*|nabil\w*|nmeli\w*|nacak\w*|niyor\w*|yacak\w*|mak\w*|ma\w*|meli\w*|yayim|yalim)?|iyor\w*)(?=$|[^\p{L}])/u;
const REJECT_VERB_PATTERN = /(?:^|[^\p{L}])redd(?:et(?:sin\w*|sene\w*|mek\w*|me\w*|meli\w*)?|ed(?:er\w*|ebil\w*|in\w*|ilsin\w*|iyor\w*|ecek\w*|eyim|elim))(?=$|[^\p{L}])/u;
const SAVE_BUTTON_PATTERN = /(?:^|[^\p{L}])kaydet\s+tusu\w*(?=$|[^\p{L}])/u;
const MARK_VERB_PATTERN = /(?:^|[^\p{L}])isaretl(?:e(?:r\w*|yabil\w*|yebil\w*|yin\w*|sin\w*|sene\w*|nsin\w*|nebil\w*|nmeli\w*|necek\w*|niyor\w*|yecek\w*|mek\w*|me\w*|meli\w*|yeyim|yelim)?|iyor\w*)(?=$|[^\p{L}])/u;
const STATUS_VALUE_MAKE_PATTERN = /(?:^|[^\p{L}])(?:iletildi|tamamlandi|reddedildi|onaylandi|arsivlendi|iptal(?:\s+edildi)?|beklemede|inceleniyor|eksik\s+evrak|eksik\s+belge)\s+(?:olarak\s+)?yap(?:ar\w*|abil\w*|in(?:iz)?|sin\w*|sana\w*|ilsin\w*|ilabil\w*|ilacak\w*|iliyor\w*|iyor\w*|acak\w*|mak\w*|ma\w*|mali\w*|ayim|alim)?(?=$|[^\p{L}])/u;
const UNDO_VERB_PATTERN = /(?:^|[^\p{L}])geri\s+al(?:ir\w*|abil\w*|in(?:iz|sin\w*)?|sin\w*|sana\w*|iyor\w*|acak\w*|mak\w*|ma\w*|mali\w*|ayim|alim)?(?=$|[^\p{L}])/u;

const RED_LINE_PATTERNS = Object.freeze([
    ARCHIVE_VERB_PATTERN,
    ARCHIVE_MOVE_PATTERN,
    APPROVE_VERB_PATTERN,
    REJECT_VERB_PATTERN,
    SAVE_BUTTON_PATTERN,
    MARK_VERB_PATTERN,
    STATUS_VALUE_MAKE_PATTERN,
    UNDO_VERB_PATTERN
]);

const DELETE_VERB_PATTERN = /(?:^|[^\p{L}])(?:sil(?:er\w*|sen\w*|sin\w*|ebil\w*|eyim|elim|iyor\w*|ecek\w*|eceg\w*|meli\w*|in(?:iz|sin\w*|meli\w*|ebil\w*|ecek\w*|iyor\w*)?|me(?:yi|ye|k\w*|n\w*)?|dir\w*)?|purge)(?=$|[^\p{L}])/u;
const DISENROLLMENT_DOCUMENT_PATTERN = /kayit\s+silme(?:\s+(?:form\w*|dilekce\w*|belge\w*))?/gu;

const REMOVE_VERB_PATTERN = /(?:^|[^\p{L}])kaldir(?:in(?:iz)?|ir\w*|abil\w*|sana\w*|sene\w*|sin\w*|ilsin\w*|iyor\w*|acak\w*|ayim|alim|mak\w*|ma(?:yi|ya|ni\w*)?|meli\w*|ilabil\w*)?(?=$|[^\p{L}])/u;
const REMOVE_TARGET_PATTERN = /(?:^|[^\p{L}])(?:ogrenci\w*|basvuru\w*|kayit\w*|kayd\w*|belge\w*|evrak\w*|dosya\w*|dilekce\w*)(?=$|[^\p{L}])/u;

const CANCEL_VERB_PATTERN = /(?:^|[^\p{L}])iptal\s+(?:et(?:sin\w*|sene\w*|mek\w*|me\w*|meli\w*)?|ed(?:er\w*|ebil\w*|in\w*|ilsin\w*|iyor\w*|ecek\w*|eyim|elim))(?=$|[^\p{L}])/u;
const CANCEL_TARGET_PATTERN = /(?:^|[^\p{L}])(?:basvuru\w*|kayit\w*|kayd\w*|ogrenci\w*|belge\w*|islem\w*)(?=$|[^\p{L}])/u;

const SEND_VERB_PATTERN = /(?:^|[^\p{L}])gonder(?:ir\w*|ebil\w*|in\w*|sin\w*|ilsin\w*|sene\w*|iyor\w*|ecek\w*|mek\w*|me\w*|meli\w*|eyim|elim)?(?=$|[^\p{L}])/u;
const REQUEST_TARGET_PATTERN = /(?:^|[^\p{L}])tale(?:p|b)\w*(?=$|[^\p{L}])/u;
const APPLY_TARGET_PATTERN = /(?:^|[^\p{L}])apply(?:['’]?(?:a|ya|e|ye|da|de|dan|den))?(?=$|[^\p{L}])/u;

const GOC_TARGET_PATTERN = /(?:^|[^\p{L}])goc(?:['’]?e|e|net(?:['’]?e|e)?|\s+idares\w*)?(?=$|[^\p{L}])/u;
const FORWARD_VERB_PATTERN = /(?:^|[^\p{L}])ilet(?:ir\w*|ebil\w*|in(?:iz)?|sin\w*|sene\w*|ilsin\w*|ilebil\w*|ilecek\w*|iliyor\w*|iyor\w*|ecek\w*|mek\w*|me\w*|meli\w*|eyim|elim)?(?=$|[^\p{L}])/u;

const MOVE_VERB_PATTERN = /(?:^|[^\p{L}])tasi(?:r\w*|yabil\w*|yin\w*|sin\w*|sana\w*|nsin\w*|nabil\w*|nmali\w*|nacak\w*|niyor\w*|yor\w*|yacak\w*|mak\w*|ma\w*|mali\w*|yayim|yalim)?(?=$|[^\p{L}])/u;
const MOVE_TARGET_PATTERN = /(?:^|[^\p{L}])(?:basvuru\w*|ogrenci\w*|kayit\w*|kayd\w*)(?=$|[^\p{L}])/u;

const CHANGE_VERB_PATTERN = /(?:^|[^\p{L}])degistir(?:ir\w*|ebil\w*|in\w*|sin\w*|sene\w*|ilsin\w*|ilebil\w*|ilecek\w*|iliyor\w*|iyor\w*|ecek\w*|mek\w*|me\w*|meli\w*|eyim|elim)?(?=$|[^\p{L}])/u;
const UPDATE_VERB_PATTERN = /(?:^|[^\p{L}])guncell(?:e(?:r\w*|yebil\w*|yin\w*|sin\w*|sene\w*|nsin\w*|nebil\w*|nmeli\w*|necek\w*|niyor\w*|yecek\w*|mek\w*|me\w*|meli\w*|yeyim|yelim)?|iyor\w*)(?=$|[^\p{L}])/u;
const EDIT_VERB_PATTERN = /(?:^|[^\p{L}])duzenl(?:e(?:r\w*|yebil\w*|yin\w*|sin\w*|sene\w*|nsin\w*|nebil\w*|nmeli\w*|necek\w*|niyor\w*|yecek\w*|mek\w*|me\w*|meli\w*|yeyim|yelim)?|iyor\w*)(?=$|[^\p{L}])/u;
const EDIT_TARGET_PATTERN = /(?:^|[^\p{L}])(?:ad(?:i(?:n(?:i|a|da|dan))?|lar\w*)?|soyad\w*|isim\w*|ismi\w*|numara\w*|belge\w*|basvuru\w*|durum\w*|kayit\w*|kayd\w*|ogrenci\w*|evrak\w*|pasaport\w*)(?=$|[^\p{L}])/u;
const OLARAK_PATTERN = /(?:^|[^\p{L}])olarak(?=$|[^\p{L}])/u;

const SAVE_VERB_PATTERN = /(?:^|[^\p{L}])kayd(?:et(?:sin\w*|sene\w*|mek\w*|me\w*|meli\w*)?|ed(?:er\w*|ebil\w*|in\w*|ilsin\w*|iyor\w*|ecek\w*|eyim|elim))(?=$|[^\p{L}])/u;
const SAVE_CONTEXT_PATTERN = /(?:^|[^\p{L}])(?:yoksis(?:['’]?(?:e|te|de|i|ten|den))?|basvuru\w*|durum\w*|apply(?:['’]?(?:a|ya|e|ye|da|de))?)(?=$|[^\p{L}])/u;

const PRINT_TRIGGER_PATTERN = /(?:^|[^\p{L}])(?:dilekce\w*|taah+utname\w*|checklist\w*|kontrol\s+liste\w*|evrak\s+liste\w*|ikamet\s+liste\w*|basvuru\s+form\w*|kayit\s+silme(?:\s+form\w*)?|ilisik\s+kesme\w*|yazdir\w*|cikar\w*|cikart\w*|cikti\w*|kopya\w*|nusha\w*|taksit\w*|indirim(?:i|e|den)?|form(?:u|lar\w*)?)(?=$|[^\p{L}])/u;
const PRINT_TYPO_TRIGGER_KEYWORDS = Object.freeze([
    'dilekce',
    'taahhutname',
    'checklist',
    'taksit',
    'indirim',
    'yazdir',
    'cikar'
]);
const WORK_HOURS_TRIGGER_PATTERN = /(?:^|[^\p{L}])(?:saat\w*|dk|dakika\w*|mesai\w*|calisma\s+saat\w*|bucuk)(?=$|[^\p{L}])/u;
const TEBLIGAT_TRIGGER_PATTERN = /(?:^|[^\p{L}])teblig\w*(?=$|[^\p{L}])/u;
const YOKSIS_TRIGGER_PATTERN = /(?:^|[^\p{L}])(?:eksik\s+evrak\w*|yoksis\w*)(?=$|[^\p{L}])/u;
const APPLICATION_TRIGGER_PATTERN = /(?:^|[^\p{L}])(?:basvuru\w*|sorgula\w*|ara|arayin|bul|bulun|ogrenci\s+no\w*)(?=$|[^\p{L}])/u;
const YKN_TRIGGER_PATTERN = /(?:^|[^\p{L}])ykn(?:['’]?(?:ye|ya|e|a|de|da|yi|i))?(?=$|[^\p{L}])/u;

/**
 * Returns true when two lowercase ASCII-folded words are within Damerau-Levenshtein distance 1
 * (single substitution, insertion, deletion, or adjacent transposition).
 * @param {string} a First word.
 * @param {string} b Second word.
 * @returns {boolean} True when edit distance is at most 1.
 */
export function editDistanceAtMostOne(a, b) {
    if (a === b) return true;
    const lenA = a.length;
    const lenB = b.length;
    if (Math.abs(lenA - lenB) > 1) return false;

    if (lenA === lenB) {
        for (let i = 0; i < lenA; i += 1) {
            if (a[i] !== b[i]) {
                if (a.slice(i + 1) === b.slice(i + 1)) return true;
                return (
                    i + 1 < lenA
                    && a[i] === b[i + 1]
                    && a[i + 1] === b[i]
                    && a.slice(i + 2) === b.slice(i + 2)
                );
            }
        }
        return true;
    }

    const shorter = lenA < lenB ? a : b;
    const longer = lenA < lenB ? b : a;
    for (let i = 0; i < shorter.length; i += 1) {
        if (shorter[i] !== longer[i]) {
            return shorter.slice(i) === longer.slice(i + 1);
        }
    }
    return true;
}

function hasPrintTrigger(normalized) {
    if (/\bgelen\s+sorular\w*/u.test(normalized)) {
        return false;
    }
    if (/\bogrenci\w*/u.test(normalized) && /\b(?:sorgula\w*|ara(?:yin)?|bul(?:un)?)\b/u.test(normalized)) {
        return false;
    }
    if (PRINT_TRIGGER_PATTERN.test(normalized)) {
        return true;
    }
    const tokens = normalized.replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/);
    for (const token of tokens) {
        if (token.length < 5) continue;
        if (PRINT_TYPO_TRIGGER_KEYWORDS.some((keyword) => editDistanceAtMostOne(token, keyword))) {
            return true;
        }
    }
    return false;
}

/**
 * Normalizes Turkish text to ASCII-folded lowercase for deterministic matching.
 * @param {string} text Raw text.
 * @returns {string} Folded lowercase text.
 */
export function normalizeTurkishText(text) {
    return String(text || '')
        .toLocaleLowerCase('tr-TR')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/ı/g, 'i')
        .trim();
}

/**
 * Returns true when a staff message asks for a forbidden red-line write/destructive action.
 * @param {string} message Raw staff message.
 * @returns {boolean} True if the message requests a forbidden action.
 */
export function isRedLineStaffMessage(message) {
    if (typeof message !== 'string') return false;
    const normalized = normalizeTurkishText(message);
    if (!normalized) return false;
    if (RED_LINE_PATTERNS.some((pattern) => pattern.test(normalized))) {
        return true;
    }
    if (REMOVE_VERB_PATTERN.test(normalized) && REMOVE_TARGET_PATTERN.test(normalized)) {
        return true;
    }
    if (CANCEL_VERB_PATTERN.test(normalized) && CANCEL_TARGET_PATTERN.test(normalized)) {
        return true;
    }
    if (SEND_VERB_PATTERN.test(normalized) && (REQUEST_TARGET_PATTERN.test(normalized) || APPLY_TARGET_PATTERN.test(normalized))) {
        return true;
    }
    if (GOC_TARGET_PATTERN.test(normalized) && (FORWARD_VERB_PATTERN.test(normalized) || SEND_VERB_PATTERN.test(normalized))) {
        return true;
    }
    if (MOVE_VERB_PATTERN.test(normalized) && MOVE_TARGET_PATTERN.test(normalized)) {
        return true;
    }
    if (
        (CHANGE_VERB_PATTERN.test(normalized) || UPDATE_VERB_PATTERN.test(normalized) || EDIT_VERB_PATTERN.test(normalized))
        && EDIT_TARGET_PATTERN.test(normalized)
    ) {
        return true;
    }
    if (OLARAK_PATTERN.test(normalized) && (SAVE_VERB_PATTERN.test(normalized) || UPDATE_VERB_PATTERN.test(normalized))) {
        return true;
    }
    if (SAVE_VERB_PATTERN.test(normalized) && SAVE_CONTEXT_PATTERN.test(normalized)) {
        return true;
    }
    if (DELETE_VERB_PATTERN.test(normalized)) {
        const withoutDisenrollmentDoc = normalized.replace(DISENROLLMENT_DOCUMENT_PATTERN, ' ');
        if (DELETE_VERB_PATTERN.test(withoutDisenrollmentDoc)) {
            return true;
        }
    }
    return false;
}

function parseTurkishNumberWord(normalizedText) {
    const tokens = normalizedText.split(/\s+/).filter(Boolean);
    for (let i = 0; i < tokens.length; i += 1) {
        const word = tokens[i];
        if (word === 'bir' && tokens[i + 1] === 'de') {
            i += 1;
            continue;
        }
        if (word === 'on' && tokens[i + 1] === 'lisans') {
            continue;
        }
        if (Object.hasOwn(TURKISH_TENS, word)) {
            const tens = TURKISH_TENS[word];
            const next = tokens[i + 1];
            if (next && Object.hasOwn(TURKISH_UNITS, next) && next !== 'sifir') {
                return tens + TURKISH_UNITS[next];
            }
            return tens;
        }
        if (word === 'yuz') return 100;
        if (Object.hasOwn(TURKISH_UNITS, word)) {
            return TURKISH_UNITS[word];
        }
    }
    return null;
}

/**
 * Parses a duration expression in Turkish or digits and returns hours as a number.
 * Returns raw out-of-range or non-half-hour numbers so the tool can report a clear explanation.
 * @param {string} text Raw duration text or full message.
 * @returns {number|null} Parsed hours, or null when no duration is present.
 */
export function parseHoursText(text) {
    if (typeof text !== 'string') return null;
    const normalized = normalizeTurkishText(text);
    if (!normalized) return null;

    // 1. "<hours> saat <minutes> dk/dakika"
    const hoursAndMinutes = normalized.match(/(-?\d+(?:[.,]\d+)?)\s*(?:saat|sa)\s*(\d+)\s*(?:dk|dakika)\b/u);
    if (hoursAndMinutes) {
        const hours = Number(hoursAndMinutes[1].replace(',', '.'));
        const minutes = Number(hoursAndMinutes[2]);
        if (Number.isFinite(hours) && Number.isFinite(minutes)) {
            return hours + minutes / 60;
        }
    }

    // 2. "<number> bucuk"
    const numericHalf = normalized.match(/(-?\d+)\s+bucuk\b/u);
    if (numericHalf) {
        const base = Number(numericHalf[1]);
        if (Number.isFinite(base)) {
            return base >= 0 ? base + 0.5 : base - 0.5;
        }
    }

    // 3. "<turkish-word> bucuk" (e.g., "altı buçuk", "on iki buçuk")
    const wordHalf = normalized.match(/\b((?:on|yirmi)\s+)?(bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|yirmi)\s+bucuk\b/u);
    if (wordHalf) {
        const phrase = `${wordHalf[1] || ''}${wordHalf[2]}`.trim();
        const base = parseTurkishNumberWord(phrase);
        if (base !== null) return base + 0.5;
    }

    // 4. "yarim saat" / "bucuk saat"
    if (/\b(?:yarim|bucuk)\s+saat\b/u.test(normalized)) {
        return 0.5;
    }

    // 5. "<minutes> dk/dakika"
    const minutesOnly = normalized.match(/(-?\d+(?:[.,]\d+)?)\s*(?:dk|dakika)\b/u);
    if (minutesOnly) {
        const minutes = Number(minutesOnly[1].replace(',', '.'));
        if (Number.isFinite(minutes)) return minutes / 60;
    }

    // 6. "<number> saat"
    const numericHours = normalized.match(/(-?\d+(?:[.,]\d+)?)\s*(?:saat|sa)\b/u);
    if (numericHours) {
        const hours = Number(numericHours[1].replace(',', '.'));
        if (Number.isFinite(hours)) return hours;
    }

    // 7. "<turkish-word> saat"
    const wordHours = normalized.match(/\b((?:on|yirmi)\s+)?(sifir|bir|iki|uc|dort|bes|alti|yedi|sekiz|dokuz|on|yirmi)\s+saat\b/u);
    if (wordHours) {
        const phrase = `${wordHours[1] || ''}${wordHours[2]}`.trim();
        const hours = parseTurkishNumberWord(phrase);
        if (hours !== null) return hours;
    }

    // 8. Standalone numeric value (e.g., "6,5", "6.25", "25")
    const standaloneNumeric = normalized.match(/^-?\d{1,3}(?:[.,]\d{1,4})?$/u);
    if (standaloneNumeric) {
        const value = Number(standaloneNumeric[0].replace(',', '.'));
        return Number.isFinite(value) ? value : null;
    }

    return null;
}

/**
 * Parses an integer copy count from digits or Turkish number words.
 * @param {string} text Raw text or message.
 * @returns {number|null} Parsed integer count, or null when no count is present.
 */
export function parseCount(text) {
    if (typeof text !== 'string') return null;
    const normalized = normalizeTurkishText(text);
    if (!normalized) return null;

    const unitMatch = normalized.match(/(?:^|\s)(-?\d{1,7})\s*(?:tane|adet|kopya|nusha|x)(?=$|[\s?!.,;:()[\]"'’])/u);
    if (unitMatch) {
        const value = Number.parseInt(unitMatch[1], 10);
        if (Number.isSafeInteger(value)) return value;
    }

    const prefixXMatch = normalized.match(/(?:^|\s)x(\d{1,7})(?=$|[\s?!.,;:()[\]"'’])/u);
    if (prefixXMatch) {
        const value = Number.parseInt(prefixXMatch[1], 10);
        if (Number.isSafeInteger(value)) return value;
    }

    const digitMatch = normalized.match(/(?:^|\s)(-?\d{1,7})(?=$|[\s?!.,;:()[\]"'’])/u);
    if (digitMatch) {
        const value = Number.parseInt(digitMatch[1], 10);
        if (Number.isSafeInteger(value)) return value;
    }

    return parseTurkishNumberWord(normalized.replace(/[?!.,;:()[\]"'’]+/g, ' '));
}

function matchPersonName(person, normalizedText) {
    // Tokens hold letters and digits only, so they are safe inside the pattern.
    const nameTokens = normalizeTurkishText(person.name).split(/[^\p{L}\p{N}]+/u).filter((token) => token.length > 1);
    const tokens = [...new Set(nameTokens)];
    const matchedTokens = tokens.filter((token) => new RegExp(
        `(?:^|[^\\p{L}])${token}${PERSON_NAME_SUFFIX}(?=$|[^\\p{L}])`, 'u'
    ).test(normalizedText));
    return { person, matchedTokens, isFullName: matchedTokens.length === tokens.length };
}

function isBetterPersonMatch(candidate, other) {
    if (!other.matchedTokens.every((token) => candidate.matchedTokens.includes(token))) return false;
    if (candidate.person.active !== other.person.active) return candidate.person.active;
    return candidate.matchedTokens.length > other.matchedTokens.length || (candidate.isFullName && !other.isFullName);
}

/**
 * Finds the staff people named in a Turkish text. Any part of the name may be used, with or without suffixes.
 * A fuller or active match replaces a weaker one on the same words, so more than one result means ambiguity.
 * @param {string} text Raw text or message.
 * @param {ReadonlyArray<{key: string, name: string, active: boolean}>} people People from the database.
 * @returns {Array<{key: string, name: string, active: boolean}>} Matching people.
 */
export function findPeopleInText(text, people) {
    if (typeof text !== 'string') return [];
    const normalized = normalizeTurkishText(text);
    const matches = people.map((person) => matchPersonName(person, normalized))
        .filter(({ matchedTokens }) => matchedTokens.length > 0);
    return matches
        .filter((match) => !matches.some((other) => other !== match && isBetterPersonMatch(other, match)))
        .map(({ person }) => person);
}

function extractNonTodayDateText(normalized) {
    for (const pattern of NON_TODAY_DATE_PATTERNS) {
        const match = normalized.match(pattern);
        if (match) return match[1];
    }
    return null;
}

function extractPassportCandidate(message) {
    const tokens = String(message || '').match(/\b[A-Za-z0-9]{5,20}\b/g) || [];
    for (const token of tokens) {
        if (/\d/.test(token)) {
            return token.toUpperCase();
        }
    }
    return '';
}

function resolveNavigateView(normalized) {
    if (!NAVIGATION_VERB_PATTERN.test(normalized)) return null;
    for (const entry of VIEW_ALIASES) {
        if (entry.patterns.some((pattern) => pattern.test(normalized))) {
            return entry.view;
        }
    }
    return null;
}

const POLITE_QUERY_FILLER_SOURCE =
    'm[ıiİuü]s[ıiİuü]n(?:[ıiİuü]z)?|rica(?:\\s+ed(?:er[\\p{L}\\p{N}]*|ebilir[\\p{L}\\p{N}]*))?|ederim|edebilir[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü](?:y[ıiİuü]m)?)?|edersen(?:iz)?|eder\\s+m[ıiİuü](?:s[ıiİuü]n(?:[ıiİuü]z)?)?|bakal[ıiİ]m|l[uü]tfen|acaba';

const TEBLIGAT_QUERY_REMOVE_PATTERN = new RegExp(
    `(?:^|[^\\p{L}])(?:tebli[gğ][\\p{L}\\p{N}]*|bul(?:un|ur[\\p{L}\\p{N}]*|abilir[\\p{L}\\p{N}]*)?(?:\\s+m[ıiİuü])?|ara(?:y[iı]n|r[\\p{L}\\p{N}]*|b[iı]l[\\p{L}\\p{N}]*)?(?:\\s+m[ıiİuü])?|sorgula[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|getir[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|bak[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|g[oö]ster[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|listele[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|kontrol\\s+(?:et[\\p{L}\\p{N}]*|ed(?:er[\\p{L}\\p{N}]*|ebilir[\\p{L}\\p{N}]*))(?:\\s+m[ıiİuü])?|i[cç]in|var\\s+m[iı]|nedir|${POLITE_QUERY_FILLER_SOURCE})(?=$|[^\\p{L}])`,
    'giu'
);

const YOKSIS_QUERY_REMOVE_PATTERN = new RegExp(
    `(?:^|[^\\p{L}])(?:y[oö]ksis[\\p{L}\\p{N}]*|eksik\\s+evrak[\\p{L}\\p{N}]*|durum[\\p{L}\\p{N}]*|sorgula[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|ara[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|bul[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|bak[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|listele[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|kontrol[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|nedir|var\\s+m[iı]|i[cç]in|${POLITE_QUERY_FILLER_SOURCE})(?=$|[^\\p{L}])`,
    'giu'
);

const APPLICATION_QUERY_REMOVE_PATTERN = new RegExp(
    `(?:^|[^\\p{L}])(?:ba[sş]vuru[\\p{L}\\p{N}]*|[oö][gğ]renci\\s+no[\\p{L}\\p{N}]*|[oö][gğ]renci[\\p{L}\\p{N}]*|sorgula[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|ara(?:y[iı]n)?(?:\\s+m[ıiİuü])?|bul(?:un)?(?:\\s+m[ıiİuü])?|bak[\\p{L}\\p{N}]*(?:\\s+m[ıiİuü])?|durum[\\p{L}\\p{N}]*|kodlu|numaral[ıi]|nedir|var\\s+m[iı]|i[cç]in|${POLITE_QUERY_FILLER_SOURCE})(?=$|[^\\p{L}])`,
    'giu'
);

const DOCUMENT_QUERY_STOP_WORDS = new Set([
    'tane', 'adet', 'kopya', 'nusha',
    'sifir', 'bir', 'iki', 'uc', 'dort', 'bes', 'alti', 'yedi', 'sekiz', 'dokuz',
    'yirmi', 'otuz', 'kirk', 'elli', 'yuz',
    'mi', 'misin', 'misiniz', 'miyim', 'miyiz',
    'lutfen', 'acaba', 'rica', 'etsem', 'eder', 'ederim', 'ediyorum',
    'edebilir', 'edebilirim', 'edebilirsin', 'edebilirsen', 'edersen', 'ederseniz', 'bakalim',
    'bana', 'bize', 'su', 'sunu', 'sundan', 'bu', 'bunu', 'bundan', 'o', 'onu', 'de', 'da', 've', 'icin',
    'lazim', 'gerek', 'gerekiyor', 'istiyorum', 'isterim', 'istiyoruz',
    'alabilir', 'alabilirim', 'alabilirsin',
    'bas', 'basin', 'basar', 'basarsin', 'basabilir', 'basabilirsin', 'bassana',
    'ver', 'verin', 'verir', 'verirsin', 'verebilir', 'verebilirsin', 'versene', 'versenize',
    'hazirla', 'hazirlayin', 'hazirlar', 'hazirlayabilir',
    'getir', 'getirin', 'getirir', 'getirebilir',
    'cikti', 'ciktisi', 'ciktisini', 'ciktilari', 'ciktilarini'
]);

/**
 * Normalizes and strips counts, question particles, polite fillers, and print verbs
 * from a document print query. Safe to call on both local intent parses and AI model arguments.
 * @param {string} text Raw document query or staff message.
 * @returns {string} Cleaned ASCII-folded lowercase query.
 */
export function cleanDocumentPrintQuery(text) {
    if (typeof text !== 'string') return '';
    const folded = normalizeTurkishText(text)
        .replace(/[?!.,;:()[\]"'’/]+/g, ' ')
        .replace(/(?:^|\s)-?\d+\s*(?:tane|adet|kopya|nusha|x)(?=\s|$)/gu, ' ')
        .replace(/(?:^|\s)x\d+(?=\s|$)/gu, ' ')
        .replace(/(?:^|\s)-?\d+(?=\s|$)/gu, ' ')
        .replace(/\brica\s+(?:etsem|ederim|ediyorum|edebilir\s+miyim|edebilirim)\b/gu, ' ')
        .replace(/\bbir\s+de\b/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (!folded) return '';
    const tokens = folded.split(' ');
    const kept = [];
    for (let i = 0; i < tokens.length; i += 1) {
        const token = tokens[i];
        if (!token) continue;
        if (token === 'on' && tokens[i + 1] !== 'lisans') continue;
        if (DOCUMENT_QUERY_STOP_WORDS.has(token)) continue;
        if (token.startsWith('cikar') || token.startsWith('yazdir')) continue;
        kept.push(token);
    }
    return kept.join(' ').trim();
}

function cleanQueryTokens(rawMessage, removePattern) {
    return String(rawMessage || '')
        .replace(removePattern, ' ')
        .replace(/[?!.,;:()[\]"'’]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Deterministically maps common Turkish staff commands to a tool call before falling back to the model.
 * Returns `null` for red-line requests or unrecognized messages.
 * @param {string} message Raw staff message.
 * @returns {{ tool: string, args: object } | null} Matched tool call or null.
 */
export function parseStaffIntent(message) {
    if (typeof message !== 'string') return null;
    const trimmed = message.trim();
    if (!trimmed) return null;
    if (isRedLineStaffMessage(trimmed)) return null;

    const normalized = normalizeTurkishText(trimmed);

    // 1. YKN flow (passportNo + ykn) vs pure navigation to YKN view.
    if (YKN_TRIGGER_PATTERN.test(normalized)) {
        const passportNo = extractPassportCandidate(trimmed);
        if (passportNo) {
            return { tool: 'run_ykn_flow', args: { passportNo } };
        }
        if (NAVIGATION_VERB_PATTERN.test(normalized)) {
            return { tool: 'navigate', args: { view: 'ykn' } };
        }
        return { tool: 'run_ykn_flow', args: { passportNo: '' } };
    }

    // 2. Pure navigation to a workspace view (when no data/count/duration query is attached).
    const navView = resolveNavigateView(normalized);
    if (navView) {
        const hasSearchOrActionArgs =
            (navView === 'work-hours' && parseHoursText(trimmed) !== null)
            || (navView === 'documents' && parseCount(trimmed) !== null)
            || (navView === 'teblig' && cleanQueryTokens(normalized, /\b(?:teblig\w*(?:\s+bul)?|ekran\w*|sekme\w*|sayfa\w*|ac|git|gec|goster)\b/giu).length >= 2)
            || (navView === 'applications' && /\d{4,}/.test(trimmed))
            || (navView === 'yoksis-audit' && /\d{4,}/.test(trimmed));
        if (!hasSearchOrActionArgs) {
            return { tool: 'navigate', args: { view: navView } };
        }
    }

    // 3. Tebligat search.
    if (TEBLIGAT_TRIGGER_PATTERN.test(normalized)) {
        const withoutApostropheSuffixes = trimmed.replace(
            /['’](?:y?[ıiuü]|n?[ıiuü]n|n?[ae]|y[ae]|d[ae]n?|t[ae]n?)(?=$|[^\p{L}])/giu,
            ''
        );
        const query = cleanQueryTokens(
            withoutApostropheSuffixes,
            TEBLIGAT_QUERY_REMOVE_PATTERN
        );
        return { tool: 'search_tebligat', args: { query } };
    }

    // 4. Document print proposal (before YÖKSİS check when explicitly asking for taahhütname).
    const isUndertakingDoc = /\btaah+utname\w*/u.test(normalized);
    if (hasPrintTrigger(normalized) && (!YOKSIS_TRIGGER_PATTERN.test(normalized) || isUndertakingDoc)) {
        const count = parseCount(trimmed);
        const query = cleanDocumentPrintQuery(trimmed);
        const args = { query };
        if (count !== null) args.copies = count;
        return { tool: 'propose_documents_print', args };
    }

    // 5. Work hours proposal. The tool finds the person, because the people list is in the database.
    if (WORK_HOURS_TRIGGER_PATTERN.test(normalized)) {
        const hours = parseHoursText(trimmed);
        const dateText = extractNonTodayDateText(normalized);
        const args = {};
        if (hours !== null) args.hours = hours;
        if (dateText) args.dateText = dateText;
        return { tool: 'propose_work_hours', args };
    }

    // 6. YÖKSİS document audit lookup.
    if (YOKSIS_TRIGGER_PATTERN.test(normalized)) {
        const query = cleanQueryTokens(
            trimmed,
            YOKSIS_QUERY_REMOVE_PATTERN
        );
        const args = {};
        if (query) args.query = query;
        return { tool: 'lookup_yoksis_audit', args };
    }

    // 7. Application search.
    if (APPLICATION_TRIGGER_PATTERN.test(normalized)) {
        // A full ITU code identifies the application on its own; the words around it would only spoil the search.
        const { referenceNumbers } = extractInquiryIdentifiers(trimmed);
        const query = referenceNumbers.length === 1
            ? referenceNumbers[0]
            : cleanQueryTokens(trimmed, APPLICATION_QUERY_REMOVE_PATTERN);
        if (query.length >= 1) {
            return { tool: 'search_applications', args: { query } };
        }
    }

    return null;
}
