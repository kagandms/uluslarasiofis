import assert from 'node:assert/strict';
import test from 'node:test';
import { extractInquiryIdentifiers } from '../src/shared/inquiryIdentifiers.js';

test('extractInquiryIdentifiers normalizes reference numbers with dashes, spaces, and lowercase', () => {
    assert.deepEqual(extractInquiryIdentifiers('Ref: ITU-23AB-45CD'), {
        referenceNumbers: ['ITU-23AB-45CD'],
        studentNumbers: [],
        passportNumbers: []
    });
    assert.deepEqual(extractInquiryIdentifiers('itu-23ab-45cd'), {
        referenceNumbers: ['ITU-23AB-45CD'],
        studentNumbers: [],
        passportNumbers: []
    });
    assert.deepEqual(extractInquiryIdentifiers('itu 7hjk 8mnp'), {
        referenceNumbers: ['ITU-7HJK-8MNP'],
        studentNumbers: [],
        passportNumbers: []
    });
    assert.deepEqual(extractInquiryIdentifiers('itu23456789'), {
        referenceNumbers: ['ITU-2345-6789'],
        studentNumbers: [],
        passportNumbers: []
    });
    // Reference digits should not leak into studentNumbers or passportNumbers.
    assert.deepEqual(extractInquiryIdentifiers('Code: ITU-2345-6789'), {
        referenceNumbers: ['ITU-2345-6789'],
        studentNumbers: [],
        passportNumbers: []
    });
    // Excluded alphabet/digit characters (0, 1, I, L, O) do not match reference pattern.
    assert.deepEqual(extractInquiryIdentifiers('ITU-01IL-O234'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    });
});

test('extractInquiryIdentifiers extracts student numbers alone (6-12 digits)', () => {
    assert.deepEqual(extractInquiryIdentifiers('Student ID 123456'), {
        referenceNumbers: [],
        studentNumbers: ['123456'],
        passportNumbers: []
    });
    assert.deepEqual(extractInquiryIdentifiers('ID: 202400123456.'), {
        referenceNumbers: [],
        studentNumbers: ['202400123456'],
        passportNumbers: []
    });
    // 5-digit run is too short to be a student number.
    assert.deepEqual(extractInquiryIdentifiers('Short code 12345'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    });
});

test('extractInquiryIdentifiers extracts passport numbers alone and uppercases them', () => {
    assert.deepEqual(extractInquiryIdentifiers('Passport U12345678'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: ['U12345678']
    });
    assert.deepEqual(extractInquiryIdentifiers('passport: p123456 and ab987654321'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: ['P123456', 'AB987654321']
    });
});

test('extractInquiryIdentifiers extracts reference, student, and passport numbers together', () => {
    const message = 'Application itu 23ab 45cd, student 2024001234, passport u12345678.';
    assert.deepEqual(extractInquiryIdentifiers(message), {
        referenceNumbers: ['ITU-23AB-45CD'],
        studentNumbers: ['2024001234'],
        passportNumbers: ['U12345678']
    });
});

test('extractInquiryIdentifiers returns empty lists for messages without identifiers or non-string inputs', () => {
    const empty = {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    };

    assert.deepEqual(extractInquiryIdentifiers(''), empty);
    assert.deepEqual(extractInquiryIdentifiers('   \n\t  '), empty);
    assert.deepEqual(extractInquiryIdentifiers('Hello, when do classes start?'), empty);
    assert.deepEqual(extractInquiryIdentifiers(null), empty);
    assert.deepEqual(extractInquiryIdentifiers(undefined), empty);
    assert.deepEqual(extractInquiryIdentifiers(12345678), empty);
    assert.deepEqual(extractInquiryIdentifiers({ message: '2024001234' }), empty);
    assert.deepEqual(extractInquiryIdentifiers(['ITU-23AB-45CD']), empty);
    assert.deepEqual(extractInquiryIdentifiers(true), empty);
});

test('extractInquiryIdentifiers collapses duplicate candidates across case and separator variations', () => {
    const message = [
        'ITU-23AB-45CD and itu 23ab 45cd and itu-23ab-45cd',
        'student 2024001234 and 2024001234',
        'passport u12345678 and U12345678'
    ].join('; ');

    assert.deepEqual(extractInquiryIdentifiers(message), {
        referenceNumbers: ['ITU-23AB-45CD'],
        studentNumbers: ['2024001234'],
        passportNumbers: ['U12345678']
    });
});

test('extractInquiryIdentifiers caps each identifier kind at 3 unique candidates', () => {
    const message = [
        'ITU-23AB-45CD itu 23ab 45cd ITU-7HJK-8MNP ITU-9XYZ-2345 ITU-4FGH-6QRS',
        '2024000001 2024000001 2024000002 2024000003 2024000004',
        'A123456 a123456 B2345678 CD3456789 EF4567890'
    ].join(' | ');

    assert.deepEqual(extractInquiryIdentifiers(message), {
        referenceNumbers: ['ITU-23AB-45CD', 'ITU-7HJK-8MNP', 'ITU-9XYZ-2345'],
        studentNumbers: ['2024000001', '2024000002', '2024000003'],
        passportNumbers: ['A123456', 'B2345678', 'CD3456789']
    });
});

test('extractInquiryIdentifiers ignores digits glued to letters as student numbers', () => {
    assert.deepEqual(extractInquiryIdentifiers('Code 123456B and x20241234y and ABC1234567'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    });
    assert.deepEqual(extractInquiryIdentifiers('Codes ş1234567 and б1234567 and A123456'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: ['A123456']
    });
});

test('extractInquiryIdentifiers ignores formatted phone-like text and 13+ digit runs', () => {
    const message = [
        'Call +90 (505) 123-45 67 or 0 532 000 11 22 or +1-800-555-0199.',
        'Long tracking numbers: 1234567890123 and 1234567890123456.'
    ].join(' ');

    assert.deepEqual(extractInquiryIdentifiers(message), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    });
});

test('extractInquiryIdentifiers handles Turkish, Russian, and Arabic text around identifiers', () => {
    const turkish = 'Merhaba, başvuru numaram itu-23ab-45cd, öğrenci numaram 2024001234 ve pasaport numaram u12345678. Teşekkürler!';
    assert.deepEqual(extractInquiryIdentifiers(turkish), {
        referenceNumbers: ['ITU-23AB-45CD'],
        studentNumbers: ['2024001234'],
        passportNumbers: ['U12345678']
    });

    const russian = 'Здравствуйте! Мой номер заявки ITU 7HJK 8MNP, студенческий номер 2024005678, паспорт AB1234567.';
    assert.deepEqual(extractInquiryIdentifiers(russian), {
        referenceNumbers: ['ITU-7HJK-8MNP'],
        studentNumbers: ['2024005678'],
        passportNumbers: ['AB1234567']
    });

    const arabic = 'مرحباً، رقم الطلب ITU-9XYZ-2345 ورقم الطالب 2024009012 ورقم جواز السفر P9876543.';
    assert.deepEqual(extractInquiryIdentifiers(arabic), {
        referenceNumbers: ['ITU-9XYZ-2345'],
        studentNumbers: ['2024009012'],
        passportNumbers: ['P9876543']
    });
});

test('extractInquiryIdentifiers tolerates a lowercase-L typo for the leading I of ITU codes', () => {
    for (const message of ['lTU-7K9M-4X2P', 'ltu 7k9m 4x2p', 'Kodum: lTU-7K9M-4X2P.']) {
        assert.deepEqual(extractInquiryIdentifiers(message), {
            referenceNumbers: ['ITU-7K9M-4X2P'],
            studentNumbers: [],
            passportNumbers: []
        }, message);
    }
    // The typo is tolerated only at a word boundary.
    assert.deepEqual(extractInquiryIdentifiers('multu-7K9M-4X2P').referenceNumbers, []);
});

test('extractInquiryIdentifiers reads student numbers glued to no / numara / numaram labels', () => {
    for (const message of ['no:23050702090', 'No23050702090', 'numara23050702090', 'numaram23050702090', 'ogrenci no.23050702090']) {
        assert.deepEqual(extractInquiryIdentifiers(message), {
            referenceNumbers: [],
            studentNumbers: ['23050702090'],
            passportNumbers: []
        }, message);
    }
    // Still ignores digits glued to other letters and over-long digit runs.
    assert.deepEqual(extractInquiryIdentifiers('xno23050702090 and no1234567890123'), {
        referenceNumbers: [],
        studentNumbers: [],
        passportNumbers: []
    });
});

test('new ITU-YY-XXXXXXX references are extracted alongside the older format', () => {
    assert.deepEqual(extractInquiryIdentifiers('ITU-26-7K9M4X2 ve itu 23ab 45cd').referenceNumbers, ['ITU-26-7K9M4X2', 'ITU-23AB-45CD']);
    assert.deepEqual(extractInquiryIdentifiers('itu267k9m4x2').referenceNumbers, ['ITU-26-7K9M4X2']);
});
