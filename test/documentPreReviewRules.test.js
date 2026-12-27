import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    CURRENT_ACADEMIC_YEAR,
    RISK_LEVELS,
    evaluateApplicationPreReview,
    evaluateDocumentPreReview
} from '../src/shared/documentPreReviewRules.js';

const REF = '2026-11-30';
const ctx = Object.freeze({ referenceDate: REF });

function codesOf(result) {
    return result.flags.map((flag) => flag.code);
}

function isoDaysBefore(iso, days) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d - days)).toISOString().slice(0, 10);
}

test('exports the frozen risk levels and current academic year', () => {
    assert.deepEqual(RISK_LEVELS, { CLEAN: 'clean', WARNING: 'warning', HIGH_RISK: 'high_risk' });
    assert.equal(Object.isFrozen(RISK_LEVELS), true);
    assert.equal(CURRENT_ACADEMIC_YEAR, '2026-2027');
});

test('documents with no rule violations are clean with no flags', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'other_document' }, ctx), { level: 'clean', flags: [] });
});

test('input validation rejects non-object documents and bad reference dates', () => {
    assert.throws(() => evaluateDocumentPreReview(null, ctx), TypeError);
    assert.throws(() => evaluateDocumentPreReview([], ctx), TypeError);
    assert.throws(() => evaluateDocumentPreReview({ code: 'passport' }, { referenceDate: 'not-a-date' }), RangeError);
    assert.throws(() => evaluateDocumentPreReview({ code: 'passport' }, { academicYear: '2026-2028' }), RangeError);
    assert.throws(() => evaluateApplicationPreReview('nope', ctx), TypeError);
});

test('default reference date is today when applicationContext omits it', () => {
    const now = new Date();
    const local = (days) => {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const result = evaluateDocumentPreReview({ code: 'residence_application_form', formDate: local(40), pageCount: 4 });
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(codesOf(result), ['form_deadline']);
});

// Common checks

test('blank pages are high risk only when the count is positive', () => {
    const flagged = evaluateDocumentPreReview({ code: 'other', blankPageCount: 2 }, ctx);
    assert.equal(flagged.level, 'high_risk');
    assert.deepEqual(flagged.flags, [{ code: 'blank_page', level: 'high_risk', message: 'Belgede boş veya beyaz sayfa tespit edildi.' }]);
    assert.equal(evaluateDocumentPreReview({ code: 'other', blankPageCount: 0 }, ctx).level, 'clean');
});

test('blurry or low-resolution images produce a warning', () => {
    for (const input of [{ isBlurry: true }, { lowResolution: true }]) {
        const result = evaluateDocumentPreReview({ code: 'other', ...input }, ctx);
        assert.equal(result.level, 'warning');
        assert.deepEqual(result.flags, [{ code: 'low_quality_image', level: 'warning', message: 'Görüntü bulanık veya düşük çözünürlüklü görünüyor.' }]);
    }
    assert.equal(evaluateDocumentPreReview({ code: 'other', isBlurry: false, lowResolution: false }, ctx).level, 'clean');
});

test('AI or C2PA metadata is high risk from the flag or from metadata text', () => {
    const message = 'Dosyada yapay zekâ / C2PA meta verisi tespit edildi (GöçNet engelleyebilir).';
    assert.deepEqual(evaluateDocumentPreReview({ code: 'other', hasAiMetadata: true }, ctx).flags,
        [{ code: 'ai_c2pa_metadata', level: 'high_risk', message }]);
    for (const metadataText of ['Software: Midjourney v6', 'Created by ChatGPT', 'C2PA manifest present', 'Tool: DALL-E 3', 'Generated via OpenAI']) {
        const result = evaluateDocumentPreReview({ code: 'other', metadataText }, ctx);
        assert.equal(result.level, 'high_risk', metadataText);
        assert.deepEqual(codesOf(result), ['ai_c2pa_metadata']);
    }
    assert.equal(evaluateDocumentPreReview({ code: 'other', metadataText: 'Canon EOS R5' }, ctx).level, 'clean');
});

test('wrong document slot is a warning when detected kind mismatches the slot code', () => {
    // Warning level until staff confirm live precision (owner decision 2026-12-09).
    const result = evaluateDocumentPreReview({ code: 'passport', detectedKind: 'health_insurance' }, ctx);
    assert.equal(result.level, 'warning');
    assert.deepEqual(codesOf(result), ['wrong_document_slot']);
    assert.equal(evaluateDocumentPreReview({ code: 'passport', detectedKind: 'passport' }, ctx).level, 'clean');
});

test('multi-page passport with visa pages is never flagged as wrong slot or warning', () => {
    const visaPages = evaluateDocumentPreReview({ code: 'passport', detectedKind: 'visa', pageCount: 2 }, ctx);
    assert.deepEqual(visaPages, { level: 'clean', flags: [] });
    const passportMultiPage = evaluateDocumentPreReview({ code: 'passport', detectedKind: 'passport', pageCount: 3, hasIdentityPage: true }, ctx);
    assert.deepEqual(passportMultiPage, { level: 'clean', flags: [] });
    // A single visa page without passport pages is still a wrong slot.
    assert.deepEqual(codesOf(evaluateDocumentPreReview({ code: 'passport', detectedKind: 'visa', pageCount: 1 }, ctx)), ['wrong_document_slot']);
});

test('identity mismatch compares names with Turkish case folding and token tolerance', () => {
    const context = { ...ctx, fullName: 'Ayşe Özdemir', passportNumber: 'U12345678' };
    const message = 'Belgedeki kimlik bilgisi başvuru formuyla uyuşmuyor.';
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'AYŞE ÖZDEMİR' }, context).level, 'clean');
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'ayse ozdemir' }, context).level, 'clean');
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'Özdemir Ayşe' }, context).level, 'clean');
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'Ayşe' }, context).level, 'clean');
    const wrongName = evaluateDocumentPreReview({ code: 'other', extractedName: 'Mehmet Özdemir' }, context);
    assert.equal(wrongName.level, 'high_risk');
    assert.deepEqual(wrongName.flags, [{ code: 'identity_mismatch', level: 'high_risk', message }]);
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedPassport: 'u 1234 5678' }, context).level, 'clean');
    assert.deepEqual(codesOf(evaluateDocumentPreReview({ code: 'other', extractedPassport: 'U87654321' }, context)), ['identity_mismatch']);
});

test('identity mismatch is skipped when either side is missing', () => {
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'Mehmet' }, ctx).level, 'clean');
    assert.equal(evaluateDocumentPreReview({ code: 'other', extractedName: 'Mehmet' }, { fullName: '' }).level, 'clean');
});

// Residence application form

test('residence form without an e-İkamet number in extracted text is high risk', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_application_form', extractedText: 'Form başvuru sayfası', pageCount: 4 }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'registration_number_missing', level: 'high_risk', message: 'e-İkamet başvuru numarası okunamadı.' }]);
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', extractedText: 'Başvuru No: 2026-11-12345', pageCount: 4 }, ctx).level, 'clean');
});

test('residence form deadline: over 30 days is high risk, 25 to 30 days is a warning', () => {
    const form = (formDate) => evaluateDocumentPreReview({ code: 'residence_application_form', formDate, pageCount: 4 }, ctx);
    const over = form(isoDaysBefore(REF, 31));
    assert.equal(over.level, 'high_risk');
    assert.deepEqual(over.flags, [{ code: 'form_deadline', level: 'high_risk', message: 'e-İkamet başvurusunun üzerinden 30 günden fazla geçmiş.' }]);
    assert.equal(form(isoDaysBefore(REF, 30)).level, 'warning');
    assert.equal(form(isoDaysBefore(REF, 25)).level, 'warning');
    assert.deepEqual(form(isoDaysBefore(REF, 30)).flags, [{ code: 'form_deadline', level: 'warning', message: '30 günlük Göç İdaresi gönderim süresinin bitimine az kaldı.' }]);
    assert.equal(form(isoDaysBefore(REF, 24)).level, 'clean');
    assert.equal(form(isoDaysBefore(REF, 0)).level, 'clean');
});

test('residence form deadline of a sent-on application is judged by its submission day, not by today', () => {
    const form = (formDate) => evaluateDocumentPreReview(
        { code: 'residence_application_form', formDate, pageCount: 4 }, { ...ctx, submittedDate: isoDaysBefore(REF, 50) }).level;
    assert.equal(form(isoDaysBefore(REF, 55)), 'clean', 'sent 5 days after the form');
    assert.equal(form(isoDaysBefore(REF, 80)), 'clean', 'sent on day 30: nothing left to hurry for');
    assert.equal(form(isoDaysBefore(REF, 81)), 'high_risk', 'sent on day 31');
});

test('registration number tolerates spaces around the dashes of a PDF text layer', () => {
    for (const text of ['Başvuru No: 2026 - 11 - 12345', '2026 -11- 12345', '2026-11 - 1234567']) {
        assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: text }, ctx).level, 'clean', text);
    }
    // Two-digit month and a 5 to 8 digit serial are still required.
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026 - 1 - 12345' }, ctx).level, 'high_risk');
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026 - 11 - 1234' }, ctx).level, 'high_risk');
});

test('registration number accepts OCR separator variants (dot, space, en dash, minus)', () => {
    for (const text of ['Başvuru No: 2026.31.1238639', '2026 31 1238639', 'Başvuru No: 2026–31–1238639', 'Kayıt Numarası: 2026−01−1245580']) {
        assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: text }, ctx),
            { level: 'clean', flags: [] }, text);
    }
});

test('a GCGM barcode alone is not an e-İkamet number and still triggers registration_number_missing (HIGH_RISK)', () => {
    const result = evaluateDocumentPreReview({
        code: 'residence_application_form',
        pageCount: 4,
        extractedText: 'GCGM03-92026311238639'
    }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'registration_number_missing', level: 'high_risk', message: 'e-İkamet başvuru numarası okunamadı.' }]);
});

test('residence form with 4 pages is clean', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026-11-12345' }, ctx),
        { level: 'clean', flags: [] });
});

const FORM_PAGE_COUNT_MESSAGE = 'İkamet izni başvuru formunun 4 sayfasının tamamı yüklenmelidir.';

test('residence form with 1 page is high risk even when application number and date are present', () => {
    const result = evaluateDocumentPreReview({
        code: 'residence_application_form',
        pageCount: 1,
        extractedText: 'e-İkamet Başvuru No: 2026-11-12345 Tarih: 12.11.2026',
        formDate: '2026-11-12'
    }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'high_risk', message: FORM_PAGE_COUNT_MESSAGE }]);
});

test('residence form with 1 page is high risk when application number or date is missing', () => {
    const missingDate = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, extractedText: 'Başvuru No: 2026-11-12345' }, ctx);
    assert.equal(missingDate.level, 'high_risk');
    assert.deepEqual(missingDate.flags, [{ code: 'form_page_count', level: 'high_risk', message: FORM_PAGE_COUNT_MESSAGE }]);
    const missingNumber = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, formDate: '2026-11-12', extractedText: 'Tarih 12.11.2026' }, ctx);
    assert.equal(missingNumber.level, 'high_risk');
    assert.deepEqual(codesOf(missingNumber), ['registration_number_missing', 'form_page_count']);
});

test('scanned single-page residence form with no text layer skips the registration check but is still high risk', () => {
    const expected = [{ code: 'form_page_count', level: 'high_risk', message: FORM_PAGE_COUNT_MESSAGE }];
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1 }, ctx), { level: 'high_risk', flags: expected });
    for (const extractedText of [undefined, null, '', '   ']) {
        const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, extractedText }, ctx);
        assert.deepEqual(result, { level: 'high_risk', flags: expected }, `extractedText ${JSON.stringify(extractedText)}`);
    }
});

test('single-page residence form keeps high risk when extracted text is provided but incomplete', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, extractedText: 'Form başvuru sayfası' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(codesOf(result), ['registration_number_missing', 'form_page_count']);
});

test('single-page residence form keeps high risk when a date is supplied without a text layer', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, formDate: '2026-11-12' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'high_risk', message: FORM_PAGE_COUNT_MESSAGE }]);
});

test('residence form with 2 or 3 pages is high risk', () => {
    for (const pageCount of [2, 3]) {
        const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount, extractedText: 'Başvuru No: 2026-11-12345' }, ctx);
        assert.equal(result.level, 'high_risk', `pageCount ${pageCount}`);
        assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'high_risk', message: FORM_PAGE_COUNT_MESSAGE }]);
    }
});

test('residence form application type must match the application', () => {
    const context = { ...ctx, applicationType: 'ikamet_izni_ilk_basvuru' };
    const mismatch = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedApplicationType: 'ikamet_izni_uzatma' }, context);
    assert.equal(mismatch.level, 'high_risk');
    assert.deepEqual(codesOf(mismatch), ['application_type_mismatch']);
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedApplicationType: 'IKAMET_IZNI_ILK_BASVURU' }, context).level, 'clean');
});

// Passport

test('passport without identity page is high risk', () => {
    const result = evaluateDocumentPreReview({ code: 'passport', hasIdentityPage: false }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'passport_identity_page', level: 'high_risk', message: 'Pasaport kimlik/fotoğraflı sayfası bulunamadı.' }]);
});

test('passport expiry: past date is high risk, under 60 days remaining is a warning', () => {
    const expired = evaluateDocumentPreReview({ code: 'passport', passportExpiryDate: '2026-11-29' }, ctx);
    assert.equal(expired.level, 'high_risk');
    assert.deepEqual(expired.flags, [{ code: 'passport_validity', level: 'high_risk', message: 'Pasaport geçerlilik süresi dolmuş.' }]);

    const expiresToday = evaluateDocumentPreReview({ code: 'passport', passportExpiryDate: REF }, ctx);
    assert.equal(expiresToday.level, 'warning');
    assert.equal(evaluateDocumentPreReview({ code: 'passport', passportExpiryDate: '2027-01-28' }, ctx).level, 'warning'); // 59 days
    assert.equal(evaluateDocumentPreReview({ code: 'passport', passportExpiryDate: '2027-01-29' }, ctx).level, 'clean'); // 60 days
    assert.equal(evaluateDocumentPreReview({ code: 'passport', passportExpiryDate: '2027-11-30' }, ctx).level, 'clean');
});

test('passport page count is never checked: a 1-page extension passport and a multi-page passport with visa stay clean', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'passport', hasIdentityPage: true, pageCount: 1 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'passport', hasIdentityPage: true, pageCount: 3 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'passport', hasIdentityPage: true, pageCount: 2, detectedKind: 'visa' }, ctx), { level: 'clean', flags: [] });
});

// Student certificate

test('student certificate of Topkapı University in the current academic year is clean even when older than 30 days', () => {
    const result = evaluateDocumentPreReview({
        code: 'student_certificate',
        extractedText: 'İstanbul Topkapı Üniversitesi öğrenci belgesi. Eğitim öğretim yılı: 2026-2027 Güz. Durum: Aktif.',
        documentDate: '2026-09-15'
    }, ctx);
    assert.deepEqual(result, { level: 'clean', flags: [] });
});

test('student certificate accepts the current year by document date alone and by ASCII university name', () => {
    assert.deepEqual(evaluateDocumentPreReview({
        code: 'student_certificate',
        extractedText: 'ISTANBUL TOPKAPI UNIVERSITESI ogrenci belgesi',
        documentDate: '2026-10-01'
    }, ctx), { level: 'clean', flags: [] });
});

test('student certificate from 2025-2026 or dated before 2026-09-01 is high risk', () => {
    const oldYear = evaluateDocumentPreReview({
        code: 'student_certificate',
        extractedText: 'İstanbul Topkapı Üniversitesi. Eğitim yılı 2025-2026 Bahar',
    }, ctx);
    assert.equal(oldYear.level, 'high_risk');
    assert.deepEqual(oldYear.flags, [{ code: 'student_term', level: 'high_risk', message: 'Öğrenci belgesi mevcut eğitim dönemine (2026-2027) ait değil.' }]);

    const oldDate = evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi', documentDate: '2026-08-31' }, ctx);
    assert.deepEqual(oldDate.flags.map((flag) => flag.code), ['student_term']);
});

test('student certificate without the university name is high risk', () => {
    const result = evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'Başka Üniversite. 2026-2027 Güz', documentDate: '2026-10-01' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'student_university', level: 'high_risk', message: 'Belgede İstanbul Topkapı Üniversitesi bilgisi bulunamadı.' }]);
});

test('inactive student status terms are high risk', () => {
    for (const term of ['Durum: PASİF', 'Kayıt dondurma onaylandı', 'Mezun olmuştur', 'Öğrenci ilişiği kesilmiştir']) {
        const result = evaluateDocumentPreReview({ code: 'student_certificate', extractedText: `İstanbul Topkapı Üniversitesi. ${term}. 2026-2027`, documentDate: '2026-10-01' }, ctx);
        assert.equal(result.level, 'high_risk', term);
        assert.ok(codesOf(result).includes('student_status'), term);
    }
});

test('academic year follows applicationContext.academicYear when provided', () => {
    const context = { referenceDate: REF, academicYear: '2025-2026' };
    assert.equal(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 2025-2026', }, context).level, 'clean');
    assert.equal(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 2024-2025', }, context).level, 'high_risk');
});

test('student certificate without an academic-year string uses dates printed in the text', () => {
    const base = { code: 'student_certificate' };
    const inWindow = [
        'İstanbul Topkapı Üniversitesi. Belge tarihi: 15.10.2026',
        'İstanbul Topkapı Üniversitesi. Düzenleme: 27/11/2026',
        'İstanbul Topkapı Üniversitesi. Doğum: 01.01.2000 Tarih: 22-10-2026',
        'İstanbul Topkapı Üniversitesi. Tarih 2026-10-03'
    ];
    for (const extractedText of inWindow) {
        assert.deepEqual(evaluateDocumentPreReview({ ...base, extractedText }, ctx), { level: 'clean', flags: [] }, extractedText);
    }
    // One in-window date is enough, even next to an older date.
    assert.deepEqual(evaluateDocumentPreReview({ ...base, extractedText: 'İstanbul Topkapı Üniversitesi 12.03.2026 ve 15.10.2026' }, ctx), { level: 'clean', flags: [] });
});

test('student certificate whose only printed dates are before the academic year is high risk', () => {
    const result = evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi. Tarih: 12.03.2026 / 10/02/2026' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'student_term', level: 'high_risk', message: 'Öğrenci belgesi mevcut eğitim dönemine (2026-2027) ait değil.' }]);
    assert.deepEqual(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 2026-08-31' }, ctx).level, 'high_risk');
});

test('student certificate text dates are ignored when invalid, when mixed outside the window, or when a documentDate exists', () => {
    // Invalid calendar dates are not dates.
    assert.deepEqual(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 31.02.2026' }, ctx), { level: 'clean', flags: [] });
    // Dates before and after the window, none inside it: neither rule applies.
    assert.deepEqual(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 12.03.2026 ve 01.10.2027' }, ctx), { level: 'clean', flags: [] });
    // An explicit documentDate is authoritative: an earlier documentDate still fails even with an in-window date in the text.
    const withDocumentDate = evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 15.10.2026', documentDate: '2026-08-31' }, ctx);
    assert.deepEqual(withDocumentDate.flags.map((flag) => flag.code), ['student_term']);
    // An explicit earlier academic-year string keeps the text-date fallback out of play.
    assert.deepEqual(evaluateDocumentPreReview({ code: 'student_certificate', extractedText: 'İstanbul Topkapı Üniversitesi 2025-2026 Bahar. Tarih 15.10.2026' }, ctx).level, 'high_risk');
});

// Health insurance

test('health insurance with fewer than 4 pages is high risk', () => {
    for (const pageCount of [1, 2, 3]) {
        const result = evaluateDocumentPreReview({ code: 'health_insurance', pageCount }, ctx);
        assert.equal(result.level, 'high_risk', `pageCount ${pageCount}`);
        assert.deepEqual(result.flags, [{ code: 'health_insurance_pages', level: 'high_risk', message: 'Sağlık sigortası poliçesinin ilk 4 sayfası eksiksiz yüklenmelidir.' }]);
    }
});

test('health insurance with 4 or more pages is clean on page count', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 4 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 30 }, ctx), { level: 'clean', flags: [] });
});

test('health insurance without residence circular wording is a warning', () => {
    const result = evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5, extractedText: 'Genel sağlık sigortası poliçesi' }, ctx);
    assert.equal(result.level, 'warning');
    assert.deepEqual(result.flags, [{ code: 'health_insurance_wording', level: 'warning', message: 'Poliçede ikamet izni genelge ibaresi doğrulanamadı.' }]);
});

test('health insurance wording is accepted via ikamet, 6/6/2014, 9 sayılı, genelge, or foreigners health policy title', () => {
    for (const text of [
        'Yabancılar ikamet izni kapsamında',
        'Genelge No: 2014/9',
        'Karar 6/6/2014 tarihli',
        '9 sayılı Genelge kapsamında',
        'GULF SİGORTA YABANCILAR SAĞLIK SİGORTASI (ÖZEL) POLİÇESİ',
        'Yabancılar İçin Sağlık Sigortası Poliçesi',
        'Yabancı Sağlık Sigortası',
        'Foreigners Health Insurance Policy',
        // Real policy reported by the office on 2026-12-09 (insurer wording with the dative suffix).
        'YABANCILARA ÖZEL SAĞLIK SİGORTASI POLİÇESİ Müşteri No Poliçe No',
        // Its OCR'd summary page only shows the YSS (Yabancı Sağlık Sigortası) policy number.
        'SAĞLIK SİGORTASI POLİÇELERİ LİSTESİ YSS Poliçe No: 000000000000 THH Poliçe No: 000000000001'
    ]) {
        assert.equal(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5, extractedText: text }, ctx).level, 'clean', text);
    }
});

test('health insurance past end date is high risk', () => {
    const result = evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5, policyEndDate: '2026-11-29', extractedText: 'ikamet' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'health_insurance_validity', level: 'high_risk', message: 'Sağlık sigortası süresi dolmuş.' }]);
    assert.equal(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5, policyEndDate: REF, extractedText: 'ikamet' }, ctx).level, 'clean');
});

// Application-level evaluation

test('duplicate SHA-256 across distinct codes flags every involved document as high risk', () => {
    const sha = 'ABCDEF0123'.repeat(6);
    const result = evaluateApplicationPreReview([
        { code: 'passport', sha256: sha.toLowerCase(), hasIdentityPage: true, pageCount: 2 },
        { code: 'health_insurance', sha256: sha, pageCount: 5, extractedText: 'ikamet' },
        { code: 'student_certificate', sha256: 'f'.repeat(64), extractedText: 'İstanbul Topkapı Üniversitesi 2026-2027' }
    ], ctx);
    assert.equal(result.overallLevel, 'high_risk');
    assert.deepEqual(result.duplicateGroups, [{ sha256: sha.toLowerCase(), codes: ['health_insurance', 'passport'] }]);
    assert.deepEqual(result.byCode.passport.flags.map((flag) => flag.code), ['duplicate_file_across_slots']);
    assert.equal(result.byCode.health_insurance.level, 'high_risk');
    assert.deepEqual(result.byCode.health_insurance.flags.map((flag) => flag.code), ['duplicate_file_across_slots']);
    assert.deepEqual(result.byCode.student_certificate, { level: 'clean', flags: [] });
});

test('same SHA-256 in one slot only is not a cross-slot duplicate', () => {
    const result = evaluateApplicationPreReview([
        { code: 'passport', sha256: 'a'.repeat(64), hasIdentityPage: true, pageCount: 2 },
        { code: 'passport', sha256: 'a'.repeat(64), hasIdentityPage: true, pageCount: 2 }
    ], ctx);
    assert.deepEqual(result.duplicateGroups, []);
    assert.equal(result.overallLevel, 'clean');
});

test('empty or missing SHA-256 values never count as duplicates', () => {
    const result = evaluateApplicationPreReview([
        { code: 'passport', sha256: '' },
        { code: 'health_insurance', sha256: '   ' },
        { code: 'student_certificate' }
    ], ctx);
    assert.deepEqual(result.duplicateGroups, []);
    assert.ok(result.byCode.passport.flags.every((flag) => flag.code !== 'duplicate_file_across_slots'));
});

test('application result aggregates the worst level and merges flags per code', () => {
    const result = evaluateApplicationPreReview([
        { code: 'health_insurance', pageCount: 3 },
        { code: 'health_insurance', pageCount: 5, extractedText: 'ikamet' },
        { code: 'passport', hasIdentityPage: true, pageCount: 2, blankPageCount: 0 },
        { code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026-11-12345', formDate: isoDaysBefore(REF, 26) }
    ], ctx);
    assert.equal(result.overallLevel, 'high_risk');
    assert.equal(result.byCode.health_insurance.level, 'high_risk');
    assert.deepEqual(result.byCode.health_insurance.flags.map((flag) => flag.code), ['health_insurance_pages']);
    assert.equal(result.byCode.residence_application_form.level, 'warning');
    assert.deepEqual(result.byCode.residence_application_form.flags.map((flag) => flag.code), ['form_deadline']);
    assert.equal(result.byCode.passport.level, 'clean');
});

test('application with only clean documents is clean and documents without code are keyed as unknown', () => {
    const result = evaluateApplicationPreReview([{ pageCount: 4, extractedText: 'Başvuru No: 2026-11-12345' }], ctx);
    assert.deepEqual(result, {
        overallLevel: 'clean',
        byCode: { unknown: { level: 'clean', flags: [] } },
        duplicateGroups: []
    });
});

test('empty application is clean', () => {
    assert.deepEqual(evaluateApplicationPreReview([], ctx), { overallLevel: 'clean', byCode: {}, duplicateGroups: [] });
});

// Photographs (Section 3)

test('photograph with no detected face is a warning', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'photographs', faceCount: 0 }, ctx), {
        level: 'warning',
        flags: [{ code: 'photo_face_not_detected', level: 'warning', message: 'Fotoğrafta yüz net algılanamadı; gözle kontrol edin.' }]
    });
});

test('photograph with more than one face is a warning', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'photographs', faceCount: 2 }, ctx), {
        level: 'warning',
        flags: [{ code: 'photo_multiple_faces', level: 'warning', message: 'Fotoğrafta birden fazla yüz algılandı.' }]
    });
    assert.equal(evaluateDocumentPreReview({ code: 'photographs', faceCount: 3 }, ctx).level, 'warning');
});

test('normal single-face biometric photograph is clean, whether faceCount is 1 or omitted', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'photographs', faceCount: 1 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'photographs' }, ctx), { level: 'clean', flags: [] });
});

test('photograph face count that is not a number is ignored by the multiple-face rule', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'photographs', faceCount: '2' }, ctx), { level: 'clean', flags: [] });
});

// Residence permit fee receipt (Section 6)

const REAL_GIB_RECEIPT = 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI INTERNET TAX OFFICE PAYMENT RECEIPT '
    + '9207-İKM.TEZDEF.B Toplam Ödenen 1.234,00 TL Ödenen (Paid) Tahsilat şekli Kredi Kartı '
    + 'dijital.gib.gov.tr/dogrulamalar/alindiBelgesiDogrulama';
const UNPAID_TAHAKKUK = 'VERGİ DAİRESİ TAHAKKUK FİŞİ Harç tutarı 1.234,00 TL Ödeme süresi 30 gün';

test('real GİB payment receipt is clean', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: REAL_GIB_RECEIPT, receiptDate: '2026-11-20' }, ctx),
        { level: 'clean', flags: [] });
});

test('unpaid tahakkuk fişi without any paid marker is high risk and also unverified', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: UNPAID_TAHAKKUK }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [
        { code: 'fee_unpaid_assessment', level: 'high_risk', message: 'Ödenmemiş tahakkuk fişi görünüyor; ödeme alındısı gerekli.' },
        { code: 'fee_receipt_unverified', level: 'warning', message: 'Harç ödeme alındısı ibaresi doğrulanamadı.' }
    ]);
});

test('unpaid tahakkuk carrying GİB confirmation markers is high risk only (no unverified warning)', () => {
    const result = evaluateDocumentPreReview({
        code: 'residence_permit_fee',
        extractedText: 'Tahakkuk fişi 9207-İKM.TEZDEF.B dijital.gib.gov.tr/dogrulamalar'
    }, ctx);
    assert.deepEqual(codesOf(result), ['fee_unpaid_assessment']);
    assert.equal(result.level, 'high_risk');
});

test('the word "unpaid" does not count as a paid marker', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: 'Tahakkuk fişi Ödenmemiş (Unpaid) 9207' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(codesOf(result), ['fee_unpaid_assessment']);
});

test('tahakkuk text that also carries a paid marker is not an unpaid assessment', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: 'Tahakkuk No 77. Toplam Ödenen 1.234,00 TL' }, ctx);
    assert.deepEqual(result, { level: 'clean', flags: [] });
    const paidWord = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: 'Tahakkuk fişi 9207 Ödenen (Paid)' }, ctx);
    assert.ok(!codesOf(paidWord).includes('fee_unpaid_assessment'));
});

test('receipt text without any payment confirmation marker is a warning', () => {
    const result = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: 'Harç bilgileri: 1.234,00 TL' }, ctx);
    assert.equal(result.level, 'warning');
    assert.deepEqual(result.flags, [{ code: 'fee_receipt_unverified', level: 'warning', message: 'Harç ödeme alındısı ibaresi doğrulanamadı.' }]);
});

test('each payment confirmation marker alone satisfies the receipt wording check', () => {
    for (const extractedText of ['Dekont no 5', 'Makbuz 42', 'Harçlar Vergi Dairesi', 'Ödendi', 'Tahsilat tarihi 12.11.2026', 'Kod 9207', 'gib.gov.tr']) {
        assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText }, ctx), { level: 'clean', flags: [] }, extractedText);
    }
});

test('receipt older than 180 days is a warning, exactly 180 days is clean', () => {
    const old = evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: REAL_GIB_RECEIPT, receiptDate: isoDaysBefore(REF, 181) }, ctx);
    assert.equal(old.level, 'warning');
    assert.deepEqual(old.flags, [{ code: 'fee_receipt_old', level: 'warning', message: 'Harç makbuzu tarihi eski görünüyor.' }]);
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText: REAL_GIB_RECEIPT, receiptDate: isoDaysBefore(REF, 180) }, ctx),
        { level: 'clean', flags: [] });
});

test('scanned receipt without a text layer is judged on its date only', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_permit_fee', receiptDate: REF }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_permit_fee', receiptDate: isoDaysBefore(REF, 200) }, ctx).flags.map((flag) => flag.code), ['fee_receipt_old']);
});

// Taxpayer name on the fee receipt. Every name below is invented. The three layouts copy the text order that PDF.js,
// row-wise OCR and column-wise OCR produced for a synthetic receipt with the same table.

const RECEIPT_TOP = 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI\nINTERNET TAX OFFICE PAYMENT RECEIPT\n';
const RECEIPT_END = 'Toplam Ödenen (Total Paid): 1.234,00 TL\ndijital.gib.gov.tr/dogrulamalar';
const RECEIPT_LAYOUTS = Object.freeze({
    pdfjs: (name, card) => `${RECEIPT_TOP}Kart Sahibi (Cardholder Name): ${card}\nVergi Türü\n(Tax Type)\nVergi\nKimlik No\n(Tax ID)\n`
        + 'Unvan\n(Name-\nSurname /\nFirm Name)\nDönem\n(Period)\nTutar\n(Amount)\n9207-\nİKM.TEZDEF.B \n0000000000 \n'
        + `${name.replace(/ (?=\S+$)/, '\n')}\n12/2026-\n12/2026\n1.234,00\nTL\n${RECEIPT_END}`,
    ocrRows: (name, card) => `${RECEIPT_TOP}Kart Sahibi (Cardholder Name): ${card}\nVergi Turu Vergi Kimlik Unvan Donem Tutar\n`
        + '(Tax Type) No (Name-Surname / Firm (Period) (Amount)\n(Tax ID) Name)\n'
        + `9207- 0000000000 | ${name.replace(/ (?=\S+$)/, ' 12/2026-| 1.234,00\nIKM.TEZDEF.B ')} | 12/2026 | TL\n${RECEIPT_END}`,
    ocrColumns: (name, card) => `${RECEIPT_TOP}Kart Sahibi (Cardholder Name): ${card}\nVergi Türü\n(Tax Type)\nVergi Kimlik\nNo\n(Tax ID)\n`
        + `9207-\nİKM.TEZDEF.B\n0000000000\n${RECEIPT_END}\nUnvan\n(Name-Surname / Firm\nName)\n${name}\n`
        + 'Dönem\n(Period)\n12/2026-\n12/2026\nTutar\n(Amount)\n1.234,00\nTL'
});
const NAME_MISMATCH = { code: 'fee_receipt_name_mismatch', level: 'warning', message: 'Makbuzdaki isim başvurudaki isimle uyuşmuyor.' };

function receiptFlags(extractedText, fullName) {
    return evaluateDocumentPreReview({ code: 'residence_permit_fee', extractedText }, { ...ctx, fullName }).flags;
}

for (const [layout, build] of Object.entries(RECEIPT_LAYOUTS)) {
    test(`fee receipt taxpayer that matches the applicant is clean (${layout})`, () => {
        for (const [receiptName, fullName] of [
            ['DENİZ IŞIL ÇINARÖRNEK', 'Deniz Işıl Çınarörnek'],
            ['ÇINARÖRNEK DENİZ IŞIL', 'Deniz Işıl Çınarörnek'],
            ['DENİZ ÇINARÖRNEK', 'Deniz Işıl Çınarörnek'],
            ['DENİZ IŞIL ÇINARÖRNEK', 'Deniz Çınarörnek'],
            ['DENIZ ISIL CINARORNEK', 'Deniz Işıl Çınarörnek'],
            ['DENIZ ISIL oINARORNEK', 'Deniz Işıl Çınarörnek'],
            ['MUHAMMET YUSUF TESTOV', 'Mohammed Yousef Testov'],
            ['ABDUL RAHMAN TESTOV', 'Abdulrahman Testov'],
            ["O'RNEKOVA LOLA", 'Lola O‘rnekova']
        ]) {
            assert.deepEqual(receiptFlags(build(receiptName, receiptName), fullName), [], `${receiptName} / ${fullName}`);
        }
    });

    test(`fee receipt issued to another person is a warning (${layout})`, () => {
        for (const receiptName of ['KEREM ÖRNEKSOY', 'KEREM ÇINARÖRNEK', 'KEREM IŞIL ÇINARÖRNEK', 'ÖRNEK DANIŞMANLIK LİMİTED']) {
            // The applicant paying by card does not make someone else's receipt valid.
            assert.deepEqual(receiptFlags(build(receiptName, 'DENİZ IŞIL ÇINARÖRNEK'), 'Deniz Işıl Çınarörnek'), [NAME_MISMATCH], receiptName);
        }
    });

    test(`a relative paying by card is clean when the taxpayer is the applicant (${layout})`, () => {
        assert.deepEqual(receiptFlags(build('DENİZ IŞIL ÇINARÖRNEK', 'KEREM ÖRNEKSOY'), 'Deniz Işıl Çınarörnek'), []);
    });

    test(`an unreadable taxpayer name never claims a mismatch (${layout})`, () => {
        for (const receiptName of ['', 'KE*** ÖR******', 'K3R3M 0RN3KS0Y', 'KRM', '|| -- ..']) {
            assert.deepEqual(receiptFlags(build(receiptName, 'KEREM ÖRNEKSOY'), 'Deniz Işıl Çınarörnek'), [], receiptName);
        }
    });
}

test('fee receipt name is not compared without an applicant name, across scripts, or without the name column', () => {
    const text = RECEIPT_LAYOUTS.pdfjs('KEREM ÖRNEKSOY', 'KEREM ÖRNEKSOY');
    for (const fullName of [undefined, '', '  ', 'Дениз Примеров']) assert.deepEqual(receiptFlags(text, fullName), []);
    assert.deepEqual(receiptFlags(`${REAL_GIB_RECEIPT} Kart Sahibi KEREM ÖRNEKSOY`, 'Deniz Çınarörnek'), []);
});

test('fee receipt with several rows is clean when one row belongs to the applicant', () => {
    const text = (second) => `Unvan (Name-Surname / Firm Name) 9207-İKM.TEZDEF.B 0000000000 KEREM ÖRNEKSOY 12/2026 1,00 TL `
        + `9207-İKM.TEZDEF.B 0000000000 ${second} 12/2026 1,00 TL ${RECEIPT_END}`;
    assert.deepEqual(receiptFlags(text('DENİZ ÇINARÖRNEK'), 'Deniz Çınarörnek'), []);
    assert.deepEqual(receiptFlags(text('KEREM ÖRNEKSOY'), 'Deniz Çınarörnek'), [NAME_MISMATCH]);
});

// UETS (Section 7)

test('UETS document without UETS, PTT or electronic notification wording is a warning', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'uets', extractedText: 'Elektronik belge' }, ctx), {
        level: 'warning',
        flags: [{ code: 'uets_unverified', level: 'warning', message: 'Belgede UETS / PTT elektronik tebligat bilgisi doğrulanamadı.' }]
    });
});

test('UETS document with any accepted wording is clean', () => {
    for (const extractedText of ['UETS adresi: 1234', 'PTT Kargo teslim', 'Elektronik tebligat kabul edildi', 'E-tebligat Adresi: 15849-42117-84830', 'Ulusal Elektronik Tebligat Adresi']) {
        assert.deepEqual(evaluateDocumentPreReview({ code: 'uets', extractedText }, ctx), { level: 'clean', flags: [] }, extractedText);
    }
});

test('UETS document without a text layer is not checked for wording', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'uets' }, ctx), { level: 'clean', flags: [] });
});

// Address documents (Section 8)

test('address_rental_contract: notary wording missing is a warning; notary wording present is clean', () => {
    const missing = evaluateDocumentPreReview({ code: 'address_rental_contract', extractedText: 'Kira sözleşmesi. Kiracı ve kiraya veren.', contractEndDate: '2027-06-30' }, ctx);
    assert.deepEqual(missing, {
        level: 'warning',
        flags: [{ code: 'rental_notary_unverified', level: 'warning', message: 'Kira sözleşmesinde noter onayı doğrulanamadı.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_rental_contract', extractedText: 'Noter onaylı kira sözleşmesi', contractEndDate: '2027-06-30' }, ctx),
        { level: 'clean', flags: [] });
});

test('address_rental_contract: a contract whose end date is in the past is high risk; ending today is clean', () => {
    const expired = evaluateDocumentPreReview({ code: 'address_rental_contract', contractEndDate: '2026-11-29' }, ctx);
    assert.deepEqual(expired, {
        level: 'high_risk',
        flags: [{ code: 'rental_expired', level: 'high_risk', message: 'Kira sözleşmesi süresi dolmuş.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_rental_contract', contractEndDate: REF }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_rental_contract' }, ctx), { level: 'clean', flags: [] });
});

test('address_rental_contract: missing notary and an expired end date both flag, high risk wins', () => {
    const result = evaluateDocumentPreReview({ code: 'address_rental_contract', extractedText: 'Kira sözleşmesi', contractEndDate: '2025-01-01' }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(codesOf(result), ['rental_notary_unverified', 'rental_expired']);
});

test('e-Devlet address documents over 30 days old are high risk for all three codes', () => {
    const codes = ['address_residence_certificate', 'host_residence_certificate', 'host_population_record'];
    for (const code of codes) {
        const stale = evaluateDocumentPreReview({ code, documentDate: isoDaysBefore(REF, 31) }, ctx);
        assert.deepEqual(stale, {
            level: 'high_risk',
            flags: [{ code: 'e_devlet_stale', level: 'high_risk', message: 'e-Devlet belgesi 1 aydan eski görünüyor (son 1 ay içinde alınmalı).' }]
        }, code);
        assert.deepEqual(evaluateDocumentPreReview({ code, documentDate: isoDaysBefore(REF, 30) }, ctx), { level: 'clean', flags: [] }, code);
        assert.deepEqual(evaluateDocumentPreReview({ code, documentDate: REF }, ctx), { level: 'clean', flags: [] }, code);
        assert.deepEqual(evaluateDocumentPreReview({ code }, ctx), { level: 'clean', flags: [] }, code);
    }
});

test('address_undertaking: notary wording missing is a warning', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Taahhütname. Ev sahibi.' }, ctx), {
        level: 'warning',
        flags: [{ code: 'undertaking_notary_unverified', level: 'warning', message: 'Taahhütnamede noter onayı doğrulanamadı.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Noter tasdikli taahhütname' }, ctx), { level: 'clean', flags: [] });
});

test('address_undertaking: married host without spouse signature is high risk; signed or unmarried is clean', () => {
    const married = { ...ctx, hostIsMarried: 'yes' };
    const unsigned = evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Noter onaylı', hasSpouseSignature: false }, married);
    assert.deepEqual(unsigned, {
        level: 'high_risk',
        flags: [{ code: 'undertaking_spouse_missing', level: 'high_risk', message: 'Taahhüt veren evli; eşinin adı ve imzası eksik görünüyor.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Noter onaylı', hasSpouseSignature: true }, married),
        { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Noter onaylı', hasSpouseSignature: false }, { ...ctx, hostIsMarried: 'no' }),
        { level: 'clean', flags: [] });
    // Only an explicit false triggers the rule: an omitted signature flag does not.
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_undertaking', extractedText: 'Noter onaylı' }, married), { level: 'clean', flags: [] });
});

test('home_utility_bill: older than 90 days is a warning, exactly 90 days is clean', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'home_utility_bill', documentDate: isoDaysBefore(REF, 91) }, ctx), {
        level: 'warning',
        flags: [{ code: 'utility_bill_old', level: 'warning', message: 'Fatura 3 aydan eski görünüyor.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'home_utility_bill', documentDate: isoDaysBefore(REF, 90) }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'home_utility_bill' }, ctx), { level: 'clean', flags: [] });
});

test('address_hotel: a stay that ended before the reference date is high risk; ending today is clean', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_hotel', hotelStayEndDate: '2026-11-29' }, ctx), {
        level: 'high_risk',
        flags: [{ code: 'hotel_stay_expired', level: 'high_risk', message: 'Otel konaklama süresi geçmiş.' }]
    });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_hotel', hotelStayEndDate: REF }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'address_hotel', hotelStayEndDate: '2027-01-15' }, ctx), { level: 'clean', flags: [] });
});

// Minor consent (Section 9)

test('minor consent without any consent or birth wording is a warning', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'minor_consent', extractedText: 'Okul karnesi 2026 Sınıf 5' }, ctx), {
        level: 'warning',
        flags: [{ code: 'minor_consent_unverified', level: 'warning', message: '18 yaş altı muvafakatname / doğum belgesi içeriği doğrulanamadı.' }]
    });
});

test('minor consent accepts each listed wording term', () => {
    for (const extractedText of ['Muvafakatname', 'Doğum belgesi', 'Birth certificate', 'Apostil', 'Noter onaylı', 'Veli: Ayşe', 'Anne adı: Fatma', 'Baba adı: Ali']) {
        assert.deepEqual(evaluateDocumentPreReview({ code: 'minor_consent', extractedText }, ctx), { level: 'clean', flags: [] }, extractedText);
    }
});

test('minor consent without a text layer is not checked for wording', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'minor_consent' }, ctx), { level: 'clean', flags: [] });
});

// Application-level: new codes flow through the same aggregation

test('application aggregates new-section documents by code with the worst level overall', () => {
    const result = evaluateApplicationPreReview([
        { code: 'residence_permit_fee', extractedText: UNPAID_TAHAKKUK, receiptDate: REF },
        { code: 'address_hotel', hotelStayEndDate: '2026-11-01' },
        { code: 'photographs', faceCount: 1 },
        { code: 'uets', extractedText: 'UETS adresi 1234' }
    ], ctx);
    assert.equal(result.overallLevel, 'high_risk');
    assert.equal(result.byCode.residence_permit_fee.level, 'high_risk');
    assert.equal(result.byCode.address_hotel.level, 'high_risk');
    assert.deepEqual(result.byCode.photographs, { level: 'clean', flags: [] });
    assert.deepEqual(result.byCode.uets, { level: 'clean', flags: [] });
});

test('a receipt of another layout that names the applicant raises no name warning', () => {
    const otherLayout = (name) => 'VERGİ DAİRESİ ALINDISI\nVergi Kimlik No: 0000000000\nUnvanı / Adı Soyadı\n'
        + `${name}\nTahsil Eden Memur\nVergi Türü\nOrtaklar Caddesi Şubesi\n9207 - İKAMET TEZKERESİ\nBeyoğlu Merkez Veznesi\n1.234,00`;
    const own = receiptFlags(otherLayout('DENİZ ÇINARÖRNEK'), 'Deniz Çınarörnek');
    assert.equal(own.some((flag) => flag.code === NAME_MISMATCH.code), false);
    assert.equal(receiptFlags(otherLayout('KEREM ÖRNEKSOY'), 'Deniz Çınarörnek').some((flag) => flag.code === NAME_MISMATCH.code), true);
});
