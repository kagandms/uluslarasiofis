/**
 * Pure document pre-review rule engine.
 *
 * No external dependencies, no I/O. The only clock read is the default reference date
 * (today, local calendar) used when applicationContext.referenceDate is absent.
 */

import { hasOtherPassportNumber, isApplicantMissing, readMrzPassportNumber } from './documentIdentity.js';
import { isReceiptForSomeoneElse } from './receiptTaxpayerName.js';
import { HEALTH_INSURANCE_MIN_PAGES } from './residenceFormCheck.js';

export const RISK_LEVELS = Object.freeze({ CLEAN: 'clean', WARNING: 'warning', HIGH_RISK: 'high_risk' });
export const CURRENT_ACADEMIC_YEAR = '2026-2027';

const DAY_MS = 86_400_000;
const LEVEL_RANK = Object.freeze({
    [RISK_LEVELS.CLEAN]: 0,
    [RISK_LEVELS.WARNING]: 1,
    [RISK_LEVELS.HIGH_RISK]: 2
});

// e-İkamet application number, tolerant of OCR separator variants (-, en/em dash, minus, dot, space).
// The leading \b keeps GCGM barcodes such as "GCGM03-92026311238639" from matching: "2026" there is preceded by a digit.
const APPLICATION_NUMBER_PATTERN = /\b20\d{2}\s*[-–—−.\s]\s*\d{2}\s*[-–—−.\s]\s*\d{5,8}\b/;
const DOCUMENT_DATE_TEXT_PATTERN = /\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b|\b20\d{2}-\d{2}-\d{2}\b/;
const AI_METADATA_PATTERN = /\b(?:chatgpt|openai|c2pa|dall-?e|midjourney)\b/i;
const ACADEMIC_YEAR_IN_TEXT_PATTERN = /\b(20\d{2})\s*-\s*(20\d{2})\b/g;
const ACADEMIC_YEAR_PATTERN = /^(20\d{2})-(20\d{2})$/;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
// Issue dates printed in free text: DD.MM.YYYY, DD/MM/YYYY or DD-MM-YYYY (same separator both times), and YYYY-MM-DD.
const DMY_TEXT_DATE_PATTERN = /\b(\d{1,2})([./-])(\d{1,2})\2(\d{4})\b/g;
const ISO_TEXT_DATE_PATTERN = /\b(\d{4})-(\d{2})-(\d{2})\b/g;
const HEALTH_CIRCULAR_DATE_PATTERN = /\b0?6\s*\/\s*0?6\s*\/\s*2014\b/;

const MESSAGES = Object.freeze({
    blankPage: 'Belgede boş veya beyaz sayfa tespit edildi.',
    lowQuality: 'Görüntü bulanık veya düşük çözünürlüklü görünüyor.',
    aiMetadata: 'Dosyada yapay zekâ / C2PA meta verisi tespit edildi (GöçNet engelleyebilir).',
    duplicateFile: 'Aynı dosya birden fazla belge kutusuna yüklenmiş.',
    wrongSlot: 'Belge yanlış kutuya yüklenmiş görünüyor.',
    identityMismatch: 'Belgedeki kimlik bilgisi başvuru formuyla uyuşmuyor.',
    registrationMissing: 'e-İkamet başvuru numarası okunamadı.',
    formDeadlineExceeded: 'e-İkamet başvurusunun üzerinden 30 günden fazla geçmiş.',
    formDeadlineNear: '30 günlük Göç İdaresi gönderim süresinin bitimine az kaldı.',
    formPageCountIncomplete: 'İkamet izni başvuru formunun 4 sayfasının tamamı yüklenmelidir.',
    applicationTypeMismatch: 'Başvuru formundaki başvuru türü seçilen başvuru türüyle uyuşmuyor.',
    passportIdentityMissing: 'Pasaport kimlik/fotoğraflı sayfası bulunamadı.',
    passportExpired: 'Pasaport geçerlilik süresi dolmuş.',
    passportExpiringSoon: 'Pasaport geçerlilik süresi 60 günden az kaldı.',
    studentUniversityMissing: 'Belgede İstanbul Topkapı Üniversitesi bilgisi bulunamadı.',
    studentInactive: 'Öğrenci durumu aktif görünmüyor.',
    studentWrongTerm: (year) => `Öğrenci belgesi mevcut eğitim dönemine (${year}) ait değil.`,
    insurancePagesShort: 'Sağlık sigortası poliçesinin ilk 4 sayfası eksiksiz yüklenmelidir.',
    insuranceWordingMissing: 'Poliçede ikamet izni genelge ibaresi doğrulanamadı.',
    insuranceExpired: 'Sağlık sigortası süresi dolmuş.',
    photoFaceNotDetected: 'Fotoğrafta yüz net algılanamadı; gözle kontrol edin.',
    photoMultipleFaces: 'Fotoğrafta birden fazla yüz algılandı.',
    feeUnpaidAssessment: 'Ödenmemiş tahakkuk fişi görünüyor; ödeme alındısı gerekli.',
    feeReceiptUnverified: 'Harç ödeme alındısı ibaresi doğrulanamadı.',
    feeReceiptOld: 'Harç makbuzu tarihi eski görünüyor.',
    applicantNameMissing: 'Belgede başvuru sahibinin adı bulunamadı; başka birine ait olabilir.',
    passportNumberMismatch: 'Belgedeki pasaport numarası başvurudakinden farklı.',
    feeReceiptNameMismatch: 'Makbuzdaki isim başvurudaki isimle uyuşmuyor.',
    uetsUnverified: 'Belgede UETS / PTT elektronik tebligat bilgisi doğrulanamadı.',
    rentalNotaryUnverified: 'Kira sözleşmesinde noter onayı doğrulanamadı.',
    rentalExpired: 'Kira sözleşmesi süresi dolmuş.',
    eDevletStale: 'e-Devlet belgesi 1 aydan eski görünüyor (son 1 ay içinde alınmalı).',
    undertakingNotaryUnverified: 'Taahhütnamede noter onayı doğrulanamadı.',
    undertakingSpouseMissing: 'Taahhüt veren evli; eşinin adı ve imzası eksik görünüyor.',
    utilityBillOld: 'Fatura 3 aydan eski görünüyor.',
    hotelStayExpired: 'Otel konaklama süresi geçmiş.',
    minorConsentUnverified: '18 yaş altı muvafakatname / doğum belgesi içeriği doğrulanamadı.'
});

/** Folds Turkish text for case-insensitive, diacritic-tolerant comparison. */
function foldTurkish(value) {
    return String(value)
        .replace(/[İI]/g, 'i')
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/ç/g, 'c')
        .replace(/ğ/g, 'g')
        .replace(/ö/g, 'o')
        .replace(/ş/g, 's')
        .replace(/ü/g, 'u')
        .replace(/\s+/g, ' ')
        .trim();
}

const INACTIVE_STUDENT_TERMS = Object.freeze(['pasif', 'kayıt dondur', 'mezun', 'ilişiği kesil'].map(foldTurkish));
const CIRCULAR_WORDING_TERMS = Object.freeze([
    'ikamet',
    'genelge',
    '9 sayılı',
    'yabancılar sağlık',
    'yabancı sağlık',
    'yabancılar için sağlık',
    'yabancılar için özel sağlık',
    'foreigners health',
    'foreign health'
].map(foldTurkish));
// Insurers word the title with any suffix ("YABANCILARA ÖZEL SAĞLIK SİGORTASI POLİÇESİ", "yabancılar için özel sağlık"),
// and an OCR of only the summary page may show just "YSS Poliçe No" (Yabancı Sağlık Sigortası). Matched on folded text.
const FOREIGNERS_HEALTH_POLICY_PATTERN = /\byabanci[a-z]*\s+(?:icin\s+)?(?:ozel\s+)?saglik\b|\byss\s*police/;
const RECEIPT_PAID_TERMS = Object.freeze(['odeme alindisi', 'payment receipt', 'toplam odenen', 'tahsilat', 'odendi'].map(foldTurkish));
// Whole-word match: 'unpaid' (Ödenmemiş) must not count as a paid marker.
const RECEIPT_PAID_WORD_PATTERN = /\bpaid\b/;
const RECEIPT_CONFIRMATION_TERMS = Object.freeze([
    'odeme alindisi', 'payment receipt', 'toplam odenen', 'tahsilat', 'odendi',
    '9207', 'harclar vergi dairesi', 'gib.gov.tr', 'dekont', 'makbuz'
].map(foldTurkish));
const UETS_TERMS = Object.freeze(['uets', 'ptt', 'elektronik tebligat', 'e-tebligat', 'ulusal elektronik'].map(foldTurkish));
const MINOR_CONSENT_TERMS = Object.freeze(['muvafakat', 'dogum', 'birth', 'apostil', 'noter', 'veli', 'anne', 'baba'].map(foldTurkish));

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim() !== '';
}

function makeFlag(code, level, message) {
    return { code, level, message };
}

function maxLevel(a, b) {
    return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

function computeLevel(flags) {
    return flags.reduce((level, flag) => maxLevel(level, flag.level), RISK_LEVELS.CLEAN);
}

/** @returns {number|null} Days since epoch for a valid YYYY-MM-DD string, otherwise null. */
function isoToDayNumber(value) {
    if (typeof value !== 'string') return null;
    const match = ISO_DATE_PATTERN.exec(value.trim());
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const ms = Date.UTC(year, month - 1, day);
    const check = new Date(ms);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
    return ms / DAY_MS;
}

/** @returns {number[]} Day numbers of every valid calendar date written in free text (DD.MM.YYYY, DD/MM/YYYY, YYYY-MM-DD). */
function dateDaysInText(text) {
    const days = [];
    for (const match of text.matchAll(DMY_TEXT_DATE_PATTERN)) {
        const day = isoToDayNumber(`${match[4]}-${match[3].padStart(2, '0')}-${match[1].padStart(2, '0')}`);
        if (day !== null) days.push(day);
    }
    for (const match of text.matchAll(ISO_TEXT_DATE_PATTERN)) {
        const day = isoToDayNumber(match[0]);
        if (day !== null) days.push(day);
    }
    return days;
}

function localTodayDayNumber() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / DAY_MS;
}

function resolveReferenceDay(referenceDate) {
    if (referenceDate === undefined || referenceDate === null) return localTodayDayNumber();
    if (referenceDate instanceof Date) {
        if (Number.isNaN(referenceDate.getTime())) throw new RangeError('referenceDate must be a valid Date');
        return Date.UTC(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate()) / DAY_MS;
    }
    const day = isoToDayNumber(referenceDate);
    if (day === null) throw new RangeError('referenceDate must be a YYYY-MM-DD string or a Date');
    return day;
}

function parseAcademicYear(value) {
    const match = typeof value === 'string' ? ACADEMIC_YEAR_PATTERN.exec(value.trim()) : null;
    const start = match ? Number(match[1]) : NaN;
    const end = match ? Number(match[2]) : NaN;
    if (!match || end !== start + 1) throw new RangeError('academicYear must look like YYYY-YYYY with consecutive years');
    return {
        label: `${start}-${end}`,
        start,
        end,
        windowStartDay: Date.UTC(start, 8, 1) / DAY_MS,
        windowEndDay: Date.UTC(end, 7, 31) / DAY_MS
    };
}

/** Builds the per-call environment once so every document in a batch shares the same reference date. */
function resolveEnvironment(applicationContext) {
    const ctx = applicationContext ?? {};
    if (typeof ctx !== 'object') throw new TypeError('applicationContext must be an object');
    return {
        ctx,
        refDay: resolveReferenceDay(ctx.referenceDate),
        year: parseAcademicYear(ctx.academicYear || CURRENT_ACADEMIC_YEAR)
    };
}

function assertObject(value, name) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`${name} must be an object`);
    }
}

function nameTokens(value) {
    return foldTurkish(value).replace(/[^\p{L}\p{N}\s]/gu, ' ').split(' ').filter(Boolean);
}

/** Names match when one token set contains the other (tolerates a dropped middle name or reordering). */
function namesMatch(extracted, expected) {
    const a = nameTokens(extracted);
    const b = nameTokens(expected);
    if (a.length === 0 || b.length === 0) return true;
    const [small, large] = a.length <= b.length ? [a, b] : [b, a];
    return small.every((token) => large.includes(token));
}

function passportKey(value) {
    return foldTurkish(value).replace(/[^\p{L}\p{N}]/gu, '');
}

function isPassportVisaPages(doc) {
    return doc.code === 'passport' && doc.detectedKind === 'visa' && typeof doc.pageCount === 'number' && doc.pageCount >= 2;
}

/** Printed proof that the document is what its slot says, although parts of it resemble another kind. */
function provesItsSlot(doc) {
    if (typeof doc.extractedText !== 'string') return false;
    if (doc.code === 'passport') return readMrzPassportNumber(doc.extractedText) !== '';
    return doc.code === 'residence_application_form' && APPLICATION_NUMBER_PATTERN.test(doc.extractedText);
}

function checkCommonRules(doc, env, flags) {
    if (typeof doc.blankPageCount === 'number' && doc.blankPageCount > 0) {
        flags.push(makeFlag('blank_page', RISK_LEVELS.HIGH_RISK, MESSAGES.blankPage));
    }
    if (doc.isBlurry === true || doc.lowResolution === true) {
        flags.push(makeFlag('low_quality_image', RISK_LEVELS.WARNING, MESSAGES.lowQuality));
    }
    const hasAiMetadata = doc.hasAiMetadata === true
        || (typeof doc.metadataText === 'string' && AI_METADATA_PATTERN.test(doc.metadataText));
    if (hasAiMetadata) {
        flags.push(makeFlag('ai_c2pa_metadata', RISK_LEVELS.HIGH_RISK, MESSAGES.aiMetadata));
    }
    if (isNonEmptyString(doc.detectedKind) && isNonEmptyString(doc.code)
        && doc.detectedKind !== doc.code && !isPassportVisaPages(doc) && !provesItsSlot(doc)) {
        // Starts as a warning (owner decision 2026-12-09) until staff confirm its live precision.
        flags.push(makeFlag('wrong_document_slot', RISK_LEVELS.WARNING, MESSAGES.wrongSlot));
    }
    const nameMismatch = isNonEmptyString(doc.extractedName) && isNonEmptyString(env.ctx.fullName)
        && !namesMatch(doc.extractedName, env.ctx.fullName);
    const passportMismatch = isNonEmptyString(doc.extractedPassport) && isNonEmptyString(env.ctx.passportNumber)
        && passportKey(doc.extractedPassport) !== '' && passportKey(env.ctx.passportNumber) !== ''
        && passportKey(doc.extractedPassport) !== passportKey(env.ctx.passportNumber);
    if (nameMismatch || passportMismatch) {
        flags.push(makeFlag('identity_mismatch', RISK_LEVELS.HIGH_RISK, MESSAGES.identityMismatch));
    }
}

// Documents that always print their owner's name. Fee receipts have their own rule.
const NAMED_DOCUMENT_CODES = new Set(['residence_application_form', 'passport', 'student_certificate', 'health_insurance']);

function checkIdentity(doc, env, flags) {
    // The page read from a passport can be its cover or a visa; only the identity page has to name the applicant.
    const mustNameApplicant = NAMED_DOCUMENT_CODES.has(doc.code)
        && (doc.code !== 'passport' || readMrzPassportNumber(doc.extractedText) !== '');
    if (mustNameApplicant && isApplicantMissing(doc.extractedText, env.ctx.fullName)) {
        flags.push(makeFlag('applicant_name_missing', RISK_LEVELS.WARNING, MESSAGES.applicantNameMissing));
    }
    if (hasOtherPassportNumber(doc.code, doc.extractedText, env.ctx.passportNumber)) {
        flags.push(makeFlag('passport_number_mismatch', RISK_LEVELS.WARNING, MESSAGES.passportNumberMismatch));
    }
}

function checkResidenceApplicationForm(doc, env, flags) {
    const text = typeof doc.extractedText === 'string' ? doc.extractedText : null;
    const hasApplicationNumber = text !== null && APPLICATION_NUMBER_PATTERN.test(text);
    // A single page with no text layer and no supplied date cannot be read yet, so the registration-number check is skipped.
    const unreadableSinglePage = doc.pageCount === 1 && !isNonEmptyString(doc.extractedText) && !isNonEmptyString(doc.formDate);
    if (text !== null && !hasApplicationNumber && !unreadableSinglePage) {
        flags.push(makeFlag('registration_number_missing', RISK_LEVELS.HIGH_RISK, MESSAGES.registrationMissing));
    }

    const formDay = isoToDayNumber(doc.formDate);
    if (formDay !== null) {
        // Once the file is with the migration office, the deadline is judged by the day the student sent it, not by today.
        const submittedDay = isoToDayNumber(env.ctx.submittedDate);
        const elapsed = (submittedDay ?? env.refDay) - formDay;
        if (elapsed > 30) {
            flags.push(makeFlag('form_deadline', RISK_LEVELS.HIGH_RISK, MESSAGES.formDeadlineExceeded));
        } else if (elapsed >= 25 && submittedDay === null) {
            flags.push(makeFlag('form_deadline', RISK_LEVELS.WARNING, MESSAGES.formDeadlineNear));
        }
    }

    if (typeof doc.pageCount === 'number' && doc.pageCount < 4) {
        flags.push(makeFlag('form_page_count', RISK_LEVELS.HIGH_RISK, MESSAGES.formPageCountIncomplete));
    }

    if (isNonEmptyString(doc.extractedApplicationType) && isNonEmptyString(env.ctx.applicationType)
        && foldTurkish(doc.extractedApplicationType) !== foldTurkish(env.ctx.applicationType)) {
        flags.push(makeFlag('application_type_mismatch', RISK_LEVELS.HIGH_RISK, MESSAGES.applicationTypeMismatch));
    }
}

function checkPassport(doc, env, flags) {
    // Multi-page passports (passport + visa pages) are normal: no page-count rule applies.
    if (doc.hasIdentityPage === false) {
        flags.push(makeFlag('passport_identity_page', RISK_LEVELS.HIGH_RISK, MESSAGES.passportIdentityMissing));
    }
    const expiryDay = isoToDayNumber(doc.passportExpiryDate);
    if (expiryDay !== null) {
        const remaining = expiryDay - env.refDay;
        if (remaining < 0) {
            flags.push(makeFlag('passport_validity', RISK_LEVELS.HIGH_RISK, MESSAGES.passportExpired));
        } else if (remaining < 60) {
            flags.push(makeFlag('passport_validity', RISK_LEVELS.WARNING, MESSAGES.passportExpiringSoon));
        }
    }
}

function checkStudentCertificate(doc, env, flags) {
    const text = typeof doc.extractedText === 'string' ? doc.extractedText : null;
    if (text !== null) {
        const folded = foldTurkish(text);
        if (!folded.includes('topkapi')) {
            flags.push(makeFlag('student_university', RISK_LEVELS.HIGH_RISK, MESSAGES.studentUniversityMissing));
        }
        if (INACTIVE_STUDENT_TERMS.some((term) => folded.includes(term))) {
            flags.push(makeFlag('student_status', RISK_LEVELS.HIGH_RISK, MESSAGES.studentInactive));
        }
    }

    // No 30-day restriction: any certificate inside the current academic year is accepted.
    const yearRanges = text === null ? [] : [...text.matchAll(ACADEMIC_YEAR_IN_TEXT_PATTERN)]
        .map((match) => ({ start: Number(match[1]), end: Number(match[2]) }));
    if (yearRanges.some((range) => range.start === env.year.start && range.end === env.year.end)) return;

    const documentDay = isoToDayNumber(doc.documentDate);
    if (documentDay !== null && documentDay >= env.year.windowStartDay && documentDay <= env.year.windowEndDay) return;

    // e-Devlet certificates often omit the academic-year string and print only an issue date: use the dates in the text.
    if (documentDay === null && yearRanges.length === 0) {
        const textDays = text === null ? [] : dateDaysInText(text);
        if (textDays.some((day) => day >= env.year.windowStartDay && day <= env.year.windowEndDay)) return;
        if (textDays.length > 0 && textDays.every((day) => day < env.year.windowStartDay)) {
            flags.push(makeFlag('student_term', RISK_LEVELS.HIGH_RISK, MESSAGES.studentWrongTerm(env.year.label)));
        }
        return;
    }

    const datedBefore = documentDay !== null && documentDay < env.year.windowStartDay;
    const mentionsEarlierYear = yearRanges.some((range) => range.end <= env.year.start);
    if (datedBefore || mentionsEarlierYear) {
        flags.push(makeFlag('student_term', RISK_LEVELS.HIGH_RISK, MESSAGES.studentWrongTerm(env.year.label)));
    }
}

function checkHealthInsurance(doc, env, flags) {
    if (typeof doc.pageCount === 'number' && doc.pageCount < HEALTH_INSURANCE_MIN_PAGES) {
        flags.push(makeFlag('health_insurance_pages', RISK_LEVELS.HIGH_RISK, MESSAGES.insurancePagesShort));
    }
    if (typeof doc.extractedText === 'string') {
        const text = doc.extractedText;
        const folded = foldTurkish(text);
        const hasWording = CIRCULAR_WORDING_TERMS.some((term) => folded.includes(term))
            || HEALTH_CIRCULAR_DATE_PATTERN.test(text)
            || FOREIGNERS_HEALTH_POLICY_PATTERN.test(folded);
        if (!hasWording) {
            flags.push(makeFlag('health_insurance_wording', RISK_LEVELS.WARNING, MESSAGES.insuranceWordingMissing));
        }
    }
    const endDay = isoToDayNumber(doc.policyEndDate);
    if (endDay !== null && endDay < env.refDay) {
        flags.push(makeFlag('health_insurance_validity', RISK_LEVELS.HIGH_RISK, MESSAGES.insuranceExpired));
    }
}

/** Whole days between a valid YYYY-MM-DD date and the reference date (positive = in the past), or null. */
function daysElapsedSince(value, env) {
    const day = isoToDayNumber(value);
    return day === null ? null : env.refDay - day;
}

function hasNotaryWording(doc) {
    return foldTurkish(doc.extractedText).includes('noter');
}

function checkPhotographs(doc, env, flags) {
    // Normal single-face biometric (faceCount 1 or omitted) is clean; only clearly abnormal counts are flagged.
    if (doc.faceCount === 0) {
        flags.push(makeFlag('photo_face_not_detected', RISK_LEVELS.WARNING, MESSAGES.photoFaceNotDetected));
    }
    if (typeof doc.faceCount === 'number' && doc.faceCount > 1) {
        flags.push(makeFlag('photo_multiple_faces', RISK_LEVELS.WARNING, MESSAGES.photoMultipleFaces));
    }
}

function checkResidencePermitFee(doc, env, flags) {
    if (typeof doc.extractedText === 'string') {
        const folded = foldTurkish(doc.extractedText);
        const hasPaidMarker = RECEIPT_PAID_TERMS.some((term) => folded.includes(term)) || RECEIPT_PAID_WORD_PATTERN.test(folded);
        if (folded.includes('tahakkuk') && !hasPaidMarker) {
            flags.push(makeFlag('fee_unpaid_assessment', RISK_LEVELS.HIGH_RISK, MESSAGES.feeUnpaidAssessment));
        }
        if (!RECEIPT_CONFIRMATION_TERMS.some((term) => folded.includes(term))) {
            flags.push(makeFlag('fee_receipt_unverified', RISK_LEVELS.WARNING, MESSAGES.feeReceiptUnverified));
        }
        if (isReceiptForSomeoneElse(doc.extractedText, env.ctx.fullName)) {
            flags.push(makeFlag('fee_receipt_name_mismatch', RISK_LEVELS.WARNING, MESSAGES.feeReceiptNameMismatch));
        }
    }
    const age = daysElapsedSince(doc.receiptDate, env);
    if (age !== null && age > 180) {
        flags.push(makeFlag('fee_receipt_old', RISK_LEVELS.WARNING, MESSAGES.feeReceiptOld));
    }
}

function checkUets(doc, env, flags) {
    if (typeof doc.extractedText === 'string') {
        const folded = foldTurkish(doc.extractedText);
        if (!UETS_TERMS.some((term) => folded.includes(term))) {
            flags.push(makeFlag('uets_unverified', RISK_LEVELS.WARNING, MESSAGES.uetsUnverified));
        }
    }
}

function checkAddressRentalContract(doc, env, flags) {
    if (typeof doc.extractedText === 'string' && !hasNotaryWording(doc)) {
        flags.push(makeFlag('rental_notary_unverified', RISK_LEVELS.WARNING, MESSAGES.rentalNotaryUnverified));
    }
    const endDay = isoToDayNumber(doc.contractEndDate);
    if (endDay !== null && endDay < env.refDay) {
        flags.push(makeFlag('rental_expired', RISK_LEVELS.HIGH_RISK, MESSAGES.rentalExpired));
    }
}

/** Shared by address_residence_certificate, host_residence_certificate and host_population_record (e-Devlet, 30-day freshness). */
function checkEDevletFreshness(doc, env, flags) {
    const age = daysElapsedSince(doc.documentDate, env);
    if (age !== null && age > 30) {
        flags.push(makeFlag('e_devlet_stale', RISK_LEVELS.HIGH_RISK, MESSAGES.eDevletStale));
    }
}

function checkAddressUndertaking(doc, env, flags) {
    if (typeof doc.extractedText === 'string' && !hasNotaryWording(doc)) {
        flags.push(makeFlag('undertaking_notary_unverified', RISK_LEVELS.WARNING, MESSAGES.undertakingNotaryUnverified));
    }
    if (env.ctx.hostIsMarried === 'yes' && doc.hasSpouseSignature === false) {
        flags.push(makeFlag('undertaking_spouse_missing', RISK_LEVELS.HIGH_RISK, MESSAGES.undertakingSpouseMissing));
    }
}

function checkHomeUtilityBill(doc, env, flags) {
    const age = daysElapsedSince(doc.documentDate, env);
    if (age !== null && age > 90) {
        flags.push(makeFlag('utility_bill_old', RISK_LEVELS.WARNING, MESSAGES.utilityBillOld));
    }
}

function checkAddressHotel(doc, env, flags) {
    const endDay = isoToDayNumber(doc.hotelStayEndDate);
    if (endDay !== null && endDay < env.refDay) {
        flags.push(makeFlag('hotel_stay_expired', RISK_LEVELS.HIGH_RISK, MESSAGES.hotelStayExpired));
    }
}

function checkMinorConsent(doc, env, flags) {
    if (typeof doc.extractedText === 'string') {
        const folded = foldTurkish(doc.extractedText);
        if (!MINOR_CONSENT_TERMS.some((term) => folded.includes(term))) {
            flags.push(makeFlag('minor_consent_unverified', RISK_LEVELS.WARNING, MESSAGES.minorConsentUnverified));
        }
    }
}

const TYPE_RULES = new Map([
    ['residence_application_form', checkResidenceApplicationForm],
    ['passport', checkPassport],
    ['student_certificate', checkStudentCertificate],
    ['health_insurance', checkHealthInsurance],
    ['photographs', checkPhotographs],
    ['residence_permit_fee', checkResidencePermitFee],
    ['uets', checkUets],
    ['address_rental_contract', checkAddressRentalContract],
    ['address_residence_certificate', checkEDevletFreshness],
    ['host_residence_certificate', checkEDevletFreshness],
    ['host_population_record', checkEDevletFreshness],
    ['address_undertaking', checkAddressUndertaking],
    ['home_utility_bill', checkHomeUtilityBill],
    ['address_hotel', checkAddressHotel],
    ['minor_consent', checkMinorConsent]
]);

function evaluateWithEnvironment(docInput, env) {
    assertObject(docInput, 'docInput');
    const flags = [];
    checkCommonRules(docInput, env, flags);
    checkIdentity(docInput, env, flags);
    const typeRule = TYPE_RULES.get(docInput.code);
    if (typeRule) typeRule(docInput, env, flags);
    return { level: computeLevel(flags), flags };
}

function normalizedSha(doc) {
    return isNonEmptyString(doc.sha256) ? doc.sha256.trim().toLowerCase() : '';
}

/** Groups documents by SHA-256 and keeps only hashes shared by two or more distinct document codes. */
function findDuplicateGroups(documents) {
    const codesBySha = new Map();
    for (const doc of documents) {
        if (doc === null || typeof doc !== 'object') continue;
        const sha = normalizedSha(doc);
        if (!sha || !isNonEmptyString(doc.code)) continue;
        if (!codesBySha.has(sha)) codesBySha.set(sha, new Set());
        codesBySha.get(sha).add(doc.code);
    }
    return [...codesBySha]
        .filter(([, codes]) => codes.size >= 2)
        .map(([sha256, codes]) => ({ sha256, codes: [...codes].sort() }));
}

/**
 * Evaluates one document against the common and document-specific rules.
 * @param {object} docInput Document facts (code, pageCount, extracted fields, ...).
 * @param {object} [applicationContext] Application facts (fullName, passportNumber, applicationType, academicYear, referenceDate,
 * submittedDate: ISO day the student sent an application that has since gone to the migration office).
 * @returns {{ level: string, flags: Array<{ code: string, level: string, message: string }> }}
 */
export function evaluateDocumentPreReview(docInput, applicationContext = {}) {
    return evaluateWithEnvironment(docInput, resolveEnvironment(applicationContext));
}

/**
 * Evaluates every document of an application, including cross-document duplicate SHA-256 detection.
 * byCode merges documents that share a code (level = worst, flags concatenated); documents without a
 * string code are reported under the 'unknown' key.
 * @param {object[]} documents Document facts.
 * @param {object} [applicationContext] Application facts.
 * @returns {{ overallLevel: string, byCode: Object<string, { level: string, flags: object[] }>, duplicateGroups: Array<{ sha256: string, codes: string[] }> }}
 */
export function evaluateApplicationPreReview(documents, applicationContext = {}) {
    if (!Array.isArray(documents)) throw new TypeError('documents must be an array');
    const env = resolveEnvironment(applicationContext);
    const duplicateGroups = findDuplicateGroups(documents);
    const groupBySha = new Map(duplicateGroups.map((group) => [group.sha256, group]));

    const byCode = {};
    let overallLevel = RISK_LEVELS.CLEAN;
    for (const doc of documents) {
        const flags = [...evaluateWithEnvironment(doc, env).flags];
        const group = groupBySha.get(normalizedSha(doc));
        if (group && group.codes.includes(doc.code)) {
            flags.push(makeFlag('duplicate_file_across_slots', RISK_LEVELS.HIGH_RISK, MESSAGES.duplicateFile));
        }
        const level = computeLevel(flags);
        const key = isNonEmptyString(doc.code) ? doc.code : 'unknown';
        const existing = byCode[key];
        byCode[key] = existing
            ? { level: maxLevel(existing.level, level), flags: [...existing.flags, ...flags] }
            : { level, flags };
        overallLevel = maxLevel(overallLevel, level);
    }

    return { overallLevel, byCode, duplicateGroups };
}
