import { readIstanbulDate } from './age.js';
import { foldTurkish } from './documentKindDetector.js';
import { CELL, measureText } from './residenceFormCells.js';
import {
    hasResidenceFormTitle, isTopkapiSchool, parseApplicationType, parseEmail, parsePastDate, parsePhone, RESIDENCE_FORM_FIELD_NAMES
} from './residenceFormFields.js';
/**
 * Reads the student's data from the text boxes that the office OCR engine found on one photographed or scanned page.
 *
 * The page is tilted, turned a little or seen at an angle, so the printed labels, whose arrangement is known, are used
 * to map the photo back to the flat form. A value is then taken only from inside its own box. The engine gives no
 * confidence per character: what cannot be checked by shape, place or length stays null, because a wrong value may go
 * unnoticed while an empty one is simply typed.
 */

/**
 * Centres of the printed labels on the flat form, in pixels of design/residence-form-example (1240 x 1754).
 * `plain` labels are printed in the regular weight of the values, so they also show how wide text comes out.
 */
const PAGE_LABELS = Object.freeze({
    1: {
        bold: [
            ['Kayıt Tarihi', 105, 228], ['Kayıt Numarası (Registration', 630, 228], ['Randevu Yeri (Place of', 611, 272],
            ['Başvuru Türü (Type of Application)', 183, 283], ['Başvurulan İkamet İzni Türü', 164, 331], ['Randevu Tarihi (Date of', 616, 330],
            ['Kalış Nedeni (Purpose of Stay)', 167, 398], ['Talep Edilen İzin Başlangıç Tarihi', 182, 449], ['Talep Edilen Bitiş Tarihi', 617, 448],
            ['Uyruk Kimlik No', 122, 524], ['Uyruğu', 656, 526], ['Soyadı', 90, 566], ['Diğer Uyruğu', 677, 566], ['Adı', 78, 607],
            ['Doğumdaki Uyruğu', 698, 606], ['Önceki Soyadı', 116, 646], ['Doğum Yeri', 672, 647], ['Baba Adı', 97, 686],
            ['Doğum Yeri Ülkesi', 695, 688], ['Anne Adı', 98, 728], ['Cinsiyeti', 660, 728], ['Yabancı Kimlik No', 130, 767],
            ['Medeni Hali', 671, 768], ['Doğum Tarihi', 678, 808], ['Biyometrik Fotoğraf Özelliklerini Sağlayamıyorum', 238, 848],
            ['UETS Adresi', 675, 847], ['Belge Türü', 105, 913], ['Belge No', 704, 913], ['Düzenleme Tarihi / Geçerlilik Tarihi', 187, 950],
            ['Veren Ülke / Makam', 741, 950], ['Tahakkuk No (Accrue No)', 154, 1088], ['Adres (Address)', 120, 1165],
            ['Telefon Numarası (Phone Number)', 183, 1187], ['E-Posta (E-Mail)', 122, 1212]
        ],
        plain: [
            ['(Date of Registration)', 135, 245], ['(Applied Residence Permit Type)', 174, 349], ['(Requested End Date)', 606, 466],
            ['(Requested Start Date)', 142, 467], ['Nationality', 664, 544], ['Foreign ID Number', 129, 544], ['Surname', 96, 586],
            ['Other Citizenship', 686, 585], ['Name', 86, 626], ['Nationality in Born', 690, 626], ['Previous Surname', 126, 667],
            ['Place of Birth', 674, 666], ['Born Country', 672, 706], ["Father's Name", 114, 707], ["Mother's Name", 115, 747], ['Gender', 656, 747],
            ['Foreigner ID Number', 136, 788], ['Marital Status', 674, 787], ['Date of Birth', 671, 828],
            ['(I Do Not Meet Biometric Photo Specifications)', 216, 864], ['UETS Address', 678, 862], ['Type of Document', 126, 932],
            ['Number of Document', 742, 931], ['Date of Issue / Date of Validity', 164, 969], ['Granting Country / Authority', 764, 970]
        ]
    },
    2: {
        bold: [
            ['Açık Adres', 106, 244], ['Telefon 1', 665, 242], ['Posta Kodu', 107, 290], ['Telefon 2', 666, 290], ['Şehir', 86, 338],
            ['E Posta', 660, 338], ['Ülke', 82, 384], ['Telefon 1', 666, 462], ['Adres', 89, 486], ['Telefon 2', 666, 509], ['Taşınma Tarihi', 120, 555],
            ['E Posta', 660, 557], ['Öğrenim Durumu', 127, 666], ['Okul Türü', 673, 667], ['Öğrenim Başlangıç Tarihi', 156, 708],
            ['Öğrenim Bitiş Tarihi', 710, 708], ['Okul Adı', 98, 752], ['Fakülte', 664, 752], ['Bölüm', 90, 792], ['Sınıf', 656, 793],
            ['Öğrenci No', 107, 835], ['Ülke', 655, 835], ['Şehir', 86, 880], ['Telefon 1', 670, 878], ['Posta Kodu', 107, 918], ['Telefon 2', 672, 918],
            ['Açık Adres', 104, 962], ['Başvuran Açıklaması', 140, 1008], ['Gelir Durumu', 113, 1080], ['Gelir Kaynağı', 680, 1080],
            ['Aylık Toplam Gelir', 131, 1122], ['Formasyon Mesleği', 700, 1121], ['Sağlık Sigortası Türü', 140, 1189], ['SİGORTA ŞİRKETİ', 696, 1188],
            ['Sağlık Sigortası Geçerlilik Tarihi', 178, 1226], ['Poliçe No', 666, 1226]
        ],
        plain: [
            ['Full Address', 108, 266], ['Phone 1', 663, 265], ['Postal Code', 107, 314], ['Phone 2', 662, 314], ['City', 81, 361], ['E-mail', 656, 360],
            ['Country', 93, 408], ['Phone 1', 662, 485], ['Address', 96, 510], ['Phone 1', 662, 532], ['Moving Date', 110, 578], ['E-mail', 655, 580],
            ['Educational Background', 147, 686], ['Type of School', 688, 686], ['Ending Date of Education', 721, 730],
            ['Beginning Date of Education', 160, 730], ['Name of School', 118, 772], ['Faculty', 662, 772], ['Year', 656, 812], ['Department', 106, 813],
            ['Student Number', 120, 856], ['Country', 665, 856], ['City', 80, 897], ['Phone1', 665, 898], ['Postal Code', 108, 938], ['Phone2', 664, 939],
            ['Full Address', 107, 984], ['Explanation', 106, 1030], ['Source of Income', 690, 1100], ['Income Status', 114, 1101],
            ['Total income per month', 144, 1140], ['Current Occupation', 698, 1139], ['Type of Health Insurance', 150, 1206],
            ['Insurance Company', 698, 1206], ['Validity Date of Health Insurance', 173, 1244], ['Policy Number', 682, 1244]
        ]
    }
});

/**
 * Value boxes on the flat form: left edge of the printed text, right border, middle and height of the row, and the
 * labels of the row that a merged text box may start with.
 */
const BOXES = Object.freeze({
    registrationDate: { page: 1, left: 314, right: 528, middle: 235, height: 44, labels: ['Kayıt Tarihi', '(Date of Registration)'] },
    applicationType: { page: 1, left: 314, right: 528, middle: 281, height: 44, labels: ['Başvuru Türü (Type of Application)'] },
    surname: { page: 1, left: 244, right: 625, middle: 577, height: 40, labels: ['Soyadı', 'Surname'] },
    firstName: { page: 1, left: 244, right: 625, middle: 617, height: 40, labels: ['Adı', 'Name'] },
    nationality: { page: 1, left: 807, right: 1194, middle: 536, height: 40, labels: ['Uyruğu', 'Nationality'] },
    printedCode: { page: 1, left: 244, right: 625, middle: 819, height: 40, labels: [] },
    birthDate: { page: 1, left: 807, right: 1194, middle: 819, height: 40, labels: ['Doğum Tarihi', 'Date of Birth'] },
    passportNumber: { page: 1, left: 881, right: 1194, middle: 922, height: 38, labels: ['Belge No', 'Number of Document'] },
    phone1: { page: 2, left: 811, right: 1195, middle: 474, height: 46, labels: ['Telefon 1', 'Phone 1'] },
    phone2: { page: 2, left: 811, right: 1195, middle: 521, height: 46, labels: ['Telefon 2', 'Phone 1', 'Phone 2'] },
    email: { page: 2, left: 811, right: 1195, middle: 568, height: 46, labels: ['E Posta', 'E-mail'] },
    schoolName: { page: 2, left: 307, right: 634, middle: 763, height: 40, labels: ['Okul Adı', 'Name of School'] },
    studentNumber: { page: 2, left: 307, right: 634, middle: 846, height: 42, labels: ['Öğrenci No', 'Student Number'] }
});

const MIN_LABELS = 12;
/** When most of the known words were misread, an unknown word on the same photo cannot be trusted either. */
const MIN_LEGIBLE_SHARE = 0.55;
/** The same for a number, among the same-column labels around it: digits are equally wide, so nothing else shows a misread one. */
const MIN_LEGIBLE_SHARE_NEAR_NUMBER = 0.65;
const NEAR_NUMBER = 90;
/** Horizontal split between the left and right label/value columns on the flat form (1240 px wide). */
const COLUMN_SPLIT_X = 500;
/**
 * How far a value may stand from its printed place: a later start or another width means lost or added characters. An
 * earlier start happens on bent paper; an added character there still shows in the width.
 */
const START_RANGE = [-18, 7];
/** Usual distance between the box of a value and its printed left edge. */
const LABEL_GAP = 4.5;
const WIDTH_TOLERANCE = 6.8;
/** Names and addresses have no fixed pattern, so also a lost narrow letter ("i", "l") must show in the width. */
const FREE_TEXT_WIDTH_TOLERANCE = 5.0;
/** Print narrower than its text means an added letter. Without one of these letters in the text, only a wide one could be added. */
const NARROW_CHARACTERS = /[Iİiıl.'’| -]/u;
const ROW_TOLERANCE = 11;
const LINE_SPACING = 17;
const MAX_TILT = Math.tan(20 * Math.PI / 180);

function toKey(text) {
    return foldTurkish(text).replace(/[^a-z0-9]/g, '');
}

const REFERENCE_LABELS = Object.freeze(Object.fromEntries(Object.entries(PAGE_LABELS).map(([page, { bold, plain }]) => [
    page,
    [...bold.map((label) => [...label, false]), ...plain.map((label) => [...label, true])]
        .map(([text, x, y, isPlain]) => ({ text, key: toKey(text), x, y, isPlain }))
])));

/** Whether two texts differ by at most `limit` (0 to 2) inserted, missing or replaced characters. */
function isWithinDistance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return false;
    let start = 0;
    while (start < a.length && a[start] === b[start]) start += 1;
    if (start === a.length || start === b.length) return true;
    if (limit === 0) return false;
    const restA = a.slice(start);
    const restB = b.slice(start);
    return isWithinDistance(restA.slice(1), restB.slice(1), limit - 1)
        || isWithinDistance(restA.slice(1), restB, limit - 1)
        || isWithinDistance(restA, restB.slice(1), limit - 1);
}

/** Short labels must be read exactly: "Adı" and "Soyadı" are close neighbours of other words. */
function isSameLabel(key, labelKey) {
    return isWithinDistance(key, labelKey, labelKey.length >= 14 ? 2 : Number(labelKey.length >= 7));
}

function readLines(lines) {
    return (Array.isArray(lines) ? lines : [])
        .filter((line) => Array.isArray(line) && typeof line[0] === 'string' && line[0].trim()
            && line.slice(1, 5).every(Number.isFinite) && line[3] > line[1] && line[4] > line[2])
        .map(([text, left, top, right, bottom]) => ({
            text: text.normalize('NFC').replace(/\s+/g, ' ').trim(),
            key: toKey(text),
            left,
            top,
            right,
            bottom,
            x: (left + right) / 2,
            y: (top + bottom) / 2,
            width: right - left,
            height: bottom - top
        }));
}

/** Solves a small linear system by elimination; null when it has no single solution. */
function solveLinear(matrix, vector) {
    const rows = matrix.map((row, index) => [...row, vector[index]]);
    for (let column = 0; column < rows.length; column += 1) {
        let pivot = column;
        for (let row = column + 1; row < rows.length; row += 1) {
            if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
        }
        if (Math.abs(rows[pivot][column]) < 1e-9) return null;
        [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
        for (let row = 0; row < rows.length; row += 1) {
            if (row === column) continue;
            const factor = rows[row][column] / rows[column][column];
            for (let index = column; index <= rows.length; index += 1) rows[row][index] -= factor * rows[column][index];
        }
    }
    return rows.map((row, index) => row[rows.length] / row[index]);
}

/** Best projective map (least squares) from photo points to points of the flat form. */
function fitProjection(pairs) {
    const originX = pairs.reduce((sum, { line }) => sum + line.x, 0) / pairs.length;
    const originY = pairs.reduce((sum, { line }) => sum + line.y, 0) / pairs.length;
    const scale = Math.max(...pairs.map(({ line }) => Math.hypot(line.x - originX, line.y - originY))) || 1;
    const matrix = Array.from({ length: 8 }, () => Array(8).fill(0));
    const vector = Array(8).fill(0);
    const addEquation = (row, value) => row.forEach((a, i) => {
        vector[i] += a * value;
        row.forEach((b, j) => { matrix[i][j] += a * b; });
    });
    for (const { line, label } of pairs) {
        const x = (line.x - originX) / scale;
        const y = (line.y - originY) / scale;
        const u = label.x / 1000;
        const v = label.y / 1000;
        addEquation([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
        addEquation([0, 0, 0, x, y, 1, -v * x, -v * y], v);
    }
    const h = solveLinear(matrix, vector);
    if (!h) return null;
    const project = (px, py) => {
        const x = (px - originX) / scale;
        const y = (py - originY) / scale;
        const depth = h[6] * x + h[7] * y + 1;
        return { x: 1000 * (h[0] * x + h[1] * y + h[2]) / depth, y: 1000 * (h[3] * x + h[4] * y + h[5]) / depth };
    };
    const unproject = (u, v) => {
        const u1 = u / 1000;
        const v1 = v / 1000;
        const a00 = h[0] - h[6] * u1;
        const a01 = h[1] - h[7] * u1;
        const b0 = u1 - h[2];
        const a10 = h[3] - h[6] * v1;
        const a11 = h[4] - h[7] * v1;
        const b1 = v1 - h[5];
        const det = a00 * a11 - a01 * a10;
        if (Math.abs(det) < 1e-12) return null;
        return [originX + scale * (b0 * a11 - b1 * a01) / det, originY + scale * (a00 * b1 - a10 * b0) / det];
    };
    return { project, unproject };
}

/** Finds the upright placement (shift, scale, tilt) that most single labels agree on. */
function findPlacement(pairs) {
    let best = [];
    for (let i = 0; i < pairs.length; i += 1) {
        for (let j = i + 1; j < pairs.length; j += 1) {
            const { line: a, label: p } = pairs[i];
            const { line: b, label: q } = pairs[j];
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const length = dx * dx + dy * dy;
            const du = q.x - p.x;
            const dv = q.y - p.y;
            if (length < 1 || du * du + dv * dv < 90_000) continue;
            const cos = (du * dx + dv * dy) / length;
            const sin = (dv * dx - du * dy) / length;
            if (cos <= 0 || Math.abs(sin) > cos * MAX_TILT) continue;
            const agreeing = pairs.filter(({ line, label }) => {
                const x = line.x - a.x;
                const y = line.y - a.y;
                return Math.abs(p.x + cos * x - sin * y - label.x) < 60 && Math.abs(p.y + sin * x + cos * y - label.y) < 60;
            });
            if (agreeing.length > best.length) best = agreeing;
        }
    }
    return best;
}

/** Pairs every label with the box of that wording nearest to its place. */
function matchLabels(labels, candidates, project, tolerance) {
    const matches = [];
    for (const label of labels) {
        let nearest = null;
        for (const line of candidates.get(label.key)) {
            const place = project(line.x, line.y);
            const distance = Math.max(Math.abs(place.x - label.x), Math.abs(place.y - label.y));
            if (distance <= tolerance && (!nearest || distance < nearest.distance)) {
                nearest = { label, line, distance, dx: place.x - label.x, dy: place.y - label.y };
            }
        }
        if (nearest) matches.push(nearest);
    }
    return matches;
}

/** Lays one form page over the photo; null when too few labels are found where they belong. */
function locatePage(lines, pageNumber) {
    const labels = REFERENCE_LABELS[pageNumber];
    const candidates = new Map(labels.map(({ key }) => [key, []]));
    for (const line of lines) {
        if (line.key.length < 3 || line.key.length > 60) continue;
        for (const [key, found] of candidates) if (isSameLabel(line.key, key)) found.push(line);
    }
    const single = labels.filter(({ key }) => candidates.get(key).length === 1 && labels.filter((label) => label.key === key).length === 1);
    let matches = findPlacement(single.map((label) => ({ label, line: candidates.get(label.key)[0] })));
    let fit = null;
    for (const tolerance of [40, 20, 10]) {
        if (matches.length < MIN_LABELS) return null;
        fit = fitProjection(matches);
        if (!fit) return null;
        matches = matchLabels(labels, candidates, fit.project, tolerance);
    }
    return matches.length < MIN_LABELS ? null : { pageNumber, project: fit.project, unproject: fit.unproject, matches };
}

/** Boxes in form coordinates. The engine's boxes are upright, so a tilted line has a box that is too high and too wide. */
function flattenLines(lines, project) {
    return lines.map((line) => {
        const center = project(line.x, line.y);
        const right = project(line.x + 50, line.y);
        const cos = right.x - center.x;
        const sin = right.y - center.y;
        const scale = Math.hypot(cos, sin) / 50;
        const c = Math.abs(cos) / (scale * 50);
        const s = Math.abs(sin) / (scale * 50);
        const width = (line.width * c - line.height * s) / (c * c - s * s) * scale;
        return { text: line.text, x0: center.x - width / 2, x1: center.x + width / 2, y: center.y, width };
    });
}

/** Width of a text box as the engine draws it: slightly narrower print plus a fixed margin around the text. */
function expectBoxWidth(text) {
    return measureText(text) * 0.98 + 8.5;
}

/** Removes the label from a box in which the engine joined label and value; null when it starts otherwise. */
function removeLabel(text, labels) {
    for (const label of labels) {
        const labelKey = toKey(label);
        for (let end = 1; end < text.length; end += 1) {
            if (text[end] === ' ' && toKey(text.slice(0, end)) === labelKey) return text.slice(end + 1);
        }
    }
    return null;
}

function locateBoxShift(page, box) {
    if (box.page !== page.pageNumber) return null;
    const around = page.matches.filter(({ label }) => Math.abs(label.y - box.middle) < 70);
    if (around.length < 3) return null;
    return { dx: median(around.map((match) => match.dx)), dy: median(around.map((match) => match.dy)) };
}

/**
 * Reads one value box as its lines of text; null when it is empty or anything about it is unusual.
 * The place is corrected by the labels around it, because paper bends and a form may be printed a little shifted.
 */
function readBox(page, name) {
    const box = BOXES[name];
    const shift = locateBoxShift(page, box);
    if (!shift) return null;
    const { dx, dy } = shift;
    const middle = box.middle + dy;
    const labelLines = new Set(page.matches.map(({ line }) => page.lines.indexOf(line)));
    const pieces = page.flat.filter((piece, index) => !labelLines.has(index)
        && Math.abs(piece.y - middle) < box.height / 2 - 2 && piece.x1 > box.left + dx + 8 && piece.x0 < box.right + dx - 4);
    if (pieces.length === 0 || pieces.length > 2 || pieces.some(({ x1 }) => x1 > box.right + dx + 6)) return null;
    const rows = [...pieces].sort((a, b) => a.y - b.y);
    const isOneRow = rows.length === 1 && Math.abs(rows[0].y - middle) <= ROW_TOLERANCE;
    const isTwoRows = rows.length === 2 && Math.abs(rows[1].y - rows[0].y - LINE_SPACING) < 6
        && Math.abs((rows[0].y + rows[1].y) / 2 - middle) <= ROW_TOLERANCE;
    if (!isOneRow && !isTwoRows) return null;
    const texts = rows.map(({ text, x0, x1 }) => {
        const start = x0 - dx - box.left;
        if (start > START_RANGE[1]) return null;
        if (start >= START_RANGE[0]) return { text, width: x1 - x0, hasMatchedLabel: false };
        const value = removeLabel(text, box.labels);
        return value && { text: value, width: x1 - dx - box.left + LABEL_GAP, hasMatchedLabel: true };
    });
    return texts.every(Boolean) ? texts : null;
}

function median(values) {
    return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/** Compares the printed length with the text: a digit that the engine dropped or doubled shows here. */
function hasExpectedWidth({ text, width }, tolerance) {
    const difference = width - expectBoxWidth(text);
    return difference <= tolerance && -difference <= (NARROW_CHARACTERS.test(text) ? tolerance : WIDTH_TOLERANCE);
}

function readSingleLine(page, name, { normalize = (text) => text, tolerance = WIDTH_TOLERANCE } = {}) {
    const lines = readBox(page, name);
    if (lines?.length !== 1) return '';
    const text = normalize(lines[0].text);
    return hasExpectedWidth({ text, width: lines[0].width }, tolerance) ? text : '';
}

function readWrappedText(page, name, tolerance = WIDTH_TOLERANCE) {
    const lines = readBox(page, name);
    return lines?.every((line) => hasExpectedWidth(line, tolerance)) ? lines.map(({ text }) => text).join(' ') : '';
}

/** Whether a label in the row of this box was read letter by letter, so the photo is legible right there. */
function isRowLegible(page, name) {
    const keys = BOXES[name].labels.map(toKey);
    return page.matches.some(({ label, line }) => keys.includes(label.key) && line.key === label.key
        && Math.abs(label.y - BOXES[name].middle) < BOXES[name].height / 2)
        || Boolean(readBox(page, name)?.some(({ hasMatchedLabel }) => hasMatchedLabel));
}

/** Whether the same-column labels around this box were read letter by letter; a blurred, shaded or folded spot fails here. */
function isAreaLegible(page, name) {
    const box = BOXES[name];
    const near = REFERENCE_LABELS[page.pageNumber].filter(({ x, y }) => (x < COLUMN_SPLIT_X) === (box.left < COLUMN_SPLIT_X)
        && Math.abs(y - box.middle) < NEAR_NUMBER);
    const read = page.matches.filter(({ label, line }) => near.includes(label) && label.key === line.key);
    return isRowLegible(page, name) && read.length >= near.length * MIN_LEGIBLE_SHARE_NEAR_NUMBER;
}

const NAME_PATTERN = /^[A-ZÇĞİÖŞÜÂÎÛ][A-ZÇĞİÖŞÜÂÎÛ .'’-]*$/u;

/**
 * Names are printed in capitals. A small "i" among them can only be the dotted capital, but other lost marks (S for Ş)
 * cannot be noticed here; the student compares the names with the form.
 */
function readName(page, name) {
    if (!isRowLegible(page, name)) return null;
    const text = readWrappedText(page, name, FREE_TEXT_WIDTH_TOLERANCE).replace(/i/g, 'İ').replace(/ı/g, 'I');
    return NAME_PATTERN.test(text) ? text : null;
}

/**
 * Candidate name for on-device cell verification: keeps everything except the width rule and additionally maps
 * accented I misreads (Í/Ì/Î/Ï) to İ so the cell check decides each I/İ dot from the original photo.
 */
function readNameCandidate(page, name) {
    if (!isRowLegible(page, name)) return null;
    const lines = readBox(page, name);
    if (!lines) return null;
    const text = lines.map(({ text: part }) => part).join(' ').replace(/[iÍÌÎÏíìîï]/g, 'İ').replace(/ı/g, 'I');
    return NAME_PATTERN.test(text) ? text : null;
}

/** The form prints birth dates as "7 / 11 / 2005"; the engine often drops the blanks. */
function readDate(page, name, today) {
    if (!isAreaLegible(page, name)) return null;
    const rawDate = readSingleLine(page, name);
    if (rawDate) return parsePastDate(rawDate.replace(/ ?\/ ?/g, ' / '), today);
    return parsePastDate(readSingleLine(page, name, { normalize: (text) => text.replace(/ ?\/ ?/g, ' / ') }), today);
}

/** The form is printed on or after its registration date, and the time of printing stands in the footer. */
function readRegistrationDate(page, today) {
    const date = readDate(page, 'registrationDate', today);
    const printed = page.lines.map(({ text }) => /^(\d{2}\.\d{2}\.\d{4}) ?\d{2}:\d{2}:\d{2}$/.exec(text)).find(Boolean);
    const printDate = printed && parsePastDate(printed[1], today);
    return printDate && date > printDate ? null : date;
}

function readNationality(page, findCountryCode) {
    const text = readWrappedText(page, 'nationality');
    if (!text || !findCountryCode) return null;
    // A capital I at the start looks like a small L; the name must still match a country completely.
    return findCountryCode(text) || findCountryCode(text.replace(/^l/, 'I')) || null;
}

/** Characters that look alike in print: the first is the digit, the others are the letters. */
const LOOKALIKES = ['0OQD', '1IL', '2Z', '5S', '6G', '8B'];
/** Usual passport numbers, one letter (L) or digit (D) per character. */
const PASSPORT_SHAPES = Object.freeze([
    ...[6, 7, 8, 9].flatMap((digits) => [`L${'D'.repeat(digits)}`, `LL${'D'.repeat(digits)}`]),
    ...[7, 8, 9].map((digits) => 'D'.repeat(digits)),
    'DDLLDDDDD'
]);
/** Passport numbers of single countries, only used to choose between readings that look alike. */
const PASSPORT_PATTERNS = Object.freeze({
    AF: /^[OP]\d{8}$/, AZ: /^C\d{8}$/, CI: /^\d{2}[A-Z]{2}\d{5}$/, EG: /^A\d{8}$/, IQ: /^[A-Z]\d{8}$/, IR: /^[A-Z]\d{8}$/, KG: /^[A-Z]{2}\d{7}$/,
    KZ: /^N\d{8}$/, MA: /^[A-Z]{2}\d{7}$/, PK: /^[A-Z]{2}\d{7}$/, RU: /^\d{9}$/, SY: /^N\d{9}$/, TJ: /^\d{9}$/, TM: /^A\d{7}$/, UZ: /^[A-Z]{2}\d{7}$/
});

/** All readings of a character as the wanted kind; none when it does not look like one. */
function readAs(character, kind) {
    const isDigit = /\d/.test(character);
    if (isDigit === (kind === 'D')) return [character];
    const group = LOOKALIKES.find((characters) => characters.includes(character));
    if (!group) return [];
    return kind === 'D' ? [group[0]] : [...group.slice(1)];
}

function listPassportReadings(text) {
    const readings = new Set();
    for (const shape of PASSPORT_SHAPES.filter(({ length }) => length === text.length)) {
        let partial = [''];
        for (const [index, character] of [...text].entries()) {
            const options = readAs(character, shape[index]);
            partial = partial.flatMap((start) => options.map((option) => start + option));
        }
        partial.forEach((reading) => readings.add(reading));
    }
    return [...readings];
}

/**
 * Takes a passport number when look-alike characters leave one reading ("FA7731906", or "C04718256" narrowed by the
 * country's pattern), or without a country pattern when the OCR text itself already has a valid passport shape.
 */
function readPassportNumber(page, nationalityCode) {
    if (!isAreaLegible(page, 'passportNumber')) return null;
    const text = readSingleLine(page, 'passportNumber');
    if (!/^[A-Z0-9]+$/.test(text)) return null;
    const pattern = PASSPORT_PATTERNS[nationalityCode];
    const readings = listPassportReadings(text).filter((reading) => !pattern || pattern.test(reading));
    if (readings.length === 1) return readings[0];
    if (!pattern && readings.includes(text)) return text;
    return null;
}

const KNOWN_MAIL_DOMAINS = ['gmail.com', 'hotmail.com', 'outlook.com', 'yahoo.com', 'icloud.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'mail.com', 'live.com', 'ymail.com'];

function validateEmailText(rawText) {
    const email = parseEmail(rawText);
    if (!email || !/^[a-z0-9_+-]+(\.[a-z0-9_+-]+)*@([a-z0-9-]+\.)+[a-z]{2,}$/.test(email)) return null;
    // "l" beside a digit, or a lone "1" beside letters, may be the other one; the same holds for "o" and "0".
    if (/[lo]\d|\d[lo]|(?<!\d)[01](?!\d)(?<=[a-z].)|(?<!\d)[01](?=[a-z])/.test(email)) return null;
    const domain = email.split('@')[1];
    const isAlmostKnown = !KNOWN_MAIL_DOMAINS.includes(domain) && KNOWN_MAIL_DOMAINS.some((known) => isWithinDistance(domain, known, 1));
    return isAlmostKnown ? null : email;
}

/** An address has no spare information: any character that may be another one makes it unusable. */
function readEmail(page) {
    if (!isAreaLegible(page, 'email')) return null;
    return validateEmailText(readSingleLine(page, 'email', { tolerance: FREE_TEXT_WIDTH_TOLERANCE }));
}

function readEmailCandidate(page) {
    if (!isAreaLegible(page, 'email')) return null;
    const lines = readBox(page, 'email');
    return lines?.length === 1 ? validateEmailText(lines[0].text) : null;
}

/** The second phone counts only when the first box is empty, not when it could not be read. */
function readPhone(page) {
    const name = page.flat.some((piece) => piece.x0 > BOXES.phone1.left - 20 && Math.abs(piece.y - BOXES.phone1.middle) < BOXES.phone1.height / 2)
        ? 'phone1' : 'phone2';
    return isAreaLegible(page, name) ? parsePhone(readSingleLine(page, name)) : null;
}

function readStudentNumber(page) {
    if (!isAreaLegible(page, 'studentNumber') || !isTopkapiSchool(readWrappedText(page, 'schoolName'))) return null;
    const text = readSingleLine(page, 'studentNumber');
    return /^\d{5,20}$/.test(text) ? text : null;
}

const CODE_DIGIT = '[0-9OoQIiLl|!SsBZz]';
const CODE_LETTER = '[A-Za-km-z0-9|!]';
const CODE_PATTERN = new RegExp(
    `(?<![A-Za-z0-9])[Gg][ .-]?[Ii1Ll|!]((?:[ .-]?${CODE_DIGIT}){4})((?:[ .-]?${CODE_LETTER}){2})((?:[ .-]?${CODE_DIGIT}){9})(?![ .-]?[A-Za-z0-9])`, 'g'
);
const TO_DIGIT = { O: '0', o: '0', Q: '0', I: '1', i: '1', L: '1', l: '1', '|': '1', '!': '1', S: '5', s: '5', B: '8', Z: '2', z: '2' };
const TO_LETTER = { 0: 'O', 1: 'I', '|': 'I', '!': 'I', 2: 'Z', 5: 'S', 8: 'B' };

/** Finds codes of the form GI + 4 digits + 2 letters + 9 digits; the position tells letters and digits apart. */
function findCodes(text) {
    const convert = (part, table) => [...part.replace(/[ .-]/g, '')].map((character) => table[character] || character).join('').toUpperCase();
    return [...text.matchAll(CODE_PATTERN)]
        .map(([, start, letters, end]) => `GI${convert(start, TO_DIGIT)}${convert(letters, TO_LETTER)}${convert(end, TO_DIGIT)}`)
        .filter((code) => /^GI\d{4}[A-Z]{2}\d{9}$/.test(code));
}

const MISREAD_PREFIX = '[GgCc6Oo04$SsQ&][Ii1l|!J]';
const MISREAD_START_PATTERN = new RegExp(`^${MISREAD_PREFIX}[A-Z0-9]*$`);
const MISREAD_CODE_PATTERN = new RegExp(`^${MISREAD_PREFIX}(\\d{4}[A-Z]{2}\\d{9})$`);

/**
 * Restores a handwritten "GI" that was misread ("$I3403…", "C13401…"). Every code starts with it, so nothing is
 * guessed, but only when the text is nothing except the code and its other 15 characters need no correction.
 */
function restorePrefix(text) {
    const rest = MISREAD_CODE_PATTERN.exec(text.replace(/ /g, ''))?.[1];
    return rest ? [`GI${rest}`] : [];
}

function mayContinue(text) {
    const compact = text.replace(/ /g, '');
    return /(^|[^A-Za-z0-9])[Gg][^A-Za-z]{0,2}[Ii1Ll|!]?[^A-Za-z]*[A-Za-z]{0,2}[^A-Za-z]*$/.test(text)
        || (compact.length < 17 && MISREAD_START_PATTERN.test(compact));
}

/** Codes in one box, or continued in the one or two boxes right beside it. */
function findCodesFrom(piece, flat) {
    const readCodes = (text) => [...new Set([...findCodes(text), ...restorePrefix(text)])];
    let codes = readCodes(piece.text);
    let text = piece.text;
    let last = piece;
    for (let count = 0; codes.length === 0 && count < 2 && mayContinue(text); count += 1) {
        const next = flat.filter(({ x0, y }) => Math.abs(y - last.y) < 14 && x0 > last.x1 - 10 && x0 < last.x1 + 45).sort((a, b) => a.x0 - b.x0)[0];
        if (!next) break;
        text += ` ${next.text}`;
        last = next;
        codes = readCodes(text);
    }
    return codes;
}

/** The code is printed below "Yabancı Kimlik No" or written by hand anywhere on page 1; two different codes give none. */
function readCode(page) {
    const none = { code: null, isHandwritten: false };
    if (page.pageNumber !== 1) return none;
    const found = page.flat.flatMap((piece) => findCodesFrom(piece, page.flat).map((code) => ({ code, piece })));
    if (new Set(found.map(({ code }) => code)).size !== 1) return none;
    const box = BOXES.printedCode;
    const isInBox = ({ x0, y }) => Math.abs(y - box.middle) < box.height / 2 && x0 > box.left - 20 && x0 < box.right;
    const { code } = found[0];
    if (!found.some(({ piece }) => isInBox(piece))) return { code, isHandwritten: true };
    return readSingleLine(page, 'printedCode', { normalize: (text) => findCodes(text)[0] || '' }) === code ? { code, isHandwritten: false } : none;
}

const APPLICATION_TYPE_TEXTS = ['İlk Başvuru', 'Uzatma Başvurusu', 'Geçiş Başvurusu'];

/** Only three texts are possible and they are far apart, so "lk Başvuru" can still mean only one of them. */
function readApplicationType(page) {
    const key = toKey(readBox(page, 'applicationType')?.map(({ text }) => text).join(' ') ?? '');
    return parseApplicationType(APPLICATION_TYPE_TEXTS.find((text) => isWithinDistance(key, toKey(text), 2)) ?? '');
}

function readPage(page, { findCountryCode, today }) {
    if (page.pageNumber === 2) {
        return { student_phone: readPhone(page), student_email: readEmail(page), student_number: readStudentNumber(page) };
    }
    const nationalityCode = readNationality(page, findCountryCode);
    return {
        last_name: readName(page, 'surname'),
        first_name: readName(page, 'firstName'),
        nationality_code: nationalityCode,
        date_of_birth: readDate(page, 'birthDate', today),
        passport_number: readPassportNumber(page, nationalityCode),
        application_type: readApplicationType(page),
        residence_application_date: readRegistrationDate(page, today)
    };
}

const MAX_ANCHORS = 24;
const CELL_CANDIDATES = Object.freeze({
    1: [['last_name', 'surname', readNameCandidate], ['first_name', 'firstName', readNameCandidate]],
    2: [['student_email', 'email', readEmailCandidate]]
});

function selectAnchors(matches) {
    const seen = new Set();
    const unique = [];
    for (const match of [...matches].sort((a, b) => a.label.y - b.label.y || a.label.x - b.label.x)) {
        if (seen.has(match.line)) continue;
        seen.add(match.line);
        unique.push([match.line.left, match.line.top, match.line.right, match.line.bottom]);
    }
    if (unique.length <= MAX_ANCHORS) return unique;
    return Array.from({ length: MAX_ANCHORS }, (_, index) => unique[Math.floor(index * unique.length / MAX_ANCHORS)]);
}

function cellQuad(page, name) {
    const box = BOXES[name];
    const shift = locateBoxShift(page, box);
    if (!shift) return null;
    const left = box.left + shift.dx - 10;
    const right = left + CELL.width;
    const halfHeight = box.height / 2 - 3;
    const top = box.middle + shift.dy - halfHeight;
    const bottom = box.middle + shift.dy + halfHeight;
    const quad = [[left, top], [right, top], [right, bottom], [left, bottom]].map(([u, v]) => page.unproject(u, v));
    return quad.every(Boolean) ? quad : null;
}

function buildCells(page) {
    const items = [];
    for (const [field, boxName, readCandidate] of CELL_CANDIDATES[page.pageNumber] || []) {
        const text = readCandidate(page, boxName);
        if (!text) continue;
        const quad = cellQuad(page, boxName);
        if (quad) items.push({ field, text, quad });
    }
    return { anchors: selectAnchors(page.matches), items };
}

function isLegible({ pageNumber, matches }) {
    return matches.filter(({ label, line }) => label.key === line.key).length >= REFERENCE_LABELS[pageNumber].length * MIN_LEGIBLE_SHARE;
}

/**
 * Reads one page of the form from the text boxes of the OCR engine.
 * @param {Array<[string, number, number, number, number]>} lines Text with left, top, right and bottom in pixels; y grows down.
 * @param {{ findCountryCode?: (name: string) => string|null, today?: string }} [options] `today` is an ISO date.
 * @returns {{ isForm: boolean, fields: Record<string, string|null>, codeIsHandwritten: boolean, cells: { anchors: Array<[number, number, number, number]>, items: Array<{ field: string, text: string, quad: Array<[number, number]> }> }|null }}
 *   Every field is present and null when it is not certain. `codeIsHandwritten` is true for a code outside its printed box.
 */
export function readScannedFormPage(lines, { findCountryCode, today = readIstanbulDate() } = {}) {
    const fields = Object.fromEntries(RESIDENCE_FORM_FIELD_NAMES.map((name) => [name, null]));
    const boxes = readLines(lines);
    const [located] = [1, 2].map((pageNumber) => locatePage(boxes, pageNumber)).filter(Boolean)
        .sort((a, b) => b.matches.length - a.matches.length);
    if (!located) return { isForm: boxes.some(({ text }) => hasResidenceFormTitle(text)), fields, codeIsHandwritten: false, cells: null };
    if (!isLegible(located)) return { isForm: true, fields, codeIsHandwritten: false, cells: null };
    const page = { ...located, lines: boxes, flat: flattenLines(boxes, located.project) };
    const { code, isHandwritten } = readCode(page);
    return {
        isForm: true,
        fields: { ...fields, ...readPage(page, { findCountryCode, today }), fingerprint_code: code },
        codeIsHandwritten: isHandwritten,
        cells: buildCells(page)
    };
}
