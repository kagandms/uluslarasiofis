import test from 'node:test';
import assert from 'node:assert/strict';

import { extractFields, extractFromCoordinates, extractApplicationNumberCandidates } from '../src/utils/parser.js';
import { formatApplicationNumberInput } from '../src/ui/formManager.js';

test('should extract a registration number from its label line', () => {
    // Arrange
    const text = 'Kayıt Numarası (Registration Number) 2026-35-0645889';

    // Act
    const result = extractFields(text);

    // Assert
    assert.equal(result.basvuruNo, '2026-35-0645889');
});

test('should extract a registration number when its label and value are on separate lines', () => {
    // Arrange
    const text = 'Kayıt Numarası\n(Registration Number)\n2026-88-0638278';

    // Act
    const result = extractFields(text);

    // Assert
    assert.equal(result.basvuruNo, '2026-88-0638278');
});

test('should not append barcode digits to a label-linked registration number', () => {
    // Arrange
    const text = 'GCGM03-92026040644400\nKayıt Numarası\n2026-04-0644400';

    // Act
    const result = extractFields(text);

    // Assert
    assert.equal(result.basvuruNo, '2026-04-0644400');
});

test('should normalize OCR confusion in numeric registration number segments', () => {
    // Arrange
    const text = 'Registration Number\n2O26-8B-O638278';

    // Act
    const result = extractFields(text);

    // Assert
    assert.equal(result.basvuruNo, '2026-88-0638278');
});

test('should leave the registration number empty when no registration label exists', () => {
    // Arrange
    const text = 'Kayıt Tarihi 03.08.2026\nTahakkuk No 202608032829186\nGİB Ödeme Tutarı 964.00 TL';

    // Act
    const result = extractFields(text);

    // Assert
    assert.equal(result.basvuruNo, '');
});

test('returns distinct labeled registration number candidates without confusing barcode numbers', () => {
    const text = 'GCGM03-92026040644400\nKayıt Numarası\n2026-04-0644400\nRegistration Number\n2026-04-0644401';
    assert.deepEqual(extractApplicationNumberCandidates(text), ['2026-04-0644400', '2026-04-0644401']);
});

test('uses the sole document-wide registration-shaped value when OCR separates it from its label', () => {
    const text = 'Kayıt Numarası\n(Date of Registration)\nGCGM03-92026331015530\nİkamet İzni Öğrenci Kayıt Formu\nCEVİZLİBAĞ GRUP BAŞKANLIĞI\n2026-33-1015530';
    assert.deepEqual(extractApplicationNumberCandidates(text), ['2026-33-1015530']);
});

test('keeps document-wide registration candidates ambiguous when OCR finds more than one', () => {
    const text = 'Kayıt Numarası\nİkamet İzni Öğrenci Kayıt Formu\n2026-33-1015530\n2026-33-1015531';
    assert.deepEqual(extractApplicationNumberCandidates(text), ['2026-33-1015530', '2026-33-1015531']);
});

test('should prefer the value located right of the registration label over barcode text', () => {
    // Arrange
    const words = [
        createWord('GCGM03-92026040644400', 520, 20, 760, 45),
        createWord('Kayıt', 430, 120, 500, 145),
        createWord('Numarası', 430, 150, 540, 175),
        createWord('Registration', 430, 180, 560, 205),
        createWord('Number', 430, 210, 510, 235),
        createWord('2026-04-0644400', 590, 120, 760, 145)
    ];
    const extracted = {};

    // Act
    extractFromCoordinates(words, extracted);

    // Assert
    assert.equal(extracted.basvuruNo, '2026-04-0644400');
});

test('should preserve the OCR year while formatting a registration number input', () => {
    // Arrange
    const value = '2027-04-0644400';

    // Act
    const formatted = formatApplicationNumberInput(value, '2026');

    // Assert
    assert.equal(formatted, '2027-04-0644400');
});

function createWord(text, x0, y0, x1, y1) {
    return { text, bbox: { x0, y0, x1, y1 }, confidence: 1 };
}

/** Lays out the synthetic form table the way the office OCR returns it: [text, x, y]. */
function buildFormWords(cells) {
    return cells.map(([text, x, y]) => ({ text, bbox: { x0: x, y0: y, x1: x + text.length * 14, y1: y + 28 } }));
}

const FORM_TABLE = [
    ['Uyruk', 110, 674], ['Kimlik', 190, 674], ['No', 280, 674], ['99123456789', 450, 686], ['Uyruğu', 880, 684], ['ÖRNEKİSTAN', 1130, 698],
    ['Soyadı', 110, 724], ['ÖRNEK', 450, 742], ['Surname', 110, 750], ['Diğer', 880, 738], ['Uyruğu', 960, 738],
    ['Adı', 110, 779], ['DENEME', 450, 793], ['KİŞİ', 560, 793], ['Name', 110, 804], ['Doğumdaki', 880, 791], ['Uyruğu', 1020, 791], ['ÖRNEKİSTAN', 1130, 803],
    ['Önceki', 110, 831], ['Soyadı', 200, 831], ['Previous', 110, 857], ['Surname', 230, 857],
    ['Baba', 110, 885], ['Adı', 180, 885], ['SENTETİK', 450, 899], ["Father's", 110, 910], ['Name', 230, 910]
];

function readNames(cells) {
    const extracted = {};
    extractFromCoordinates(buildFormWords(cells), extracted);
    return [extracted.soyadi, extracted.adi];
}

const garble = (from, to) => FORM_TABLE.map(([text, x, y]) => [from.includes(`${text}@${y}`) ? to : text, x, y]);

test('reads surname and first name from their table rows', () => {
    assert.deepEqual(readNames(FORM_TABLE), ['ÖRNEK', 'DENEME KİŞİ']);
});

test('still reads the first name when OCR misread the "Adı / Name" label', () => {
    assert.deepEqual(readNames(garble(['Adı@779', 'Name@804'], 'Jlarne')), ['ÖRNEK', 'DENEME KİŞİ']);
});

test('uses the remaining surname label when the Turkish label or "Önceki" was misread', () => {
    assert.deepEqual(readNames(garble(['Soyadı@724', 'Adı@779'], 'Sqyxdl')), ['ÖRNEK', 'DENEME KİŞİ']);
    assert.deepEqual(readNames(garble(['Önceki@831', 'Adı@779'], 'Qncekl')), ['ÖRNEK', 'DENEME KİŞİ']);
});

test('does not take another row as the first name when the name cell is empty', () => {
    const withoutName = FORM_TABLE.filter(([text]) => !['DENEME', 'KİŞİ'].includes(text));
    assert.notEqual(readNames(withoutName)[1], 'ÖRNEK');
});

test('accepts a registration number with a misread label only when the barcode confirms it', () => {
    const read = (barcode) => extractApplicationNumberCandidates(`GCGM03-9${barcode}\nKavrt Numarasi\n2026-04-0644400\nTarih 01.02.2026`);
    assert.deepEqual(read('2026040644400'), ['2026-04-0644400']);
    assert.deepEqual(read('2026040644401'), []);
});
