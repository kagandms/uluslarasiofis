import assert from 'node:assert/strict';
import test from 'node:test';
import { hasOtherPassportNumber, isApplicantMissing, readMrzPassportNumber } from '../src/shared/documentIdentity.js';
import { evaluateDocumentPreReview } from '../src/shared/documentPreReviewRules.js';

// The specimen number of ICAO Doc 9303; every name is invented.
const MRZ = 'P<UTOORNEKSOY<<KEREM<<<<<<<<<<<<<<<<<<<<<<<<\nL898902C36UTO7408122F1204159ZE184226B<<<<<10';
const FILLER = 'Bu belge deneme amacıyla yazılmış uzun bir metindir ve okunabilirlik sınırını aşmak için aynı cümleyi tekrar eder. '.repeat(4);
const flags = (code, extractedText, context) => evaluateDocumentPreReview({ code, pageCount: 4, extractedText }, context).flags.map((flag) => flag.code);

test('the passport number comes only from a machine-readable line with correct check digits', () => {
    assert.equal(readMrzPassportNumber(MRZ), 'L898902C3');
    assert.equal(readMrzPassportNumber(MRZ.replace('L898902C3', 'L898902C4')), '');
    assert.equal(readMrzPassportNumber('Passport No L898902C3'), '');
    assert.equal(readMrzPassportNumber(MRZ.replace('P<UTO', 'V<UTO')), '', 'a visa carries its own number');
});

test('another passport number is reported only when the document states it clearly', () => {
    assert.equal(hasOtherPassportNumber('passport', MRZ, 'X1234567'), true);
    for (const same of ['L898902C3', 'l898902c3', 'AB L898902C3']) assert.equal(hasOtherPassportNumber('passport', MRZ, same), false, same);
    assert.equal(hasOtherPassportNumber('passport', 'okunamayan sayfa', 'X1234567'), false);
    const form = (number) => `Belge Numarası\n(Document Number)\n${number}\nVeren Makam`;
    assert.equal(hasOtherPassportNumber('residence_application_form', form('A7654321'), 'X1234567'), true);
    assert.equal(hasOtherPassportNumber('residence_application_form', form('X1234567'), 'X1234567'), false);
    assert.equal(hasOtherPassportNumber('residence_application_form', form('X1234561'), 'X1234567'), false, 'one misread character');
    assert.equal(hasOtherPassportNumber('student_certificate', form('A7654321'), 'X1234567'), false);
});

test('a readable document that never names the applicant is reported, a doubtful one is not', () => {
    const other = `${FILLER} KEREM ÖRNEKSOY`;
    assert.equal(isApplicantMissing(other, 'Deniz Çınarörnek'), true);
    for (const text of [`${FILLER} DENIZ CINARORNEK`, `${FILLER} ÇINARÖRNEK`, `${FILLER} OGRENCIDENIZCINARORNEK`, 'KEREM ÖRNEKSOY', '', null]) {
        assert.equal(isApplicantMissing(text, 'Deniz Çınarörnek'), false, String(text).slice(-30));
    }
    assert.equal(isApplicantMissing(other, 'Дениз Примеров'), false);
    assert.equal(isApplicantMissing(other, ''), false);
});

test('the pre-check shows both comparisons as warnings', () => {
    const context = { fullName: 'Deniz Çınarörnek', passportNumber: 'X1234567' };
    assert.deepEqual(flags('passport', `${FILLER}\n${MRZ}`, context), ['applicant_name_missing', 'passport_number_mismatch']);
    assert.deepEqual(flags('passport', FILLER, context), [], 'a cover or visa page does not have to name the applicant');
    assert.ok(flags('student_certificate', `${FILLER} KEREM ÖRNEKSOY`, context).includes('applicant_name_missing'));
    assert.ok(!flags('home_utility_bill', `${FILLER} KEREM ÖRNEKSOY`, context).includes('applicant_name_missing'));
});

test('a form or passport that proves what it is gets no wrong-slot warning', () => {
    const slot = (code, detectedKind, extractedText) => evaluateDocumentPreReview({ code, detectedKind, pageCount: 1, extractedText }, {})
        .flags.some((flag) => flag.code === 'wrong_document_slot');
    assert.equal(slot('passport', 'visa', MRZ), false);
    assert.equal(slot('passport', 'visa', MRZ.replace('P<UTO', 'V<UTO')), true);
    assert.equal(slot('residence_application_form', 'uets', 'Kayıt Numarası 2026-01-1245580 UETS'), false);
    assert.equal(slot('residence_application_form', 'uets', 'UETS adresi'), true);
});
