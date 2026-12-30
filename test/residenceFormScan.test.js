import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { findCountryCodeByName } from '../src/public/countryData.js';
import { RESIDENCE_FORM_FIELD_NAMES } from '../src/shared/residenceFormFields.js';
import { readScannedFormPage } from '../src/shared/residenceFormScan.js';

// Output of the office OCR engine (PP-OCRv5) for made-up forms; "real-layout" comes from design/residence-form-example.
const readFixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/residence-form-scan/${name}.json`, import.meta.url), 'utf8'));
const FIXTURES = Object.fromEntries(['real-layout-page-1', 'real-layout-page-2', 'tilted-page-1', 'perspective-page-1', 'tilted-shadow-page-2', 'blurred-page-1']
    .map((name) => [name, readFixture(name)]));
const EMPTY = Object.freeze(Object.fromEntries(RESIDENCE_FORM_FIELD_NAMES.map((name) => [name, null])));

function read(lines, today = '2027-01-10') {
    return readScannedFormPage(lines, { findCountryCode: findCountryCodeByName, today });
}

/** Reads a fixture after replacing the box with this text by a changed copy, by several boxes or by nothing. */
function readChanged(name, text, change) {
    let count = 0;
    const lines = FIXTURES[name].flatMap((line) => {
        if (line[0] !== text) return [line];
        count += 1;
        return change(line);
    });
    assert.ok(count > 0, `${text} is part of ${name}`);
    return read(lines);
}

function readWithText(name, from, to) {
    return readChanged(name, from, ([, ...box]) => [[to, ...box]]).fields;
}

const PAGE_1 = 'perspective-page-1';
const PAGE_2 = 'tilted-shadow-page-2';
const PAGE_1_FIELDS = Object.freeze({
    ...EMPTY, last_name: 'DENEME', first_name: 'MUHAMMED ALI', nationality_code: 'SY', date_of_birth: '2003-08-21', passport_number: 'N014482913',
    application_type: 'transition', residence_application_date: '2026-12-20', fingerprint_code: 'GI3402AB908172635'
});
const PAGE_2_FIELDS = Object.freeze({
    ...EMPTY, student_phone: '+905000000003', student_email: 'fnumune@example.org', student_number: '26020991854'
});

test('reads tilted, angled and shadowed pages', () => {
    const page1 = read(FIXTURES[PAGE_1]);
    assert.deepEqual({ isForm: page1.isForm, fields: page1.fields, codeIsHandwritten: page1.codeIsHandwritten }, { isForm: true, fields: PAGE_1_FIELDS, codeIsHandwritten: false });
    assert.ok(page1.cells && page1.cells.anchors.length <= 24 && page1.cells.anchors.length >= 12);
    assert.deepEqual(page1.cells.items.map(({ field, text }) => [field, text]), [['last_name', 'DENEME'], ['first_name', 'MUHAMMED ALI']]);
    const page2 = read(FIXTURES[PAGE_2]);
    assert.deepEqual({ isForm: page2.isForm, fields: page2.fields, codeIsHandwritten: page2.codeIsHandwritten }, { isForm: true, fields: PAGE_2_FIELDS, codeIsHandwritten: false });
    assert.deepEqual(page2.cells.items.map(({ field, text }) => [field, text]), [['student_email', 'fnumune@example.org']]);
    assert.deepEqual(read(FIXTURES['tilted-page-1']).fields, {
        ...EMPTY, last_name: 'ÇAĞLAYAN IŞIK', first_name: 'GÜLİZAR ŞULE', nationality_code: 'KG', date_of_birth: '2005-11-07', passport_number: 'PE0451823',
        application_type: 'renewal', residence_application_date: '2026-12-20'
    });
});

test('reads the layout of the real form', () => {
    assert.deepEqual(read(FIXTURES['real-layout-page-1']).fields, {
        ...EMPTY, last_name: 'ÖRNEK', first_name: 'AYLİN', nationality_code: 'KZ', date_of_birth: '2004-03-15', passport_number: 'N12345678',
        application_type: 'initial', residence_application_date: '2027-01-04', fingerprint_code: 'GI3401PC012345678'
    });
    assert.deepEqual(read(FIXTURES['real-layout-page-2']).fields, {
        ...EMPTY, student_phone: '+905000000000', student_email: 'ornek.ogrenci@example.com', student_number: '27012345678'
    });
});

test('a tilted photo keeps a name that came out narrower when no narrow letter can have been added', () => {
    // The box of a tilted line is some pixels off: "ÖRNEK" measured 3.8 narrower on a clean photo turned by 2 degrees.
    const narrower = (pixels) => ([text, left, top, right, bottom]) => [[text, left, top, right - pixels, bottom]];
    const scale = 2300 / 1754;
    const [name, text, field] = [PAGE_1, 'DENEME', 'last_name'];
    assert.equal(readChanged(name, text, narrower(Math.round(4.6 * scale))).fields[field], text);
    assert.equal(readChanged(name, text, narrower(Math.round(9 * scale))).fields[field], null);
    // An "I" more than printed is as narrow as this difference, so such a text stays unread.
    for (const longer of [`${text}I`, `I${text}`]) {
        assert.equal(readChanged(name, text, ([, left, top, right, bottom]) => [[longer, left, top, right - 2, bottom]]).fields[field], null);
    }
    // Wider print means a lost letter; there the narrow limit stays.
    assert.equal(readChanged(name, text, narrower(Math.round(-4.6 * scale))).fields[field], null);
});

test('a photo on which most labels were misread is a form without values', () => {
    assert.deepEqual(read(FIXTURES['blurred-page-1']), { isForm: true, fields: EMPTY, codeIsHandwritten: false, cells: null });
});

test('nothing, garbage and other documents give nothing', () => {
    const nothing = { isForm: false, fields: EMPTY, codeIsHandwritten: false, cells: null };
    const certificate = [['ÖĞRENCİ BELGESİ', 300, 100, 700, 140], ['Adı', 100, 300, 140, 320], ['BAŞKA', 300, 300, 380, 320], ['Soyadı', 100, 340, 160, 360],
        ['KİŞİ', 300, 340, 360, 360], ['Öğrenci No', 100, 380, 190, 400], ['11111111111', 300, 380, 420, 400], ['GI3401PC012345678', 300, 500, 480, 520]];
    for (const lines of [[], null, undefined, [null, [], ['x'], ['a', 1, 2, 1, 2], [5, 0, 0, 9, 9], ['b', NaN, 0, 5, 5]], certificate]) assert.deepEqual(read(lines), nothing);
    assert.equal(read([['İKAMET İZNİ ÖĞRENCİ KAYIT FORMU', 300, 100, 700, 130]]).isForm, true);
});

test('labels alone, or values alone, give no values', () => {
    const values = new Set(['DENEME', 'MUHAMMED ALI', 'Suriye Arap Cumhuriyeti', '21 /8 /2003', 'N014482913', 'Geçiş Başvurusu', '20.12.2026', 'GI3402AB908172635']);
    assert.deepEqual(read(FIXTURES[PAGE_1].filter(([text]) => !values.has(text))).fields, EMPTY);
    assert.deepEqual(read(FIXTURES[PAGE_1].filter(([text]) => values.has(text))).fields, EMPTY);
});

test('every empty box stays empty while its neighbours are full', () => {
    const boxes = { DENEME: 'last_name', 'MUHAMMED ALI': 'first_name', '21 /8 /2003': 'date_of_birth', N014482913: 'passport_number', 'Geçiş Başvurusu': 'application_type', '20.12.2026': 'residence_application_date', GI3402AB908172635: 'fingerprint_code' };
    for (const [text, field] of Object.entries(boxes)) {
        assert.deepEqual(readChanged(PAGE_1, text, () => []).fields, { ...PAGE_1_FIELDS, [field]: null }, field);
    }
});

test('a value that moved to another row or was cut at the start is not taken', () => {
    const move = (dx, dy) => ([text, left, top, right, bottom]) => [[text, left + dx, top + dy, right + dx, bottom + dy]];
    for (const [dx, dy] of [[0, 25], [0, -25], [30, 0], [-40, 0]]) assert.equal(readChanged(PAGE_1, 'DENEME', move(dx, dy)).fields.last_name, null, `${dx} ${dy}`);
    assert.equal(readChanged(PAGE_1, 'DENEME', ([, left, ...box]) => [['ENEME', left + 13, ...box]]).fields.last_name, null);
});

test('a dropped or doubled character shows in the printed length', () => {
    assert.equal(readWithText(PAGE_1, 'N014482913', 'N01482913').passport_number, null);
    assert.equal(readWithText(PAGE_1, 'N014482913', 'N0144482913').passport_number, null);
    assert.equal(readWithText(PAGE_1, '21 /8 /2003', '1 /8 /2003').date_of_birth, null);
    assert.equal(readWithText(PAGE_1, 'DENEME', 'DENME').last_name, null);
    assert.equal(readWithText(PAGE_2, '26020991854', '2602099184').student_number, null);
    assert.equal(readWithText(PAGE_2, 'fnumune@example.org', 'fnumue@example.org').student_email, null);
});

test('label and value joined in one box are separated', () => {
    const label = FIXTURES[PAGE_1].find(([text]) => text === 'Surname');
    const value = FIXTURES[PAGE_1].find(([text]) => text === 'DENEME');
    const joined = ['Surname DENEME', label[1], value[2], value[3], value[4]];
    const lines = FIXTURES[PAGE_1].filter((line) => line !== label && line !== value);
    assert.equal(read([...lines, joined]).fields.last_name, 'DENEME');
    assert.equal(read([...lines, ['Sumame DENEME', ...joined.slice(1)]]).fields.last_name, null);
});

test('names: capitals only, a small i is the dotted capital, damaged text is dropped', () => {
    assert.equal(readWithText(PAGE_1, 'MUHAMMED ALI', 'MUHAMMED ALi').first_name, 'MUHAMMED ALİ');
    for (const text of ['MUHAMMED AL1', 'MUHAMMEd ALI', 'MUHAMMED_ALI', 'MUHAMMED ÁLI', '-']) assert.equal(readWithText(PAGE_1, 'MUHAMMED ALI', text).first_name, null, text);
});

test('passport numbers with look-alike characters need a deciding shape or country', () => {
    const readPassport = (number, country = 'Suriye Arap Cumhuriyeti') => {
        const lines = FIXTURES[PAGE_1].map(([text, ...box]) => {
            if (text === 'N014482913') return [number, ...box];
            return [text === 'Suriye Arap Cumhuriyeti' ? country : text, ...box];
        });
        return read(lines).fields.passport_number;
    };
    assert.equal(readPassport('N014482913'), 'N014482913');
    assert.equal(readPassport('NO14482913'), 'N014482913', 'the country has one letter');
    assert.equal(readPassport('N014482913', 'x'), 'N014482913', 'without a country pattern, trust a direct valid-shape OCR reading');
    assert.equal(readPassport('N714482913', 'x'), 'N714482913');
    assert.equal(readPassport('N7I4482913', 'x'), 'N714482913', 'a digit is certain there');
    assert.equal(readPassport('M714482913'), null, 'not a number of this country');
    for (const text of ['N71448291', 'n714482913', 'N71448-913', 'N71448 2913']) assert.equal(readPassport(text, 'x'), null, text);
});

test('dates must be real, in the past and not after the printing time in the footer', () => {
    for (const text of ['31 /9 /2003', '21 /8 /2030', '21 /8 2003', '2I /8 /2003']) assert.equal(readWithText(PAGE_1, '21 /8 /2003', text).date_of_birth, null, text);
    assert.equal(readWithText(PAGE_1, '20.12.2026', '20.12.2025').residence_application_date, '2025-12-20');
    assert.equal(readWithText(PAGE_1, '20.12.2026', '28.12.2026').residence_application_date, null);
});

test('one of three application types may be misread by two letters, a nationality not at all', () => {
    assert.equal(readWithText(PAGE_1, 'Geçiş Başvurusu', 'GECIS BASVURUSU').application_type, 'transition');
    assert.equal(readWithText(PAGE_1, 'Geçiş Başvurusu', 'Gecis Basvurusu').application_type, 'transition');
    assert.equal(readWithText(PAGE_1, 'Geçiş Başvurusu', 'Geçş Başvurusu').application_type, 'transition');
    for (const text of ['lk Başvuru', 'llk Başvuru', 'Ik Başvuru']) assert.equal(readWithText(PAGE_1, 'Geçiş Başvurusu', text).application_type, 'initial');
    for (const text of ['Başvuru', 'Geçici Başvuru', 'Başvurusu']) assert.equal(readWithText(PAGE_1, 'Geçiş Başvurusu', text).application_type, null, text);
    assert.equal(readWithText(PAGE_1, 'Suriye Arap Cumhuriyeti', 'Suriye Arab Cumhuriyeti').nationality_code, null);
});

test('phone, e-mail and student number rules', () => {
    for (const text of ['500000000', '50000000Z3', '2000000003', '5O00000003']) assert.equal(readWithText(PAGE_2, '5000000003', text).student_phone, null, text);
    for (const text of ['fnumune@exampleorg', 'fnumune example.org', 'fnumune@example .org', 'Fnumune@example.org', 'fnumun1@example.org', 'fnum0ne@example.org', 'fnumune@gmai.com']) {
        assert.equal(readWithText(PAGE_2, 'fnumune@example.org', text).student_email, null, text);
    }
    for (const text of ['2602099I854', '-']) assert.equal(readWithText(PAGE_2, '26020991854', text).student_number, null, text);
    assert.equal(readWithText(PAGE_2, 'İSTANBUL TOPKAPI ÜNİVERSİTESİ', 'İSTANBUL ÖRNEK DE ÜNİVERSİTESİ').student_number, null);
});

test('the second phone counts only when the first box is empty', () => {
    const second = ([, left, top, right, bottom]) => {
        const [first, below] = ['Telefon 1', 'Telefon 2'].map((label) => FIXTURES[PAGE_2].filter(([text]) => text === label)[1]);
        const [dx, dy] = [below[1] - first[1], below[2] - first[2]];
        return ['5000000002', left + dx, top + dy, right + dx, bottom + dy];
    };
    assert.equal(readChanged(PAGE_2, '5000000003', (line) => [second(line)]).fields.student_phone, '+905000000002');
    assert.equal(readChanged(PAGE_2, '5000000003', (line) => [line, second(line)]).fields.student_phone, '+905000000003');
    assert.equal(readChanged(PAGE_2, '5000000003', (line) => [['50133b7429', ...line.slice(1)], second(line)]).fields.student_phone, null);
});

test('a handwritten code is found anywhere on page 1 and corrected by position', () => {
    const place = [600, 700, 900, 740];
    const withoutPrinted = FIXTURES['tilted-page-1'];
    const readCode = (...lines) => {
        const { fields, codeIsHandwritten } = read([...withoutPrinted, ...lines]);
        return [fields.fingerprint_code, codeIsHandwritten];
    };
    const variants = ['GI3401MA012345678', 'G13401MA012345678', 'Gl34O1MA0I2345678', 'GI 3401 MA 012345678', 'GI34o1MAO12345678', 'Lisans (4 yıl) GI3401MA012345678', 'GI3401MA01Z34S67B'];
    for (const text of variants) assert.deepEqual(readCode([text, ...place]), ['GI3401MA012345678', true], text);
    assert.deepEqual(readCode(['GI3401', 600, 700, 700, 740], ['MA', 715, 702, 745, 741], ['012345678', 760, 701, 900, 739]), ['GI3401MA012345678', true]);
    for (const text of ['GI3401MA01234567', 'GI3401MA0123456789', 'XGI3401MA012345678', 'GI34?1MA012345678', 'GCGM03-12345678901234', '99123456789']) {
        assert.deepEqual(readCode([text, ...place]), [null, false], text);
    }
});

test('a misread "GI" is restored only when the rest of a stand-alone code is exact', () => {
    const readCode = (...texts) => {
        const boxes = texts.map((text, index) => [text, 600 + index * 160, 700, 750 + index * 160, 740]);
        const { fields, codeIsHandwritten } = read([...FIXTURES['tilted-page-1'], ...boxes]);
        return [fields.fingerprint_code, codeIsHandwritten];
    };
    const restored = {
        $I3403ZT236042265: 'GI3403ZT236042265', '413401FD499210079': 'GI3401FD499210079', C13401XW319880330: 'GI3401XW319880330',
        '013401RM123160839': 'GI3401RM123160839', '6l 3401 RM 123160839': 'GI3401RM123160839', '&|3401RM123160839': 'GI3401RM123160839'
    };
    for (const [text, code] of Object.entries(restored)) assert.deepEqual(readCode(text), [code, true], text);
    assert.deepEqual(readCode('$I3403', 'ZT236042265'), ['GI3403ZT236042265', true]);
    assert.deepEqual(readCode('C1', '3403ZT', '236042265'), ['GI3403ZT236042265', true]);

    const rejected = [
        '1. Bu form, hamilinin01340ZN10891065', 'Lisans C13401XW319880330', 'C13401XW319880330 5', '1C13401XW319880330', // more than the code
        'GI340βLP953832589', 'GI340N635128470', 'C134O1XW319880330', 'C13401X8319880330', 'C13401XW31988O330', 'C13401xw319880330', // unsure rest
        'X13401XW319880330', 'C73401XW319880330', '3401XW319880330', '13401XW319880330', // not a misread GI
        'C04718256', 'NO14482913', 'GCGM03-12345678901234', '6CGM0312345678901', '202601012345678', '01202601012345678', '05000000001', '+90 500 000 00 01', '01.01.2026 10:30:00'
    ];
    for (const text of rejected) assert.deepEqual(readCode(text), [null, false], text);
    assert.equal(readCode('C13401XW319880330', '413401FD499210079')[0], null, 'two different codes');
    assert.equal(readWithText(PAGE_1, 'GI3402AB908172635', 'C13402AB908172635').fingerprint_code, null, 'the printed box keeps its own rule');
});

test('cells offers width-rejected names and emails, normalizes accented I misreads, and returns clockwise quads', () => {
    const scale = 2300 / 1754;
    const wider = (pixels) => ([text, left, top, right, bottom]) => [[text, left, top, right + pixels, bottom]];
    const wideName = readChanged(PAGE_1, 'DENEME', wider(Math.round(8 * scale)));
    assert.equal(wideName.fields.last_name, null);
    assert.deepEqual(wideName.cells.items.find(({ field }) => field === 'last_name')?.text, 'DENEME');

    const wideEmail = readChanged(PAGE_2, 'fnumune@example.org', wider(Math.round(8 * scale)));
    assert.equal(wideEmail.fields.student_email, null);
    assert.equal(wideEmail.cells.items.find(({ field }) => field === 'student_email')?.text, 'fnumune@example.org');

    // Accented I misreads (Í/Ì/Î) become İ candidates in cells, while strict fields stay uncertain (null for Í/Ì).
    for (const [misread, strictExpected] of [['MUHAMMED ALÍ', null], ['MUHAMMED ALÌ', null], ['MUHAMMED ALÎ', 'MUHAMMED ALÎ']]) {
        const res = readChanged(PAGE_1, 'MUHAMMED ALI', ([, ...box]) => [[misread, ...box]]);
        assert.equal(res.fields.first_name, strictExpected, misread);
        assert.equal(res.cells.items.find(({ field }) => field === 'first_name')?.text, 'MUHAMMED ALİ', misread);
    }

    // Invalid candidates (non-letter, invalid email domain/digits, wrong row) are excluded from cells.items.
    const badName = readChanged(PAGE_1, 'DENEME', ([, ...box]) => [['DENEM1', ...box]]);
    assert.equal(badName.cells.items.some(({ field }) => field === 'last_name'), false);
    const badEmail = readChanged(PAGE_2, 'fnumune@example.org', ([, ...box]) => [['fnumun1@example.org', ...box]]);
    assert.equal(badEmail.cells.items.length, 0);

    // Quad is clockwise from top-left and anchors contain only label boxes (no personal values).
    const { anchors, items } = read(FIXTURES[PAGE_1]).cells;
    assert.ok(anchors.length <= 24 && anchors.every((box) => box.length === 4 && box[2] > box[0] && box[3] > box[1]));
    const [tl, tr, br, bl] = items[0].quad;
    assert.ok(tr[0] > tl[0] && br[0] > bl[0] && bl[1] > tl[1] && br[1] > tr[1]);
    assert.ok(Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) > 380);
});

test('two different codes give none; the same code twice is one', () => {
    const place = [600, 700, 900, 740];
    assert.equal(read([...FIXTURES[PAGE_1], ['GI3401MA012345678', ...place]]).fields.fingerprint_code, null);
    assert.deepEqual([read([...FIXTURES[PAGE_1], ['GI3402AB908172635', ...place]])].map((page) => [page.fields.fingerprint_code, page.codeIsHandwritten]), [['GI3402AB908172635', false]]);
    assert.equal(read([...FIXTURES[PAGE_2], ['GI3401MA012345678', ...place]]).fields.fingerprint_code, null, 'only page 1');
});

test('works at any size and position, and with boxes in any order', () => {
    const moved = FIXTURES[PAGE_1].map(([text, ...box]) => [text, ...box.map((value, index) => value * 0.6 + (index % 2 ? 90 : 40))]).reverse();
    assert.deepEqual(read(moved).fields, PAGE_1_FIELDS);
});

test('losing any single box never gives a wrong value', () => {
    for (const [name, expected] of [[PAGE_1, PAGE_1_FIELDS], [PAGE_2, PAGE_2_FIELDS]]) {
        for (const missing of FIXTURES[name]) {
            const { fields } = read(FIXTURES[name].filter((line) => line !== missing));
            for (const [field, value] of Object.entries(fields)) assert.ok(value === null || value === expected[field], `${field} without ${missing[0]}`);
        }
    }
});

test('3000 boxes take under 100 ms of processor time', () => {
    const noise = Array.from({ length: 3000 }, (_, index) => {
        const [text] = FIXTURES[PAGE_1][index % FIXTURES[PAGE_1].length];
        const left = (index * 37) % 1500;
        const top = (index * 91) % 2200;
        return [index % 3 ? `${text} ${index}` : text, left, top, left + 120, top + 24];
    });
    // Best of several runs in processor time: other test processes on the same machine must not decide the result.
    const runs = Array.from({ length: 6 }, () => {
        const started = process.cpuUsage();
        read(noise);
        const { user, system } = process.cpuUsage(started);
        return (user + system) / 1000;
    });
    assert.ok(Math.min(...runs) < 100, `${Math.min(...runs).toFixed(0)} ms`);
});

test('a number is not taken when the labels around it were misread', () => {
    const near = new Set(['Student Number', 'Department', 'Name of School', 'Postal Code', 'Ülke']);
    const lines = FIXTURES[PAGE_2].map(([text, ...box]) => [near.has(text) ? `${text.slice(0, -1)}x` : text, ...box]);
    const { fields } = read(lines);
    assert.equal(read(FIXTURES[PAGE_2]).fields.student_number, '26020991854');
    assert.equal(fields.student_number, null);
    assert.equal(fields.student_phone, '+905000000003', 'the labels around the phone are fine');
});

test('moderately degraded scans keep legible fields while still rejecting illegible pages and regions', () => {
    // 1. Page legibility between 0.55 and 0.65 (36/59 = 0.61) still reads unaffected rows; below 0.55 (31/59 = 0.53) drops all values.
    const corruptibleLabels = [
        'Kayıt Tarihi', 'Kayıt Numarası (Registration', 'Randevu Yeri (Place of', 'Başvuru Türü (Type of Application)',
        'Başvurulan İkamet İzni Türü', 'Randevu Tarihi (Date of', 'Kalış Nedeni (Purpose of Stay)',
        'Talep Edilen İzin Başlangıç Tarihi', 'Talep Edilen Bitiş Tarihi', 'Uyruk Kimlik No', 'Uyruğu',
        'Diğer Uyruğu', 'Doğumdaki Uyruğu', 'Önceki Soyadı', 'Doğum Yeri', 'Baba Adı', 'Doğum Yeri Ülkesi',
        '(Date of Registration)', 'Cinsiyeti', 'Yabancı Kimlik No', 'Biyometrik Fotoğraf Özelliklerini Sağlayamıyorum',
        'Belge Türü', 'Belge No', 'Düzenleme Tarihi / Geçerlilik Tarihi', 'Veren Ülke / Makam',
        'Tahakkuk No (Accrue No)', 'Adres (Address)', 'E-Posta (E-Mail)'
    ];
    const corruptLabels = (count) => {
        const targets = new Set(corruptibleLabels.slice(0, count));
        let changed = 0;
        const lines = FIXTURES[PAGE_1].map(([text, ...box]) => {
            if (!targets.has(text)) return [text, ...box];
            changed += 1;
            return [`${text.slice(0, -1)}x`, ...box];
        });
        assert.equal(changed, count);
        return lines;
    };
    const pageAt61 = read(corruptLabels(23));
    assert.equal(pageAt61.fields.last_name, 'DENEME');
    assert.equal(pageAt61.fields.date_of_birth, '2003-08-21');
    const pageAt53 = read(corruptLabels(28));
    assert.deepEqual(pageAt53, { isForm: true, fields: EMPTY, codeIsHandwritten: false, cells: null });

    // 2. Opposite-column label misreads do not block right-column passport_number or date_of_birth,
    //    and 2 minor same-column misreads near passport_number (4/6 = 0.67) still pass while 3/6 (0.50) fails.
    const leftNearPassport = new Set([
        'Yabancı Kimlik No', 'Foreigner ID Number', 'Biyometrik Fotoğraf Özelliklerini Sağlayamıyorum',
        '(I Do Not Meet Biometric Photo Specifications)', 'Belge Türü', 'Type of Document',
        'Düzenleme Tarihi / Geçerlilik Tarihi', 'Date of Issue / Date of Validity'
    ]);
    const oppositeDamaged = FIXTURES[PAGE_1].map(([text, ...box]) => [leftNearPassport.has(text) ? `${text.slice(0, -1)}x` : text, ...box]);
    assert.equal(read(oppositeDamaged).fields.passport_number, 'N014482913');
    assert.equal(read(oppositeDamaged).fields.date_of_birth, '2003-08-21');

    const twoSameCol = new Set(['UETS Address', 'Granting Country / Authority']);
    const passportTwoMisread = FIXTURES[PAGE_1].map(([text, ...box]) => [twoSameCol.has(text) ? `${text.slice(0, -1)}x` : text, ...box]);
    assert.equal(read(passportTwoMisread).fields.passport_number, 'N014482913');

    const threeSameCol = new Set(['UETS Address', 'Granting Country / Authority', 'Number of Document']);
    const passportThreeMisread = FIXTURES[PAGE_1].map(([text, ...box]) => [threeSameCol.has(text) ? `${text.slice(0, -1)}x` : text, ...box]);
    assert.equal(read(passportThreeMisread).fields.passport_number, null);

    // 3. A box where removeLabel matched the exact row label counts as row-legible even when the other label is missing.
    const label = FIXTURES[PAGE_1].find(([text]) => text === 'Surname');
    const otherLabel = FIXTURES[PAGE_1].find(([text]) => text === 'Soyadı');
    const value = FIXTURES[PAGE_1].find(([text]) => text === 'DENEME');
    const joined = ['Surname DENEME', label[1], value[2], value[3], value[4]];
    const withoutBothLabels = FIXTURES[PAGE_1].filter((line) => line !== label && line !== otherLabel && line !== value);
    const mergedOnly = read([...withoutBothLabels, joined]);
    assert.equal(mergedOnly.fields.last_name, 'DENEME');
    assert.equal(mergedOnly.cells.items.find(({ field }) => field === 'last_name')?.text, 'DENEME');
    assert.equal(read([...withoutBothLabels, ['Sumame DENEME', ...joined.slice(1)]]).fields.last_name, null);

    // 4. Gently widened width tolerances accept mild phone-photo stretch while still rejecting dropped/doubled chars.
    const scale = 2300 / 1754;
    const wider = (units) => ([text, left, top, right, bottom]) => [[text, left, top, right + Math.round(units * scale), bottom]];
    assert.equal(readChanged(PAGE_1, 'N014482913', wider(4.5)).fields.passport_number, 'N014482913');
    assert.equal(readChanged(PAGE_1, 'DENEME', wider(3.2)).fields.last_name, 'DENEME');
});
