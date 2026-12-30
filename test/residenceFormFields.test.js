import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCountryCodeByName } from '../src/public/countryData.js';
import { readResidenceFormFields } from '../src/shared/residenceFormFields.js';
import { createSyntheticResidenceFormPages, SYNTHETIC_APPLICATION_TYPES, SYNTHETIC_FINGERPRINT_CODE, SYNTHETIC_FORM_VALUES } from './helpers/syntheticResidenceForm.js';

const TODAY = '2026-12-27';
const EXPECTED = Object.freeze({
    student_number: '27012345678',
    first_name: 'AYLİN',
    last_name: 'ÖRNEK',
    passport_number: 'N12345678',
    nationality_code: 'KZ',
    date_of_birth: '2004-03-15',
    student_email: 'ornek.ogrenci@example.com',
    student_phone: '+905000000001',
    application_type: 'initial',
    residence_application_date: '2026-12-20',
    fingerprint_code: SYNTHETIC_FINGERPRINT_CODE
});
const EMPTY = Object.freeze(Object.fromEntries(Object.keys(EXPECTED).map((name) => [name, null])));

function readPages(pages) {
    return readResidenceFormFields(pages, { findCountryCode: findCountryCodeByName, today: TODAY }).fields;
}

function readValues(values, options = {}) {
    return readPages(createSyntheticResidenceFormPages({ values, ...options }));
}

function mapItems(pages, change) {
    return pages.map((page) => ({ ...page, items: page.items.flatMap(change) }));
}

/** Adds one word to page 1 or 2 without touching the form. */
function addWord(pages, pageIndex, word) {
    return pages.map((page, index) => (index === pageIndex
        ? { ...page, items: [...page.items, { width: 40, height: 7, ...word }] }
        : page));
}

function findWord(page, str) {
    return page.items.find((item) => item.str === str);
}

test('reads every field of a complete form', () => {
    assert.deepEqual(readValues({}), EXPECTED);
});

test('returns every field as null when there is nothing to read', () => {
    for (const pages of [[], null, [{ text: '', items: [] }], createSyntheticResidenceFormPages({ pages: [3, 4] })]) {
        assert.deepEqual(readPages(pages), EMPTY);
    }
});

test('an empty box stays empty while its neighbours are full', () => {
    const boxes = {
        firstName: 'first_name', surname: 'last_name', passportNumber: 'passport_number', nationality: 'nationality_code',
        birthDate: 'date_of_birth', turkeyEmail: 'student_email', turkeyPhone1: 'student_phone', applicationType: 'application_type',
        registrationDate: 'residence_application_date', studentNumber: 'student_number', fingerprintCode: 'fingerprint_code'
    };
    // Every other box of the form is filled, so a value can only come from a wrong box.
    const full = Object.fromEntries(Object.entries(SYNTHETIC_FORM_VALUES).filter(([, value]) => !value).map(([key]) => [key, 'DOLU']));
    assert.equal(Object.keys(boxes).length, Object.keys(EXPECTED).length);
    for (const [key, field] of Object.entries(boxes)) {
        assert.deepEqual(readValues({ [key]: '' }), { ...EXPECTED, [field]: null }, key);
        assert.equal(readValues({ ...full, [key]: '' })[field], null, `${key} with full neighbours`);
    }
});

test('similar labels never lend their value', () => {
    const others = {
        previousSurname: 'ESKİSOYAD', fatherName: 'BABA', motherName: 'ANNE', otherNationality: 'Özbekistan', birthNationality: 'Türkmenistan',
        birthPlace: 'Rusya', birthCountry: 'Azerbaycan', foreignNationalId: 'K7654321', foreignerId: '99123456789', documentType: 'Z7654321',
        issuingAuthority: 'Q7654321', permitType: 'İlk Başvuru', purposeOfStay: 'İlk Başvuru', requestedStart: '01 / 01 / 2020',
        registrationNumber: '01.01.2020', officePhone: '+90 212 555 00 00', officeEmail: 'ofis@example.com', uetsAddress: 'uets@example.com',
        abroadPhone1: '+77012345678', abroadPhone2: '5000000006', abroadEmail: 'yurtdisi@example.com', abroadCountry: 'Rusya',
        turkeyPhone2: '5000000007', movingDate: '01.01.2021', schoolPhone1: '5000000008', schoolPhone2: '5000000009',
        department: 'BAŞKA', schoolCity: '11111111', schoolAddress: 'TOPKAPI MAH. 22222222'
    };
    assert.deepEqual(readValues(others), EXPECTED);
    const cleared = {
        surname: '', firstName: '', nationality: '', passportNumber: '', applicationType: '', registrationDate: '', birthDate: '',
        turkeyPhone1: '', turkeyEmail: '', studentNumber: '', fingerprintCode: ''
    };
    assert.deepEqual(readValues({ ...others, ...cleared, turkeyPhone2: '' }), EMPTY);
});

test('names keep Turkish letters, double names and a second line exactly as printed', () => {
    const read = (surname) => readValues({ surname }).last_name;
    assert.equal(read('ÇAĞLAYAN IŞIKÖĞRETMEN'), 'ÇAĞLAYAN IŞIKÖĞRETMEN');
    assert.equal(read("O'NEIL-ŞÜKÜR"), "O'NEIL-ŞÜKÜR");
    assert.equal(read('Adı'), 'Adı');
    assert.equal(read('ÇOK UZUN BİRİNCİ SOYADI\nİKİNCİ SOYADI'), 'ÇOK UZUN BİRİNCİ SOYADI İKİNCİ SOYADI');
    assert.equal(readValues({ firstName: 'AYŞE GÜLİZAR' }).first_name, 'AYŞE GÜLİZAR');
    for (const value of ['-', 'BİR\nİKİ\nÜÇ', 'AD123', 'BİR\nİKİ\nÜÇ\nDÖRT']) assert.equal(read(value), null, value);
});

test('text that runs over from a neighbouring row is not taken as the value of an empty box', () => {
    const fields = readValues({ surname: '', firstName: 'BİR\nİKİ\nÜÇ\nDÖRT', previousSurname: '' });
    assert.equal(fields.last_name, null);
    assert.equal(fields.first_name, null);
});

test('text that crosses into the next label cell or starts inside its own label cell is rejected', () => {
    const pages = createSyntheticResidenceFormPages();
    const box = pages[0].items.find((item) => item.str === 'ÖRNEK' && item.x > 100 && item.y < 700);
    assert.ok(box);
    const changeBox = (change) => mapItems(pages, (item) => (item === box ? [{ ...item, ...change }] : [item]));
    assert.equal(readPages(changeBox({ width: 400 })).last_name, null);
    assert.equal(readPages(changeBox({ x: 45 })).last_name, null);
});

const APPLICATION_TYPE_VARIANTS = {
    initial: ['İlk Başvuru', 'İLK BAŞVURU', 'ILK BASVURU', 'ilk başvuru', 'İlk   Başvuru', 'İlk\nBaşvuru', 'İlk', 'İLK'],
    renewal: ['Uzatma Başvurusu', 'UZATMA BAŞVURUSU', 'uzatma basvurusu', 'Uzatma\nBaşvurusu', 'UZATMA\nBAŞVURUSU', 'Uzatma', 'UZATMA'],
    transition: ['Geçiş Başvurusu', 'GEÇİŞ BAŞVURUSU', 'GECIS BASVURUSU', 'geçış başvurusu', 'Geçiş  Başvurusu', 'Geçiş\nBaşvurusu', 'Geçiş', 'GEÇİŞ']
};

test('application type is read in every spelling of the three known wordings', () => {
    for (const [type, variants] of Object.entries(APPLICATION_TYPE_VARIANTS)) {
        for (const applicationType of variants) {
            assert.deepEqual(readValues({ applicationType }), { ...EXPECTED, application_type: type }, applicationType);
        }
    }
});

test('application type survives decomposed letters and runs split at any letter', () => {
    const splitAtEveryLetter = (item) => [...item.str].map((str, index) => ({
        ...item, str, x: item.x + index * (item.width / item.str.length), width: item.width / item.str.length
    }));
    for (const [type, variants] of Object.entries(APPLICATION_TYPE_VARIANTS)) {
        for (const applicationType of variants) {
            const pages = createSyntheticResidenceFormPages({ values: { applicationType } });
            const decomposed = mapItems(pages, (item) => [{ ...item, str: item.str.normalize('NFD') }]);
            assert.equal(readPages(decomposed).application_type, type, `NFD ${applicationType}`);
            assert.equal(readPages(mapItems(pages, splitAtEveryLetter)).application_type, type, `split ${applicationType}`);
        }
    }
});

test('application type stays null for unknown, mixed or additional text', () => {
    const values = [
        '', '-', 'Yeni Başvuru', 'Uzatma / Geçiş', 'Uzatma Geçiş', 'İlk Başvuru (Uzatma)', 'İlk Başvuru\nUzatma Başvurusu', 'Başvuru İlk', 'Başvuru',
        'Başvurusu', 'Uzatma Başvuru', 'Geçiş Başvurusu 2', 'Uzatmalı', 'ÖĞRENCİ', 'Başvuru Türü', '(Type of Application)', 'İlk\nBaşvuru\nUzatma', 'constructor'
    ];
    for (const applicationType of values) {
        assert.deepEqual(readValues({ applicationType }), { ...EXPECTED, application_type: null }, applicationType);
    }
});

test('application type never comes from the neighbouring boxes or the labels', () => {
    for (const wording of Object.values(SYNTHETIC_APPLICATION_TYPES)) {
        const neighbours = { permitType: wording, purposeOfStay: wording, appointmentPlace: wording, registrationNumber: wording, registrationDate: wording };
        assert.equal(readValues({ ...neighbours, applicationType: '' }).application_type, null, wording);
        assert.equal(readValues({ ...neighbours, permitType: `${wording}\n${wording}`, applicationType: '' }).application_type, null, wording);
    }
});

test('dates are normalised; impossible, future and incomplete dates are dropped', () => {
    const cases = {
        '15 / 3 / 2004': '2004-03-15', '15/3/2004': '2004-03-15', '05.03.2004': '2004-03-05', '29.02.2004': '2004-02-29',
        '29.02.2005': null, '31 / 4 / 2004': null, '15 / 13 / 2004': null, '28.12.2026': null, '15.3.04': null, '15 / 3': null,
        '15.3/2004': null, '01.01.1900': null, '15\n/ 3 / 2004': null, '15.03.2004 16.03.2004': null
    };
    for (const [value, expected] of Object.entries(cases)) assert.equal(readValues({ birthDate: value }).date_of_birth, expected, value);
    assert.equal(readValues({ registrationDate: '27.12.2026' }).residence_application_date, TODAY);
    assert.equal(readValues({ registrationDate: '28.12.2026' }).residence_application_date, null);
});

test('phone numbers need a Turkish mobile form or an explicit country code', () => {
    const cases = {
        '5000000001': '+905000000001', '500 000 00 01': '+905000000001', '05000000001': '+905000000001', '90 500 000 00 01': '+905000000001',
        '+90 (500) 000 00 01': '+905000000001', '00905000000001': '+905000000001', '+77012345678': '+77012345678',
        '5200000000': null, '2125550000': null, '77012345678': null, '532123456': null, '+90532': null, '-': null, '5000000001 / 5000000005': null
    };
    for (const [value, expected] of Object.entries(cases)) assert.equal(readValues({ turkeyPhone1: value }).student_phone, expected, value);
});

test('the second phone is used only when the first is empty or invalid', () => {
    const second = { turkeyPhone2: '5000000002' };
    assert.equal(readValues(second).student_phone, '+905000000001');
    assert.equal(readValues({ ...second, turkeyPhone1: '' }).student_phone, '+905000000002');
    assert.equal(readValues({ ...second, turkeyPhone1: '123' }).student_phone, '+905000000002');
});

test('invalid e-mail, passport and nationality values are dropped', () => {
    for (const value of ['ornek', 'ornek@example', 'a@example.com b@example.com', 'a@b@example.com', 'uzun.adres@\nexample.com']) {
        assert.equal(readValues({ turkeyEmail: value }).student_email, null, value);
    }
    assert.equal(readValues({ passportNumber: 'N 1234 5678' }).passport_number, 'N12345678');
    assert.equal(readValues({ passportNumber: 'NO123456I' }).passport_number, 'NO123456I');
    for (const value of ['-', 'PASAPORT', 'N12/345', 'N1234\n5678']) assert.equal(readValues({ passportNumber: value }).passport_number, null, value);
    for (const value of ['Kazak', 'Atlantis', 'Congo', '-']) assert.equal(readValues({ nationality: value }).nationality_code, null, value);
    assert.equal(readValues({ nationality: 'Bosna\nHersek' }).nationality_code, 'BA');
    assert.equal(readResidenceFormFields(createSyntheticResidenceFormPages(), { today: TODAY }).fields.nationality_code, null);
});

test('student number is taken only for Topkapı, judged by the school name box alone', () => {
    const read = (values) => readValues(values).student_number;
    assert.equal(read({ schoolName: 'İstanbul Topkapı Üniversitesi' }), '27012345678');
    assert.equal(read({ schoolName: 'İSTANBUL TOPKAPI\nÜNİVERSİTESİ' }), '27012345678');
    assert.equal(read({ schoolName: 'ÖRNEK ÜNİVERSİTESİ', department: 'TOPKAPI', schoolAddress: 'TOPKAPI' }), null);
    assert.equal(read({ schoolName: '' }), null);
    assert.equal(read({ studentNumber: '-' }), null);
});

test('only a printed code in the unnamed box counts', () => {
    const read = (values) => readValues(values).fingerprint_code;
    for (const key of ['foreignerId', 'motherName', 'purposeOfStay', 'biometricPhoto', 'foreignNationalId']) {
        assert.equal(read({ fingerprintCode: '', [key]: SYNTHETIC_FINGERPRINT_CODE }), null, key);
    }
    for (const value of ['99123456789', 'GI3401PC01234567', 'GI3401PC0123456789', 'GI34O1PC012345678', 'gi3401pc012345678', `${SYNTHETIC_FINGERPRINT_CODE} X`]) {
        assert.equal(read({ fingerprintCode: value }), null, value);
    }
    assert.equal(readValues({}, { printedCode: false }).fingerprint_code, null);
    const pages = createSyntheticResidenceFormPages();
    const { y } = findWord(pages[0], SYNTHETIC_FINGERPRINT_CODE);
    assert.equal(readPages(addWord(pages, 0, { str: 'Etiket', x: 32, y: y + 5 })).fingerprint_code, null, 'label cell is not empty');
});

test('item order does not matter', () => {
    const pages = createSyntheticResidenceFormPages();
    assert.deepEqual(readPages(pages.map((page) => ({ ...page, items: [...page.items].reverse() }))), EXPECTED);
    const byText = pages.map((page) => ({ ...page, items: [...page.items].sort((a, b) => a.str.localeCompare(b.str)) }));
    assert.deepEqual(readPages(byText), EXPECTED);
});

test('words split at Turkish letters, words printed twice and space items are read as one text', () => {
    const splitItem = (item) => {
        const step = item.width / item.str.length;
        return (item.str.match(/[ğĞıİşŞ]|[^ğĞıİşŞ]+/g) || []).reduce((parts, str) => {
            const x = parts.length ? parts.at(-1).x + parts.at(-1).width : item.x;
            return [...parts, { ...item, str, x, width: step * str.length }];
        }, []);
    };
    const values = { surname: 'ÇAĞLAYAN IŞIKÖĞRETMEN' };
    const pages = createSyntheticResidenceFormPages({ values });
    const expected = { ...EXPECTED, last_name: values.surname };
    assert.deepEqual(readPages(mapItems(pages, splitItem)), expected);
    assert.deepEqual(readPages(mapItems(pages, (item) => [item, { ...item, x: item.x + 0.2 }])), expected);
    assert.deepEqual(readPages(mapItems(pages, (item) => [item, { ...item, str: ' ', x: item.x + item.width, width: 2 }])), expected);
});

test('the typographic apostrophe in the address heading is accepted', () => {
    const pages = mapItems(createSyntheticResidenceFormPages(), (item) => [{ ...item, str: item.str.replace("'", '’') }]);
    assert.deepEqual(readPages(pages), EXPECTED);
});

test('works at another scale and position, so no coordinate is fixed', () => {
    const pages = mapItems(createSyntheticResidenceFormPages(), (item) => [{ ...item, x: item.x + 25, y: item.y - 30 }]);
    assert.deepEqual(readPages(pages), EXPECTED);
});

test('page order, repeated pages and missing pages', () => {
    assert.deepEqual(readValues({}, { pages: [3, 2, 4, 1, 1, 4] }), EXPECTED);
    const firstPageOnly = { ...EXPECTED, student_number: null, student_email: null, student_phone: null };
    assert.deepEqual(readValues({}, { pages: [1, 3, 4] }), firstPageOnly);
    const { student_number, student_email, student_phone } = EXPECTED;
    assert.deepEqual(readValues({}, { pages: [2] }), { ...EMPTY, student_number, student_email, student_phone });
});

test('two different form copies: only fields that agree are filled', () => {
    const pages = [
        ...createSyntheticResidenceFormPages(),
        ...createSyntheticResidenceFormPages({ values: { firstName: 'BAŞKA', turkeyPhone1: '' }, printedCode: false })
    ];
    assert.deepEqual(readPages(pages), { ...EXPECTED, first_name: null, student_phone: null, fingerprint_code: null });
});

test('a page with the same tables but without the form title is ignored', () => {
    const [page] = createSyntheticResidenceFormPages({ pages: [1] });
    const items = page.items.filter(({ str }) => str !== 'FORMU');
    assert.deepEqual(readPages([{ ...page, items, text: items.map(({ str }) => str).join(' ') }]), EMPTY);
});

test('a label that is missing or appears twice in its table gives null', () => {
    const pages = createSyntheticResidenceFormPages();
    const label = findWord(pages[0], 'Adı');
    assert.equal(readPages(mapItems(pages, (item) => (item === label ? [] : [item]))).first_name, null);
    const duplicated = mapItems(pages, (item) => (item === label ? [item, { ...item, y: item.y - 60 }] : [item]));
    assert.equal(readPages(duplicated).first_name, null);
});

test('country names match completely, in Turkish or English, without case and diacritics', () => {
    const cases = { Kazakistan: 'KZ', KAZAKİSTAN: 'KZ', kirgizistan: 'KG', ' Türkmenistan ': 'TM', Kazakhstan: 'KZ', 'Rusya': 'RU', Kazak: null, stan: null, Congo: null, '': null };
    for (const [name, expected] of Object.entries(cases)) assert.equal(findCountryCodeByName(name), expected, name);
    assert.equal(findCountryCodeByName(null), null);
});
