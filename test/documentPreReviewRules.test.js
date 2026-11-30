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

test('wrong document slot is high risk when detected kind mismatches the slot code', () => {
    const result = evaluateDocumentPreReview({ code: 'passport', detectedKind: 'health_insurance' }, ctx);
    assert.equal(result.level, 'high_risk');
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

test('registration number tolerates spaces around the dashes of a PDF text layer', () => {
    for (const text of ['Başvuru No: 2026 - 11 - 12345', '2026 -11- 12345', '2026-11 - 1234567']) {
        assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: text }, ctx).level, 'clean', text);
    }
    // Two-digit month and a 5 to 8 digit serial are still required.
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026 - 1 - 12345' }, ctx).level, 'high_risk');
    assert.equal(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026 - 11 - 1234' }, ctx).level, 'high_risk');
});

test('residence form with 4 pages is clean (preferred)', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, extractedText: 'Başvuru No: 2026-11-12345' }, ctx),
        { level: 'clean', flags: [] });
});

test('residence form with 1 page is a warning when application number and date are present', () => {
    const result = evaluateDocumentPreReview({
        code: 'residence_application_form',
        pageCount: 1,
        extractedText: 'e-İkamet Başvuru No: 2026-11-12345 Tarih: 12.11.2026',
        formDate: '2026-11-12'
    }, ctx);
    assert.equal(result.level, 'warning');
    assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'warning', message: 'Tek sayfalık form yüklendi (başvuru no ve tarih mevcut; tercih edilen 4 sayfa).' }]);
});

test('residence form with 1 page is high risk when application number or date is missing', () => {
    const missingDate = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, extractedText: 'Başvuru No: 2026-11-12345' }, ctx);
    assert.equal(missingDate.level, 'high_risk');
    assert.deepEqual(missingDate.flags, [{ code: 'form_page_count', level: 'high_risk', message: 'Tek sayfalık formda başvuru numarası veya tarih eksik.' }]);
    const missingNumber = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, formDate: '2026-11-12', extractedText: 'Tarih 12.11.2026' }, ctx);
    assert.equal(missingNumber.level, 'high_risk');
    assert.deepEqual(codesOf(missingNumber), ['registration_number_missing', 'form_page_count']);
});

test('scanned single-page residence form with no text layer and no date is a warning, not high risk', () => {
    const message = 'Tek sayfalık taranmış form yüklendi — başvuru numarası ve tarihini kontrol edin (tercih edilen 4 sayfa).';
    const expected = [{ code: 'form_page_count', level: 'warning', message }];
    assert.deepEqual(evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1 }, ctx), { level: 'warning', flags: expected });
    for (const extractedText of [undefined, null, '', '   ']) {
        const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 1, extractedText }, ctx);
        assert.deepEqual(result, { level: 'warning', flags: expected }, `extractedText ${JSON.stringify(extractedText)}`);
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
    assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'high_risk', message: 'Tek sayfalık formda başvuru numarası veya tarih eksik.' }]);
});

test('residence form with 2 or 3 pages is a warning', () => {
    for (const pageCount of [2, 3]) {
        const result = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount, extractedText: 'Başvuru No: 2026-11-12345' }, ctx);
        assert.equal(result.level, 'warning', `pageCount ${pageCount}`);
        assert.deepEqual(result.flags, [{ code: 'form_page_count', level: 'warning', message: 'Başvuru formu 4 sayfadan eksik görünüyor.' }]);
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
    const result = evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 3 }, ctx);
    assert.equal(result.level, 'high_risk');
    assert.deepEqual(result.flags, [{ code: 'health_insurance_pages', level: 'high_risk', message: 'Sağlık sigortası poliçesi en az 4–5 sayfa olmalıdır (eksik sayfa).' }]);
});

test('health insurance with 4 or 5 pages is clean on page count', () => {
    assert.deepEqual(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 4 }, ctx), { level: 'clean', flags: [] });
    assert.deepEqual(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 5 }, ctx), { level: 'clean', flags: [] });
});

test('health insurance without residence circular wording is a warning', () => {
    const result = evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 4, extractedText: 'Genel sağlık sigortası poliçesi' }, ctx);
    assert.equal(result.level, 'warning');
    assert.deepEqual(result.flags, [{ code: 'health_insurance_wording', level: 'warning', message: 'Poliçede ikamet izni genelge ibaresi doğrulanamadı.' }]);
});

test('health insurance wording is accepted via ikamet, 6/6/2014, 9 sayılı or genelge', () => {
    for (const text of ['Yabancılar ikamet izni kapsamında', 'Genelge No: 2014/9', 'Karar 6/6/2014 tarihli', '9 sayılı Genelge kapsamında']) {
        assert.equal(evaluateDocumentPreReview({ code: 'health_insurance', pageCount: 4, extractedText: text }, ctx).level, 'clean', text);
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
