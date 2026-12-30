import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { isPlausibleBirthDate, readIstanbulDate } from './age.js';
import { foldTurkish } from './documentKindDetector.js';
import { isValidPhoneNumber } from './phoneNumber.js';

/**
 * Reads the student's data from the text positions of an e-İkamet student form.
 *
 * Every table of the form has two columns of label cells. A label cell holds a Turkish line and an English line
 * below it; its value stands in the box to the right, between those two lines. Boxes are therefore found from the
 * labels around them, never from fixed coordinates. Whatever is missing, unusual or contradictory becomes null:
 * an empty field costs the student a few seconds, a wrong one may go unnoticed.
 */

export const RESIDENCE_FORM_FIELD_NAMES = Object.freeze([
    'student_number', 'first_name', 'last_name', 'passport_number', 'nationality_code', 'date_of_birth',
    'student_email', 'student_phone', 'application_type', 'residence_application_date', 'fingerprint_code'
]);
const FORM_TITLE_PATTERN = /ikamet izni (ogrenci )?(kayit|basvuru) formu/;
const FINGERPRINT_CODE_PATTERN = /^GI\d{4}[A-Z]{2}\d{9}$/;
const NAME_PATTERN = /^\p{L}[\p{L}\p{M} .'’-]*$/u;
const DOCUMENT_NUMBER_PATTERN = /^(?=.*\d)[A-Za-z0-9]{5,20}$/;
const EMAIL_PATTERN = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>.]{2,}$/;
const DATE_PATTERN = /^(\d{1,2}) ?([./-]) ?(\d{1,2}) ?\2 ?(\d{4})$/;

/** Whole content of the "Başvuru Türü" box, folded and without spaces. */
const APPLICATION_TYPES = Object.freeze({
    ilkbasvuru: 'initial',
    ilk: 'initial',
    uzatmabasvurusu: 'renewal',
    uzatma: 'renewal',
    gecisbasvurusu: 'transition',
    gecis: 'transition'
});

const HEADINGS = Object.freeze({
    kisibilgileri: 'person',
    seyahatbelgesibilgileri: 'travel',
    harcbilgileri: 'other',
    tahakkukodemebilgileri: 'other',
    randevuyeriiletisimbilgileri: 'other',
    hukukisorumluluk: 'other',
    formailiskinaciklamalar: 'other',
    daimiadresiveiletisimbilgileri: 'other',
    turkiyedekalacagianaadresveiletisimbilgileri: 'turkeyAddress',
    gelirbilgileri: 'other',
    sigortabilgileri: 'other',
    istenenbelgeler: 'other'
});

/** All known labels per table: they mark the columns and rows even when only a few of them are read. */
const TABLE_LABELS = Object.freeze({
    registration: {
        left: ['kayittarihi', 'basvuruturu', 'basvurulanikametiznituru', 'kalisnedeni', 'talepedilenizinbaslangictarihi'],
        right: ['kayitnumarasi', 'randevuyeri', 'randevutarihi', 'talepedilenbitistarihi']
    },
    person: {
        left: ['uyrukkimlikno', 'soyadi', 'adi', 'oncekisoyadi', 'babaadi', 'anneadi', 'yabancikimlikno', 'biyometrikfotografozelliklerinisaglayamiyorum'],
        right: ['uyrugu', 'digeruyrugu', 'dogumdakiuyrugu', 'dogumyeri', 'dogumyeriulkesi', 'cinsiyeti', 'medenihali', 'dogumtarihi', 'uetsadresi']
    },
    travel: {
        left: ['belgeturu', 'duzenlemetarihigecerliliktarihi'],
        right: ['belgeno', 'verenulkemakam']
    },
    turkeyAddress: {
        left: ['adres', 'tasinmatarihi'],
        right: ['telefon1', 'telefon2', 'eposta']
    },
    education: {
        left: ['ogrenimdurumu', 'ogrenimbaslangictarihi', 'okuladi', 'bolum', 'ogrencino', 'sehir', 'postakodu', 'acikadres', 'basvuranaciklamasi'],
        right: ['okulturu', 'ogrenimbitistarihi', 'fakulte', 'sinif', 'ulke', 'telefon1', 'telefon2']
    }
});

const COLUMN_TOLERANCE = 3;
const BAND_TOLERANCE = 3;
/** A label without an English line below it says less about the height of its box, which may hold two lines. */
const SINGLE_LINE_BAND_TOLERANCE = 7;
const LABEL_LINE_DISTANCE = 13;
const MAX_ROW_DISTANCE = 30;

/** Letters and digits only, so split words, "E-Posta"/"E Posta" and both apostrophes compare equal. */
function toLabelKey(text) {
    return foldTurkish(text.split('(')[0]).replace(/[^a-z0-9]/g, '');
}

function readTokens(page) {
    const tokens = [];
    for (const item of page?.items || []) {
        if (typeof item?.str !== 'string' || !item.str.trim() || ![item.x, item.y, item.width].every(Number.isFinite)) continue;
        // Some PDF writers print a word twice at one place to make it look bold.
        if (tokens.some(({ str, x0, y }) => str === item.str.normalize('NFC') && Math.abs(x0 - item.x) < 1 && Math.abs(y - item.y) < 1)) continue;
        tokens.push({ str: item.str.normalize('NFC'), x0: item.x, x1: item.x + item.width, y: item.y, size: item.height > 0 ? item.height : 7 });
    }
    return tokens.sort((a, b) => a.x0 - b.x0);
}

/** Joins runs of one line. A word may be split where a Turkish letter starts, so only a visible gap is a space. */
function joinTokens(tokens) {
    let text = '';
    let previous = null;
    for (const token of tokens) {
        if (previous && token.x0 - previous.x1 > previous.size * 0.18) text += ' ';
        text += token.str;
        previous = token;
    }
    return text.replace(/\s+/g, ' ').trim();
}

/** Groups runs that stand next to each other on one line into phrases such as "Doğum Tarihi". */
function buildPhrases(tokens) {
    const phrases = [];
    for (const token of tokens) {
        const phrase = phrases.find(({ last }) => Math.abs(last.y - token.y) < 1
            && token.x0 - last.x1 < last.size * 0.6 && token.x0 - last.x1 > -last.size * 0.5);
        if (phrase) {
            phrase.tokens.push(token);
            phrase.last = token;
        } else {
            phrases.push({ tokens: [token], last: token });
        }
    }
    return phrases.map(({ tokens: members }) => {
        const text = joinTokens(members);
        return { tokens: members, text, key: toLabelKey(text), x0: members[0].x0, x1: Math.max(...members.map(({ x1 }) => x1)), y: members[0].y };
    });
}

function readHeadingKind(key) {
    if (Object.hasOwn(HEADINGS, key)) return HEADINGS[key];
    return key.startsWith('ogrenimbilgileri') ? 'education' : null;
}

function median(values) {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

function readColumn(phrases, labels) {
    const matches = phrases.filter(({ key }) => labels.includes(key));
    if (matches.length === 0) return null;
    const x = median(matches.map(({ x0 }) => x0));
    const lines = phrases.filter(({ x0 }) => Math.abs(x0 - x) <= COLUMN_TOLERANCE);
    return { x, lines, labels: matches.filter((match) => lines.includes(match)) };
}

function buildTable(kind, tokens, phrases, top, bottom) {
    const inside = ({ y }) => y < top - 1 && y > bottom + 1;
    const tablePhrases = phrases.filter(inside);
    const left = readColumn(tablePhrases, TABLE_LABELS[kind].left);
    const right = readColumn(tablePhrases, TABLE_LABELS[kind].right);
    // Without both columns the end of a value box is unknown.
    if (!left || !right || right.x <= left.x) return null;
    return { tokens: tokens.filter(inside), left, right, top, bottom };
}

/** Finds the form's tables by their headings; other documents and pages without the form title give none. */
function readTables(page) {
    const tokens = readTokens(page);
    const phrases = buildPhrases(tokens);
    const isForm = [page?.text || '', ...phrases.map(({ text }) => text)].some(hasResidenceFormTitle);
    if (!isForm) return [];
    const headings = phrases.map(({ key, y }) => ({ kind: readHeadingKind(key), y }))
        .filter(({ kind }) => kind)
        .sort((a, b) => b.y - a.y);
    const tables = headings.map(({ kind, y }, index) => ({ kind, top: y, bottom: headings[index + 1]?.y ?? -Infinity }))
        .filter(({ kind }) => kind !== 'other');
    // The first table has no heading of its own; it ends where the personal information starts.
    if (headings[0]?.kind === 'person') tables.unshift({ kind: 'registration', top: Infinity, bottom: headings[0].y });
    return tables.map(({ kind, top, bottom }) => ({ kind, table: buildTable(kind, tokens, phrases, top, bottom) }));
}

/** Measures one label cell: its lines, its right edge and the vertical band in which its value may stand. */
function readLabelCell(table, side, labelKey) {
    const column = table?.[side];
    const matches = column?.labels.filter(({ key }) => key === labelKey) || [];
    if (matches.length !== 1) return null;
    const [label] = matches;
    const nextLabelY = Math.max(-Infinity, ...column.labels.filter(({ y }) => y < label.y - 1).map(({ y }) => y));
    const lines = column.lines.filter(({ y }) => y <= label.y + 1 && y > label.y - LABEL_LINE_DISTANCE && y > nextLabelY + 1);
    const lowest = Math.min(...lines.map(({ y }) => y));
    const tolerance = label.y - lowest > BAND_TOLERANCE ? BAND_TOLERANCE : SINGLE_LINE_BAND_TOLERANCE;
    const above = Math.min(table.top, ...column.lines.filter(({ y }) => y > label.y + 1).map(({ y }) => y));
    const below = Math.max(table.bottom, ...column.lines.filter(({ y }) => y < lowest - 1).map(({ y }) => y));
    return {
        y: label.y,
        x1: Math.max(...lines.map(({ x1 }) => x1)),
        top: Math.min(label.y + tolerance, (above + label.y) / 2),
        bottom: Math.max(lowest - tolerance, (below + lowest) / 2)
    };
}

/**
 * Reads the lines of one value box, or null when the box is empty or its text cannot belong to it alone.
 * @param {{ from: number, start: number, end: number, top: number, bottom: number }} box `from`: left edge of the
 *   label cell; `start`..`end`: where the value may stand.
 */
function readBox(table, { from, start, end, top, bottom }) {
    const labelTokens = new Set([...table.left.lines, ...table.right.lines].flatMap(({ tokens }) => tokens));
    const nearby = table.tokens.filter((token) => !labelTokens.has(token) && token.x0 >= from - COLUMN_TOLERANCE && token.x0 < end - 1);
    const inBand = nearby.filter(({ y }) => y <= top && y >= bottom);
    if (inBand.length === 0 || inBand.some(({ x0, x1 }) => x0 < start - 1 || x1 > end + 1)) return null;
    // A line right above or below the band means the text runs over the box, from this row or from its neighbour.
    const isCut = nearby.some((token) => !inBand.includes(token) && token.x0 >= start - 1
        && inBand.some(({ y, size }) => Math.abs(y - token.y) < size * 1.3));
    if (isCut) return null;
    const lines = [];
    for (const token of [...inBand].sort((a, b) => b.y - a.y)) {
        const line = lines.find(([first]) => Math.abs(first.y - token.y) < 2);
        if (line) line.push(token);
        else lines.push([token]);
    }
    return lines.map((line) => joinTokens(line.sort((a, b) => a.x0 - b.x0)));
}

function readValueLines(table, side, labelKey) {
    const cell = readLabelCell(table, side, labelKey);
    if (!cell) return null;
    return readBox(table, {
        from: table[side].x,
        start: cell.x1,
        end: side === 'left' ? table.right.x : Infinity,
        top: cell.top,
        bottom: cell.bottom
    });
}

/** Text that must stand on one line: a number or an address cut in two may have lost characters. */
function readSingleLine(table, side, labelKey) {
    const lines = readValueLines(table, side, labelKey);
    return lines?.length === 1 ? lines[0] : null;
}

/** Names wrap at a space onto a second line; three or more lines are not a name box we know. */
function readWrappedText(table, side, labelKey) {
    const lines = readValueLines(table, side, labelKey);
    return lines && lines.length <= 2 ? lines.join(' ') : null;
}

function readName(table, labelKey) {
    const text = readWrappedText(table, 'left', labelKey);
    return text && NAME_PATTERN.test(text) ? text : null;
}

/** @returns {boolean} Whether the text names the student residence form. */
export function hasResidenceFormTitle(text) {
    return FORM_TITLE_PATTERN.test(foldTurkish(text));
}

/** Spaces and letter case may differ from print to print, but nothing else may stand in the box. */
export function parseApplicationType(text) {
    const key = foldTurkish(text).replace(/ /g, '');
    return Object.hasOwn(APPLICATION_TYPES, key) ? APPLICATION_TYPES[key] : null;
}

export function parsePastDate(text, today) {
    const match = DATE_PATTERN.exec(text || '');
    if (!match) return null;
    const date = `${match[4]}-${match[3].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
    return isPlausibleBirthDate(date, today) ? date : null;
}

export function parseEmail(text) {
    return text && text.length <= 254 && EMAIL_PATTERN.test(text) ? text : null;
}

/** Turkish mobile numbers may omit the country code; any other number must carry it. */
export function parsePhone(text) {
    if (!text || !/^\+?[\d ().-]+$/.test(text)) return null;
    const digits = text.replace(/\D/g, '');
    let candidate = null;
    if (text.startsWith('+')) candidate = `+${digits}`;
    else if (digits.startsWith('00')) candidate = `+${digits.slice(2)}`;
    else if (/^(90|0)?5\d{9}$/.test(digits)) candidate = `+90${digits.slice(-10)}`;
    if (!candidate || !isValidPhoneNumber(candidate)) return null;
    return parsePhoneNumberFromString(candidate, { extract: false }).number;
}

export function isTopkapiSchool(name) {
    return /\btopkapi\b/.test(foldTurkish(name));
}

/** Reads the code printed in the unnamed row: below "Yabancı Kimlik No", level with "Doğum Tarihi". */
function readFingerprintCode(table) {
    const row = readLabelCell(table, 'right', 'dogumtarihi');
    const rowAbove = readLabelCell(table, 'left', 'yabancikimlikno');
    if (!row || !rowAbove || rowAbove.y <= row.y + 1 || rowAbove.y - row.y > MAX_ROW_DISTANCE) return null;
    if (table.left.lines.some(({ y }) => y <= row.top && y >= row.bottom)) return null;
    const lines = readBox(table, { from: table.left.x, start: rowAbove.x1, end: table.right.x, top: row.top, bottom: row.bottom });
    const code = lines?.length === 1 ? lines[0].replace(/\s/g, '') : '';
    return FINGERPRINT_CODE_PATTERN.test(code) ? code : null;
}

const TABLE_READERS = {
    registration: (table, { today }) => ({
        residence_application_date: parsePastDate(readSingleLine(table, 'left', 'kayittarihi'), today),
        application_type: parseApplicationType(readWrappedText(table, 'left', 'basvuruturu'))
    }),
    person: (table, { today, findCountryCode }) => {
        const nationality = readWrappedText(table, 'right', 'uyrugu');
        return {
            last_name: readName(table, 'soyadi'),
            first_name: readName(table, 'adi'),
            nationality_code: (nationality && findCountryCode?.(nationality)) || null,
            date_of_birth: parsePastDate(readSingleLine(table, 'right', 'dogumtarihi'), today),
            fingerprint_code: readFingerprintCode(table)
        };
    },
    travel: (table) => {
        const number = readSingleLine(table, 'right', 'belgeno')?.replace(/\s/g, '') || '';
        return { passport_number: DOCUMENT_NUMBER_PATTERN.test(number) ? number : null };
    },
    turkeyAddress: (table) => ({
        student_phone: parsePhone(readSingleLine(table, 'right', 'telefon1')) || parsePhone(readSingleLine(table, 'right', 'telefon2')),
        student_email: parseEmail(readSingleLine(table, 'right', 'eposta'))
    }),
    education: (table) => {
        const isTopkapi = isTopkapiSchool(readWrappedText(table, 'left', 'okuladi'));
        const number = readSingleLine(table, 'left', 'ogrencino') || '';
        return { student_number: isTopkapi && DOCUMENT_NUMBER_PATTERN.test(number) ? number : null };
    }
};

/**
 * Reads the portal's fields from positioned PDF pages, in any page order and among pages of other documents.
 *
 * A second copy of a form page must say the same: when two copies differ, or only one of them has the value, the
 * field stays null because it is not known which copy is the student's current form.
 *
 * @param {Array<{ text?: string, items: Array<{ str: string, x: number, y: number, width: number, height: number }> }>} pages
 * @param {{ findCountryCode?: (name: string) => string|null, today?: string }} [options] `today` is an ISO date.
 * @returns {{ fields: Record<string, string|null> }} Every field is present; null when it is not certain.
 */
export function readResidenceFormFields(pages, { findCountryCode, today = readIstanbulDate() } = {}) {
    const readings = new Map(RESIDENCE_FORM_FIELD_NAMES.map((name) => [name, new Set()]));
    for (const page of Array.isArray(pages) ? pages : []) {
        for (const { kind, table } of readTables(page)) {
            const values = TABLE_READERS[kind](table, { findCountryCode, today });
            for (const [name, value] of Object.entries(values)) readings.get(name).add(value);
        }
    }
    const fields = Object.fromEntries([...readings].map(([name, values]) => [name, values.size === 1 ? [...values][0] : null]));
    return { fields };
}
