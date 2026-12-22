/**
 * Pure, rule-based document kind recognition module.
 *
 * Zero DOM, zero network, zero side effects. Designed for both browser-side
 * bulk drag-and-drop suggestions and staff pre-review slot verification.
 */

export const DETECTION_CONFIDENCE_THRESHOLD = 0.8;

/** e-İkamet application form titles; the form embeds insurance and required-document sections of other kinds. */
const E_IKAMET_FORM_TITLES = Object.freeze([
    'ikamet izni basvuru formu',
    'ikamet izni ogrenci kayit formu',
    'ikamet izni kayit formu',
    'e-ikamet basvuru formu',
    'residence permit application form'
]);

/**
 * Requirement codes from the repository's document policies that this detector can recognise.
 */
export const RECOGNIZED_DOCUMENT_CODES = Object.freeze([
    'residence_application_form',
    'passport',
    'visa',
    'residence_card',
    'student_certificate',
    'health_insurance',
    'residence_permit_fee',
    'uets',
    'address_rental_contract',
    'address_residence_certificate',
    'host_residence_certificate',
    'host_population_record',
    'address_undertaking',
    'home_utility_bill',
    'address_title_deed',
    'address_numbering',
    'address_dask',
    'address_dormitory',
    'dormitory_tax_certificate',
    'dormitory_signature_circular',
    'address_hotel',
    'address_hotel_receipt',
    'minor_consent',
    'birth_certificate_under18',
    'host_identity_copy',
    'minor_family_evidence',
    'parent_permit_copy'
]);

const MIN_TEXT_CHARS = 12;
const MAX_FILENAME_BONUS = 0.1;
const AMBIGUOUS_MARGIN = 0.08;

/** Folds Turkish characters and Unicode accents into ASCII lowercase with collapsed spaces. */
export function foldTurkish(value) {
    return String(value ?? '')
        .normalize('NFKC')
        .replace(/[İI]/g, 'i')
        .toLowerCase()
        .replace(/ı/g, 'i')
        .replace(/ç/g, 'c')
        .replace(/ğ/g, 'g')
        .replace(/ö/g, 'o')
        .replace(/ş/g, 's')
        .replace(/ü/g, 'u')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[‐‑‒–—−]/g, '-')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Produces an OCR-tolerant skeleton for alphabetic phrase matching:
 * maps common glyph confusions (`1`/`l`/`|` -> `i`, `0` -> `o`) and collapses punctuation.
 */
function toOcrSkeleton(foldedText) {
    return foldedText
        .replace(/[1l|]/g, 'i')
        .replace(/0/g, 'o')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function clamp01(value) {
    return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000));
}

function buildContext({ text = '', fileName = '', mrzText = '', pageCount } = {}) {
    const rawText = [typeof text === 'string' ? text : '', typeof mrzText === 'string' ? mrzText : '']
        .filter(Boolean)
        .join('\n');
    const folded = foldTurkish(rawText);
    const skeleton = toOcrSkeleton(folded);
    const foldedFile = foldTurkish(typeof fileName === 'string' ? fileName : '');
    const mrzLines = rawText
        .split(/\r?\n/)
        .map((line) => line.toUpperCase().replace(/\s+/g, ''))
        .filter((line) => line.length >= 20);
    return {
        rawText,
        folded,
        skeleton,
        foldedFile,
        mrzLines,
        pageCount: typeof pageCount === 'number' ? pageCount : undefined
    };
}

function hasPhrase(ctx, phrase, { allowOcr = true } = {}) {
    const target = foldTurkish(phrase);
    if (!target) return false;
    if (ctx.folded.includes(target)) return true;
    if (allowOcr && target.length >= 6 && !/\d/.test(target)) {
        return ctx.skeleton.includes(toOcrSkeleton(target));
    }
    return false;
}

function hasAnyPhrase(ctx, phrases, options) {
    return phrases.some((phrase) => hasPhrase(ctx, phrase, options));
}

function countMatchingPhrases(ctx, phrases, options) {
    let count = 0;
    for (const phrase of phrases) {
        if (hasPhrase(ctx, phrase, options)) count += 1;
    }
    return count;
}

function hasRegex(ctx, pattern) {
    return pattern.test(ctx.folded) || pattern.test(ctx.rawText);
}

function hasFilenameHint(ctx, hints) {
    if (!ctx.foldedFile) return false;
    return hints.some((hint) => ctx.foldedFile.includes(foldTurkish(hint)));
}

const APPLICATION_NUMBER_PATTERN = /\b20\d{2}\s*[-.\s]\s*\d{2}\s*[-.\s]\s*\d{5,8}\b/;
const PASSPORT_MRZ_LINE1_PATTERN = /(?:^|[\s\n])P[A-Z<][A-Z<]{3}[A-Z<]{2,}<<[A-Z<]{2,}/;
const PASSPORT_MRZ_LINE2_PATTERN = /[A-Z0-9<]{9}\d[A-Z<]{3}\d{6}\d[MFX<]\d{6}\d[A-Z0-9<]{6,}/;
const VISA_MRZ_LINE1_PATTERN = /(?:^|[\s\n])V[A-Z<][A-Z<]{3}[A-Z<]{2,}<<[A-Z<]{2,}/;
const ID_MRZ_LINE1_PATTERN = /(?:^|[\s\n])I<TUR[A-Z0-9<]{10,}/;
const UETS_ADDRESS_PATTERN = /\b15\d{3}-\d{5}-\d{5}\b/;
// Yeni verilen YKN'ler 98 ile de başlıyor.
const YKN_PATTERN = /\b9[89]\d{9}\b/;
const GCGM_PATTERN = /\bgcgm\d{2}-/i;
const HEALTH_CIRCULAR_DATE_PATTERN = /\b0?6\s*\/\s*0?6\s*\/\s*2014\b/;

function detectMrzSignals(ctx) {
    const compactAll = ctx.rawText.toUpperCase().replace(/[ \t]+/g, '');
    const passportLine1 = ctx.mrzLines.some((line) => line.length >= 28 && /^P[A-Z<][A-Z<]{3}[A-Z<]*<<[A-Z<]+/.test(line))
        || PASSPORT_MRZ_LINE1_PATTERN.test(compactAll)
        // A text layer can run the MRZ line into the preceding label ("Adı P<TURKAYA<<MEHMET"); "P<" + a
        // three-letter country + "<<" is specific enough without the line-start anchor.
        || /\bP<[A-Z]{3}[A-Z<]{2,}<<[A-Z<]{2,}/.test(ctx.rawText.toUpperCase());
    const passportLine2 = ctx.mrzLines.some((line) => line.length >= 28 && PASSPORT_MRZ_LINE2_PATTERN.test(line))
        || PASSPORT_MRZ_LINE2_PATTERN.test(compactAll);
    const visaLine1 = ctx.mrzLines.some((line) => line.length >= 26 && /^V[A-Z<][A-Z<]{3}[A-Z<]*<<[A-Z<]+/.test(line))
        || VISA_MRZ_LINE1_PATTERN.test(compactAll);
    const idLine1 = ctx.mrzLines.some((line) => line.length >= 24 && /^I<TUR/.test(line))
        || ID_MRZ_LINE1_PATTERN.test(compactAll);
    const hasMrzTokens = /<{3,}|[A-Z0-9]{4,}<<[A-Z0-9<]{2,}/.test(compactAll);
    return { passportLine1, passportLine2, visaLine1, idLine1, hasMrzTokens };
}

function scoreResidenceApplicationForm(ctx) {
    const signals = [];
    let score = 0;

    const strongTitles = [
        'ikamet izni basvuru formu',
        'ikamet izni ogrenci kayit formu',
        'ikamet izni kayit formu',
        'e-ikamet basvuru formu',
        'residence permit application form',
        'application form for residence permit'
    ];
    const hasStrongTitle = hasAnyPhrase(ctx, strongTitles);
    if (hasStrongTitle) {
        score += 0.72;
        signals.push('title:residence_application_form');
    }

    const isReceiptWithoutFormTitle = !hasStrongTitle && hasAnyPhrase(ctx, [
        'internet vergi dairesi',
        'dijital vergi dairesi',
        'odeme alindisi',
        'tahakkuk fisi',
        'gib.gov.tr',
        'harclar vergi dairesi'
    ]);
    if (isReceiptWithoutFormTitle) {
        return { kind: 'residence_application_form', score: 0, signals: [] };
    }

    if (hasAnyPhrase(ctx, ['goc idaresi', 'presidency of migration management', 'directorate general of migration'])) {
        score += 0.14;
        signals.push('authority:goc_idaresi');
    }
    if (hasAnyPhrase(ctx, ['kayit numarasi', 'basvuru numarasi', 'registration number', 'referans no'])) {
        score += 0.12;
        signals.push('field:registration_number');
    }
    if (hasRegex(ctx, APPLICATION_NUMBER_PATTERN)) {
        score += 0.14;
        signals.push('pattern:application_number');
    }
    if (hasRegex(ctx, GCGM_PATTERN)) {
        score += 0.1;
        signals.push('pattern:gcgm');
    }
    if (hasAnyPhrase(ctx, ['talep edilen ikamet izni', 'ogrenci ikamet izni', 'ilk basvuru', 'uzatma basvurusu', 'gecis basvurusu'])) {
        score += 0.1;
        signals.push('phrase:permit_type');
    }
    if (score > 0 && hasFilenameHint(ctx, ['ikamet_form', 'basvuru_form', 'application_form', 'e-ikamet', 'eikamet'])) {
        score += 0.06;
        signals.push('filename:application_form');
    }
    return { kind: 'residence_application_form', score: clamp01(score), signals };
}

function scorePassport(ctx, mrz) {
    const signals = [];
    let score = 0;

    if (mrz.passportLine1 && mrz.passportLine2) {
        score = 0.98;
        signals.push('mrz:passport_td3');
    } else if (mrz.passportLine1) {
        score = 0.92;
        signals.push('mrz:passport_line1');
    }

    const hasPassportWord = hasAnyPhrase(ctx, ['pasaport', 'passport', 'passeport'], { allowOcr: true })
        || ctx.rawText.includes('ПАСПОРТ');
    const bioFieldCount = countMatchingPhrases(ctx, [
        'surname', 'soyadi', 'given name', 'adi', 'nationality', 'uyrugu',
        'date of birth', 'dogum tarihi', 'date of expiry', 'gecerlilik tarihi',
        'son gecerlilik', 'passport no', 'pasaport no', 'place of birth', 'issuing'
    ]);
    const hasFormOrReceiptDisqualifier = !mrz.passportLine1 && hasAnyPhrase(ctx, [
        'ikamet izni basvuru formu',
        'ikamet izni ogrenci kayit formu',
        'ogrenci belgesi',
        'kira sozlesmesi',
        'saglik sigortasi',
        'odeme alindisi',
        'ikamet izni belgesi',
        'ikamet izni karti'
    ]);

    if (hasFormOrReceiptDisqualifier) {
        return { kind: 'passport', score: 0, signals: [] };
    }

    // Measured on real uploads (2026-12-08): dormitory letters, notarised undertakings and insurance policies print the
    // word "pasaport" next to name/birth-date fields, so the word plus bio fields alone named 5 of them "passport".
    // A text-only passport answer therefore needs a real TD3 line 2; word + fields stay below the threshold.
    if (score === 0 && !mrz.visaLine1 && hasPassportWord && mrz.passportLine2) {
        score = 0.9;
        signals.push('title:passport', 'mrz:line2');
    } else if (score === 0 && hasPassportWord && (bioFieldCount >= 3 || mrz.hasMrzTokens)) {
        score = 0.7;
        signals.push('title:passport', 'fields:bio');
    } else if (score === 0 && hasPassportWord && bioFieldCount >= 2 && !hasAnyPhrase(ctx, ['e-visa', 'e-vize', 'electronic visa', 'number of entries'])) {
        score = 0.66;
        signals.push('title:passport', 'fields:bio_pair');
    }

    if (score > 0 && hasFilenameHint(ctx, ['passport', 'pasaport'])) {
        score = clamp01(score + 0.05);
        signals.push('filename:passport');
    }
    return { kind: 'passport', score: clamp01(score), signals };
}

function scoreVisa(ctx, mrz) {
    // Line 2 of MRV-A/MRV-B visas shares TD3 line-2 structure; only disqualify on passport line 1 or line 2 without visa line 1.
    if (mrz.passportLine1 || (mrz.passportLine2 && !mrz.visaLine1)) {
        return { kind: 'visa', score: 0, signals: [] };
    }
    if (hasAnyPhrase(ctx, ['ikamet izni basvuru formu', 'odeme alindisi', 'ikamet izni belgesi', 'ikamet izni karti'])) {
        return { kind: 'visa', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;

    if (mrz.visaLine1 && mrz.passportLine2) {
        score += 0.94;
        signals.push('mrz:visa_mrz');
    } else if (mrz.visaLine1) {
        score += 0.86;
        signals.push('mrz:visa_line1');
    }
    if (hasAnyPhrase(ctx, [
        'electronic visa', 'e-visa', 'e-vize', 'turkiye cumhuriyeti vizesi',
        'turkish visa', 'republic of turkiye visa', 'republic of turkey visa',
        'vize sayfasi', 'entry visa', 'student visa', 'ogrenci vizesi'
    ])) {
        score += 0.72;
        signals.push('title:visa');
    }
    const visaFields = countMatchingPhrases(ctx, [
        'number of entries', 'giris sayisi', 'duration of stay', 'kalis suresi',
        'type of visa', 'vize turu', 'valid from', 'valid until', 'gecerlilik suresi',
        'single entry', 'multiple entry', 'tek giris', 'cok giris'
    ]);
    if (visaFields > 0 && (hasAnyPhrase(ctx, ['visa', 'vize'], { allowOcr: false }) || mrz.visaLine1)) {
        score += Math.min(0.45, 0.25 + visaFields * 0.12);
        signals.push('fields:visa');
    }
    if (score > 0 && hasFilenameHint(ctx, ['visa', 'vize'])) {
        score += 0.06;
        signals.push('filename:visa');
    }
    return { kind: 'visa', score: clamp01(score), signals };
}

function scoreResidenceCard(ctx) {
    if (hasAnyPhrase(ctx, ['ikamet izni basvuru formu', 'ikamet izni ogrenci kayit formu', 'odeme alindisi', '9207'])) {
        return { kind: 'residence_card', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'ikamet izni belgesi', 'ikamet izni karti', 't.c. ikamet izni',
        'turkiye cumhuriyeti ikamet izni', 'residence permit card'
    ])) {
        score += 0.72;
        signals.push('title:residence_card');
    }
    const cardFields = countMatchingPhrases(ctx, [
        'yabanci kimlik no', 'kart seri', 'izin turu', 'goc idaresi',
        'belge no', 'duzenleyen makam', 'ikamet izni'
    ]);
    if (cardFields >= 2) {
        score += 0.22;
        signals.push('fields:residence_card');
    }
    if (hasRegex(ctx, YKN_PATTERN) && hasPhrase(ctx, 'ikamet izni')) {
        score += 0.15;
        signals.push('pattern:ykn_99');
    }
    if (score > 0 && hasFilenameHint(ctx, ['ikamet_kart', 'residence_card', 'kimlik_karti'])) {
        score += 0.06;
        signals.push('filename:residence_card');
    }
    return { kind: 'residence_card', score: clamp01(score), signals };
}

function scoreStudentCertificate(ctx) {
    const hasCertTitle = hasAnyPhrase(ctx, [
        'ogrenci belgesi',
        'student certificate',
        'certificate of enrollment',
        'enrollment certificate',
        'active student certificate'
    ]);
    if (!hasCertTitle && hasAnyPhrase(ctx, ['not dokum belgesi', 'transkript', 'transcript'])) {
        return { kind: 'student_certificate', score: 0, signals: [] };
    }
    // The e-İkamet form lists "öğrenci belgesi" among its required documents (measured 2026-12-08).
    if (hasAnyPhrase(ctx, E_IKAMET_FORM_TITLES)) {
        return { kind: 'student_certificate', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasCertTitle) {
        score += 0.72;
        signals.push('title:student_certificate');
    }
    if (hasAnyPhrase(ctx, ['yuksekogretim kurulu', 'yoksis'])) {
        score += 0.16;
        signals.push('authority:yoksis');
    }
    if (hasAnyPhrase(ctx, ['topkapi', 'universitesi', 'university'])) {
        score += 0.12;
        signals.push('org:university');
    }
    if (hasAnyPhrase(ctx, ['ogrencilik durumu', 'aktif ogrenci', 'egitim ogretim yili', 'programi', 'fakultesi', 'yuksekokulu', 'sinif'])) {
        score += 0.12;
        signals.push('fields:student_enrollment');
    }
    if (hasCertTitle && hasRegex(ctx, /\b20\d{2}\s*-\s*20\d{2}\b/)) {
        score += 0.08;
        signals.push('pattern:academic_year');
    }
    if (hasAnyPhrase(ctx, ['e-devlet', 'turkiye.gov.tr', 'barkodlu belge'])) {
        score += 0.06;
        signals.push('source:e_devlet');
    }
    if (score > 0 && hasFilenameHint(ctx, ['ogrenci_belgesi', 'student_certificate', 'ogrenci'])) {
        score += 0.06;
        signals.push('filename:student_certificate');
    }
    return { kind: 'student_certificate', score: clamp01(score), signals };
}

function scoreHealthInsurance(ctx) {
    if (hasAnyPhrase(ctx, ['zorunlu deprem sigortasi', 'dogal afet sigortalari kurumu', 'deprem sigortasi'])
        || /\bdask\b/.test(ctx.folded)) {
        return { kind: 'health_insurance', score: 0, signals: [] };
    }
    // The e-İkamet application form has its own health-insurance section; measured on real forms (2026-12-08)
    // this made every text-layer form ambiguous between the two kinds. A form title wins over that section.
    if (hasAnyPhrase(ctx, E_IKAMET_FORM_TITLES)) {
        return { kind: 'health_insurance', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;

    if (hasAnyPhrase(ctx, [
        'yabancilar saglik sigortasi',
        'yabanci saglik sigortasi',
        'yabancilar icin saglik sigortasi',
        'yabancilar icin ozel saglik sigortasi',
        'ozel saglik sigortasi policesi',
        'saglik sigortasi policesi',
        // Insurers' cover page of a real policy (2026-12-09): "SAĞLIK SİGORTASI POLİÇELERİ LİSTESİ ... YSS Poliçe No".
        'saglik sigortasi policeleri',
        'yabancilara ozel saglik sigortasi',
        'foreigners health insurance',
        'foreign health insurance',
        'health insurance policy'
    ])) {
        score += 0.76;
        signals.push('title:health_insurance');
    } else if (hasAnyPhrase(ctx, ['sosyal guvenlik kurumu', 'genel saglik sigortasi', 'ikili sosyal guvenlik'])
        && hasAnyPhrase(ctx, ['saglik yardim', 'saglik guvencesi', 'gss', 'ikili', 'ta 11', 'a/tr'])) {
        score += 0.78;
        signals.push('title:sgk_health');
    }

    if (hasAnyPhrase(ctx, ['9 sayili genelge', 'genelge no', '2014/9', 'ikamet izni talepleri'])
        || HEALTH_CIRCULAR_DATE_PATTERN.test(ctx.rawText)) {
        score += 0.18;
        signals.push('phrase:health_circular');
    }
    const policyFields = countMatchingPhrases(ctx, [
        'police no', 'policesi', 'sigorta sirketi', 'sigortali', 'yatarak tedavi',
        'ayakta tedavi', 'teminat', 'police baslangic', 'police bitis', 'policy number', 'policy'
    ]);
    if (policyFields > 0 && hasAnyPhrase(ctx, ['saglik', 'health', 'sigorta', 'insurance'])) {
        score += Math.min(0.24, policyFields * 0.1);
        signals.push('fields:insurance_policy');
    }
    if (score > 0 && hasFilenameHint(ctx, ['sigorta', 'insurance', 'police', 'saglik'])) {
        score += 0.06;
        signals.push('filename:health_insurance');
    }
    return { kind: 'health_insurance', score: clamp01(score), signals };
}

function scoreResidencePermitFee(ctx) {
    if (hasAnyPhrase(ctx, [
        'ikamet izni basvuru formu',
        'ikamet izni ogrenci kayit formu',
        'residence permit application form',
        'vergi levhasi'
    ])) {
        return { kind: 'residence_permit_fee', score: 0, signals: [] };
    }
    const hasOtherReceiptContext = hasAnyPhrase(ctx, [
        'konaklama', 'otel', 'hotel', 'rezervasyon', 'check-in',
        'elektrik faturasi', 'su faturasi', 'dogalgaz faturasi', 'igdas', 'iski', 'bedas'
    ]) && !hasAnyPhrase(ctx, ['9207', 'gib.gov.tr', 'ikamet izni harc', 'tezdef']);
    if (hasOtherReceiptContext) {
        return { kind: 'residence_permit_fee', score: 0, signals: [] };
    }

    const signals = [];
    let score = 0;

    const hasSpecificResidenceTaxHeader = hasAnyPhrase(ctx, ['harclar vergi dairesi']);
    const hasGenericGibTaxHeader = hasAnyPhrase(ctx, [
        'internet vergi dairesi odeme alindisi',
        'dijital vergi dairesi odeme alindisi',
        'internet tax office payment receipt',
        'vergi dairesi tahakkuk fisi'
    ]);
    const hasResidenceFeeTitle = hasAnyPhrase(ctx, [
        'ikamet izni harci',
        'ikamet izni harc',
        'ikamet tezkeresi harci',
        'ikamet izni belge bedeli',
        'ikamet kart bedeli',
        'residence permit fee'
    ]);
    const has9207 = /\b9207\b/.test(ctx.folded);
    const hasGibUrl = hasAnyPhrase(ctx, ['gib.gov.tr', 'dijital.gib.gov.tr', 'ivd.gib.gov.tr']);
    const hasPaidOrReceiptMarker = hasAnyPhrase(ctx, [
        'odeme alindisi', 'payment receipt', 'toplam odenen', 'tahsilat',
        'tahakkuk', 'dekont'
    ]);

    if (hasSpecificResidenceTaxHeader) {
        score += 0.65;
        signals.push('title:harclar_vergi_dairesi');
    } else if (hasGenericGibTaxHeader) {
        score += 0.40;
        signals.push('title:gib_tax_receipt');
    }
    if (hasResidenceFeeTitle) {
        score += 0.65;
        signals.push('title:residence_permit_fee');
    }
    if (has9207) {
        score += 0.36;
        signals.push('code:9207');
    }
    if (hasGibUrl) {
        score += 0.08;
        signals.push('url:gib');
    }
    if (hasAnyPhrase(ctx, ['tezdef', 'ikm.tezdef'])) {
        score += 0.25;
        signals.push('code:tezdef');
    }
    if (hasPaidOrReceiptMarker) {
        // Generic receipt wording alone stays below threshold unless paired with tax/9207/residence-fee signals.
        score += 0.20;
        signals.push('phrase:payment_receipt');
    }
    if (hasAnyPhrase(ctx, ['harc tutari', 'harc bedeli', 'kart bedeli', 'degerli kagit', 'ikamet izni'])) {
        score += 0.22;
        signals.push('field:residence_fee');
    }
    if (score > 0 && hasFilenameHint(ctx, ['harc', 'makbuz', 'fee', 'alindi', 'dekont'])) {
        score += 0.06;
        signals.push('filename:residence_permit_fee');
    }
    return { kind: 'residence_permit_fee', score: clamp01(score), signals };
}

function scoreUets(ctx) {
    // GİB residence-fee receipts mention electronic notification too; one real receipt was ambiguous with UETS.
    if (/\b9207\b/.test(ctx.folded) || hasAnyPhrase(ctx, ['harclar vergi dairesi'])) {
        return { kind: 'uets', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;

    if (hasAnyPhrase(ctx, [
        'ulusal elektronik tebligat sistemi',
        'uets hesap bilgileri',
        'elektronik tebligat adresi',
        'e-tebligat adresi',
        'national electronic notification'
    ])) {
        score += 0.78;
        signals.push('title:uets');
    }
    if (/\buets\b/.test(ctx.folded)) {
        score += 0.35;
        signals.push('keyword:uets');
    }
    if (/\bptt\b/.test(ctx.folded) && hasAnyPhrase(ctx, ['tebligat', 'uets', 'hesap', 'elektronik'])) {
        score += 0.32;
        signals.push('authority:ptt_tebligat');
    }
    if (hasAnyPhrase(ctx, ['elektronik tebligat', 'e-tebligat', 'tebligat kanunu'])) {
        score += 0.28;
        signals.push('phrase:electronic_notification');
    }
    if (hasRegex(ctx, UETS_ADDRESS_PATTERN)) {
        score += 0.22;
        signals.push('pattern:uets_address');
    }
    if (score > 0 && hasFilenameHint(ctx, ['uets', 'tebligat', 'ptt'])) {
        score += 0.06;
        signals.push('filename:uets');
    }
    return { kind: 'uets', score: clamp01(score), signals };
}

function scoreAddressRentalContract(ctx) {
    if (hasAnyPhrase(ctx, ['abonelik sozlesmesi', 'perakende satis sozlesmesi']) && !hasAnyPhrase(ctx, ['kira sozlesmesi', 'kira kontrati'])) {
        return { kind: 'address_rental_contract', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'kira sozlesmesi', 'kira kontrati', 'mesken kira sozlesmesi',
        'tasinmaz kira sozlesmesi', 'rental contract', 'lease agreement', 'tenancy agreement'
    ])) {
        score += 0.72;
        signals.push('title:rental_contract');
    }
    if ((hasPhrase(ctx, 'kiraya veren') && hasPhrase(ctx, 'kiraci'))
        || (hasPhrase(ctx, 'landlord') && hasPhrase(ctx, 'tenant'))) {
        score += 0.22;
        signals.push('parties:landlord_tenant');
    }
    const rentalFields = countMatchingPhrases(ctx, [
        'aylik kira', 'kira bedeli', 'kira suresi', 'kiralanan', 'depozito', 'mecurun', 'noter',
        'monthly rent', 'lease term', 'security deposit', 'notarized'
    ]);
    if (rentalFields > 0 && hasAnyPhrase(ctx, ['kira', 'kiraci', 'rental', 'lease', 'rent'])) {
        score += Math.min(0.24, rentalFields * 0.1);
        signals.push('fields:rental_contract');
    }
    if (score > 0 && hasFilenameHint(ctx, ['kira', 'rental', 'lease', 'kontrat'])) {
        score += 0.06;
        signals.push('filename:rental_contract');
    }
    return { kind: 'address_rental_contract', score: clamp01(score), signals };
}

function scoreResidenceCertificates(ctx) {
    const hasTitle = hasAnyPhrase(ctx, [
        'yerlesim yeri ve diger adres belgesi',
        'yerlesim yeri belgesi',
        'ikametgah belgesi',
        'residence certificate',
        'certificate of residence'
    ]);
    if (!hasTitle && hasAnyPhrase(ctx, ['nufus kayit ornegi', 'vukuatli nufus'])) {
        return {
            student: { kind: 'address_residence_certificate', score: 0, signals: [] },
            host: { kind: 'host_residence_certificate', score: 0, signals: [] }
        };
    }

    const commonSignals = [];
    let baseScore = 0;
    if (hasTitle) {
        baseScore += 0.74;
        commonSignals.push('title:residence_certificate');
    }
    if (hasAnyPhrase(ctx, ['nufus ve vatandaslik isleri', 'yerlesim yeri adresi', 'tescil tarihi'])) {
        baseScore += 0.14;
        commonSignals.push('authority:nvi');
    }
    if (hasAnyPhrase(ctx, ['e-devlet', 'turkiye.gov.tr', 'barkodlu belge'])) {
        baseScore += 0.08;
        commonSignals.push('source:e_devlet');
    }
    if (hasRegex(ctx, YKN_PATTERN)) {
        commonSignals.push('id:ykn_99');
    }

    const hasExplicitHostContext = hasAnyPhrase(ctx, ['taahhut veren', 'taahhut eden', 'ev sahibi'])
        || (baseScore > 0 && hasFilenameHint(ctx, ['host', 'ev_sahibi', 'taahhut_veren', 'taahhutveren']));

    let studentScore = baseScore;
    const studentSignals = [...commonSignals];
    let hostScore = 0;
    const hostSignals = [];

    if (hasExplicitHostContext && baseScore >= 0.7) {
        hostScore = clamp01(baseScore + 0.08);
        hostSignals.push(...commonSignals, 'context:host');
        studentScore = Math.max(0, baseScore - 0.25);
    } else if (baseScore > 0 && hasFilenameHint(ctx, ['yerlesim', 'ikametgah', 'residence_cert'])) {
        studentScore += 0.06;
        studentSignals.push('filename:residence_certificate');
    }

    return {
        student: { kind: 'address_residence_certificate', score: clamp01(studentScore), signals: studentSignals },
        host: { kind: 'host_residence_certificate', score: clamp01(hostScore), signals: hostSignals }
    };
}

function scoreHostPopulationRecord(ctx) {
    if (!hasAnyPhrase(ctx, ['nufus kayit ornegi', 'vukuatli nufus'])
        && hasAnyPhrase(ctx, ['yerlesim yeri ve diger adres belgesi', 'dogum kayit ornegi', 'formul a'])) {
        return { kind: 'host_population_record', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'vukuatli nufus kayit ornegi',
        'nufus kayit ornegi belgesi',
        'nufus kayit ornegi',
        'population registration record',
        'detailed population record'
    ])) {
        score += 0.76;
        signals.push('title:population_record');
    }
    const nufusFields = countMatchingPhrases(ctx, [
        'nufus ve vatandaslik isleri', 'aile sira no', 'cilt no', 'birey sira no',
        'medeni hali', 'yakinlik derecesi', 'anne adi', 'baba adi', 'vukuat'
    ]);
    if (nufusFields >= 2) {
        score += 0.16;
        signals.push('fields:population_record');
    }
    if (hasAnyPhrase(ctx, ['e-devlet', 'turkiye.gov.tr', 'barkodlu belge'])) {
        score += 0.06;
        signals.push('source:e_devlet');
    }
    if (score > 0 && hasFilenameHint(ctx, ['nufus', 'vukuatli', 'population'])) {
        score += 0.06;
        signals.push('filename:population_record');
    }
    return { kind: 'host_population_record', score: clamp01(score), signals };
}

function scoreAddressUndertaking(ctx) {
    if (hasAnyPhrase(ctx, ['muvafakatname', 'veli muvafakat', 'parental consent'])) {
        return { kind: 'address_undertaking', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'taahhutname', 'misafir taahhutnamesi', 'barinma taahhutnamesi',
        'noter onayli taahhutname', 'noter tasdikli taahhutname'
    ])) {
        score += 0.74;
        signals.push('title:undertaking');
    }
    if (hasAnyPhrase(ctx, ['taahhut eden', 'taahhut ederim', 'misafir edecegimi', 'yaninda kalacagi', 'bakim ve gecim'])) {
        score += 0.16;
        signals.push('phrase:undertaking_promise');
    }
    if (hasAnyPhrase(ctx, ['noter', 'noterligi', 'yevmiye']) && hasAnyPhrase(ctx, ['taahhut', 'undertaking'])) {
        score += 0.12;
        signals.push('authority:notary');
    }
    if (score > 0 && hasFilenameHint(ctx, ['taahhut', 'undertaking'])) {
        score += 0.06;
        signals.push('filename:undertaking');
    }
    return { kind: 'address_undertaking', score: clamp01(score), signals };
}

function scoreMinorConsent(ctx) {
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'veli muvafakatnamesi', 'muvafakatname', 'parental consent', 'guardian consent'
    ])) {
        score += 0.78;
        signals.push('title:minor_consent');
    }
    if (hasAnyPhrase(ctx, ['muvafakat ederim', 'muvafakat', 'yasal temsilci', '18 yasindan kucuk', 'velisi bulundugum'])) {
        score += 0.16;
        signals.push('phrase:consent');
    }
    if (hasAnyPhrase(ctx, ['noter', 'apostil', 'anne', 'baba', 'veli'])) {
        score += 0.1;
        signals.push('authority:notary_guardian');
    }
    if (score > 0 && hasFilenameHint(ctx, ['muvafakat', 'consent'])) {
        score += 0.06;
        signals.push('filename:minor_consent');
    }
    return { kind: 'minor_consent', score: clamp01(score), signals };
}

function scoreBirthCertificate(ctx) {
    if (hasAnyPhrase(ctx, ['vukuatli nufus kayit ornegi', 'nufus kayit ornegi']) && !hasAnyPhrase(ctx, ['dogum belgesi', 'formul a', 'birth certificate'])) {
        return { kind: 'birth_certificate_under18', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'dogum belgesi', 'dogum kayit ornegi', 'uluslararasi dogum kayit ornegi',
        'formul a', 'birth certificate', 'certificate of birth', 'extract of birth', 'dogum sahadatnamasy'
    ]) || ctx.rawText.includes('СВИДЕТЕЛЬСТВО О РОЖДЕНИИ') || ctx.rawText.includes('شهادة ميلاد')) {
        score += 0.76;
        signals.push('title:birth_certificate');
    }
    const birthFields = countMatchingPhrases(ctx, [
        'anne adi', 'baba adi', 'dogum yeri', 'dogum tarihi',
        'mother', 'father', 'place of birth', 'date of birth', 'apostil'
    ]);
    if (birthFields >= 2) {
        score += 0.16;
        signals.push('fields:birth_certificate');
    }
    if (score > 0 && hasFilenameHint(ctx, ['dogum', 'birth', 'formul_a'])) {
        score += 0.06;
        signals.push('filename:birth_certificate');
    }
    return { kind: 'birth_certificate_under18', score: clamp01(score), signals };
}

function scoreHomeUtilityBill(ctx) {
    if (hasAnyPhrase(ctx, ['vergi levhasi', 'ikamet izni harc', '9207', 'otel rezervasyon', 'konaklama belgesi'])) {
        return { kind: 'home_utility_bill', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'elektrik faturasi', 'su faturasi', 'dogalgaz faturasi', 'dogal gaz faturasi',
        'telefon faturasi', 'abonelik sozlesmesi', 'perakende satis sozlesmesi',
        'utility bill', 'electricity bill', 'water bill', 'natural gas bill'
    ])) {
        score += 0.74;
        signals.push('title:utility_bill');
    }
    if (hasAnyPhrase(ctx, ['iski', 'igdas', 'bedas', 'ayedas', 'ck bogazici', 'enerjisa', 'turk telekom'])
        && hasAnyPhrase(ctx, ['fatura', 'abone', 'tuketim', 'son odeme', 'tesisat', 'sayac'])) {
        score += 0.65;
        signals.push('provider:utility');
    }
    const billFields = countMatchingPhrases(ctx, [
        'abone no', 'tesisat no', 'sozlesme hesap no', 'sayac no',
        'tuketim bedeli', 'son odeme tarihi', 'fatura tutari', 'odenecek tutar'
    ]);
    if (billFields > 0) {
        score += Math.min(0.28, billFields * 0.11);
        signals.push('fields:utility_bill');
    }
    if (hasRegex(ctx, /\b(?:kwh|m3)\b/i) && hasAnyPhrase(ctx, ['fatura', 'tuketim', 'abone', 'sayac'])) {
        score += 0.14;
        signals.push('unit:energy_water');
    }
    if (score > 0 && hasFilenameHint(ctx, ['fatura', 'utility', 'elektrik', 'dogalgaz', 'igdas', 'iski'])) {
        score += 0.06;
        signals.push('filename:utility_bill');
    }
    return { kind: 'home_utility_bill', score: clamp01(score), signals };
}

function scoreAddressTitleDeed(ctx) {
    if (hasAnyPhrase(ctx, ['numarataj belgesi', 'adres numarataj']) && !hasAnyPhrase(ctx, ['tapu senedi', 'tapu ve kadastro'])) {
        return { kind: 'address_title_deed', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'tapu senedi', 'tapu kayit belgesi', 'tapu bilgileri',
        'tapu ve kadastro genel mudurlugu', 'webtapu', 'takbis', 'title deed'
    ])) {
        score += 0.76;
        signals.push('title:title_deed');
    }
    const deedFields = countMatchingPhrases(ctx, [
        'ada', 'parsel', 'bagimsiz bolum', 'malik', 'cilt no', 'sayfa no', 'arsa payi', 'tasinmaz'
    ]);
    if (deedFields >= 2 && hasAnyPhrase(ctx, ['tapu', 'malik', 'bagimsiz bolum', 'deed'])) {
        score += 0.18;
        signals.push('fields:title_deed');
    }
    if (score > 0 && hasFilenameHint(ctx, ['tapu', 'deed'])) {
        score += 0.06;
        signals.push('filename:title_deed');
    }
    return { kind: 'address_title_deed', score: clamp01(score), signals };
}

function scoreAddressNumbering(ctx) {
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'numarataj belgesi', 'adres numarataj', 'house numbering', 'address numbering'
    ])) {
        score += 0.78;
        signals.push('title:numbering');
    } else if (hasPhrase(ctx, 'numarataj') && hasAnyPhrase(ctx, ['belediye', 'kapi no', 'uavt', 'maks', 'ada', 'parsel'])) {
        score += 0.74;
        signals.push('title:numbering_municipal');
    }
    if (hasAnyPhrase(ctx, ['belediye baskanligi', 'imar ve sehircilik', 'dis kapi', 'ic kapi', 'uavt'])) {
        score += 0.16;
        signals.push('fields:numbering');
    }
    if (score > 0 && hasFilenameHint(ctx, ['numarataj', 'numbering'])) {
        score += 0.06;
        signals.push('filename:numbering');
    }
    return { kind: 'address_numbering', score: clamp01(score), signals };
}

function scoreAddressDask(ctx) {
    if (hasAnyPhrase(ctx, ['yabancilar saglik', 'saglik sigortasi', 'yatarak tedavi', 'ayakta tedavi'])) {
        return { kind: 'address_dask', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, ['zorunlu deprem sigortasi', 'dogal afet sigortalari kurumu', 'dask policesi', 'deprem sigortasi'])) {
        score += 0.78;
        signals.push('title:dask');
    }
    if (/\bdask\b/.test(ctx.folded)) {
        score += 0.25;
        signals.push('keyword:dask');
    }
    if (hasAnyPhrase(ctx, ['police no', 'uavt', 'bina yapi tarzi', 'sigortali'])) {
        score += 0.14;
        signals.push('fields:dask');
    }
    if (score > 0 && hasFilenameHint(ctx, ['dask', 'deprem'])) {
        score += 0.06;
        signals.push('filename:dask');
    }
    return { kind: 'address_dask', score: clamp01(score), signals };
}

function scoreAddressDormitory(ctx) {
    if (hasAnyPhrase(ctx, ['vergi levhasi', 'imza sirkuleri', 'imza beyannamesi'])) {
        return { kind: 'address_dormitory', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'yurtta kalis belgesi', 'yurt kayit belgesi', 'yurt konaklama belgesi',
        'dormitory residence', 'dormitory certificate', 'ogrenci yurdunda kalmaktadir'
    ])) {
        score += 0.78;
        signals.push('title:dormitory');
    } else if (hasAnyPhrase(ctx, ['ogrenci yurdu', 'yuksekogrenim ogrenci yurdu', 'kredi ve yurtlar', 'kyk'])
        && hasAnyPhrase(ctx, ['kalmaktadir', 'ikamet etmektedir', 'konaklamaktadir', 'barinmaktadir', 'kayitlidir', 'yurt mudurlugu'])) {
        score += 0.74;
        signals.push('phrase:dormitory_stay');
    }
    if (hasAnyPhrase(ctx, ['yurt mudurlugu', 'oda no', 'yatak', 'ogrenci yurdu', 'barinma'])) {
        score += 0.14;
        signals.push('fields:dormitory');
    }
    if (score > 0 && hasFilenameHint(ctx, ['yurt', 'dorm', 'dormitory'])) {
        score += 0.06;
        signals.push('filename:dormitory');
    }
    return { kind: 'address_dormitory', score: clamp01(score), signals };
}

function scoreDormitoryTaxCertificate(ctx) {
    if (hasAnyPhrase(ctx, ['odeme alindisi', '9207', 'ikamet izni harc', 'tahakkuk fisi'])) {
        return { kind: 'dormitory_tax_certificate', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasPhrase(ctx, 'vergi levhasi') || (hasPhrase(ctx, 'tax certificate') && hasAnyPhrase(ctx, ['dormitory', 'yurt', 'tax']))) {
        score += 0.78;
        signals.push('title:tax_certificate');
    }
    if (hasAnyPhrase(ctx, ['gelir idaresi baskanligi', 'vergi dairesi', 'vergi kimlik', 'faaliyet kodu', 'matrah', 'onay kodu', 'takvim yili'])) {
        score += 0.18;
        signals.push('fields:tax_certificate');
    }
    if (score > 0 && hasFilenameHint(ctx, ['vergi_levhasi', 'tax_cert', 'levha'])) {
        score += 0.06;
        signals.push('filename:tax_certificate');
    }
    return { kind: 'dormitory_tax_certificate', score: clamp01(score), signals };
}

function scoreDormitorySignatureCircular(ctx) {
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, ['imza sirkuleri', 'imza beyannamesi', 'signature circular'])) {
        score += 0.8;
        signals.push('title:signature_circular');
    }
    if (hasAnyPhrase(ctx, ['temsil ve ilzam', 'munferiden', 'mustereken', 'ticaret sicil', 'noter', 'imzaya yetkili'])) {
        score += 0.16;
        signals.push('fields:signature_circular');
    }
    if (score > 0 && hasFilenameHint(ctx, ['imza', 'sirkuler', 'signature'])) {
        score += 0.06;
        signals.push('filename:signature_circular');
    }
    return { kind: 'dormitory_signature_circular', score: clamp01(score), signals };
}

function scoreAddressHotel(ctx) {
    if (hasAnyPhrase(ctx, ['ogrenci yurdu', 'yurt mudurlugu', 'yurtta kalis'])) {
        return { kind: 'address_hotel', score: 0, signals: [] };
    }
    const isReceiptOnly = hasAnyPhrase(ctx, ['odeme makbuzu', 'tahsilat makbuzu', 'konaklama faturasi', 'accommodation payment receipt', 'hotel payment receipt'])
        && !hasAnyPhrase(ctx, ['rezervasyon', 'reservation', 'booking confirmation', 'konaklama belgesi']);
    if (isReceiptOnly) {
        return { kind: 'address_hotel', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'otel rezervasyon', 'rezervasyon onay', 'konaklama belgesi',
        'hotel reservation', 'booking confirmation', 'accommodation confirmation', 'accommodation certificate'
    ])) {
        score += 0.74;
        signals.push('title:hotel');
    }
    const hasHotelWord = hasAnyPhrase(ctx, ['otel', 'hotel', 'apart', 'hostel', 'konaklama tesisi']);
    const stayFields = countMatchingPhrases(ctx, [
        'check-in', 'check-out', 'giris tarihi', 'cikis tarihi',
        'konaklama tarihleri', 'guest name', 'misafir', 'reservation', 'rezervasyon'
    ]);
    if (hasHotelWord && stayFields >= 2) {
        score += 0.65;
        signals.push('fields:hotel_stay');
    } else if (stayFields > 0) {
        score += 0.15;
        signals.push('fields:hotel_dates');
    }
    if (score > 0 && hasFilenameHint(ctx, ['hotel', 'otel', 'rezervasyon', 'booking'])) {
        score += 0.06;
        signals.push('filename:hotel');
    }
    return { kind: 'address_hotel', score: clamp01(score), signals };
}

function scoreAddressHotelReceipt(ctx) {
    if (hasAnyPhrase(ctx, ['9207', 'harclar vergi dairesi', 'gib.gov.tr'])) {
        return { kind: 'address_hotel_receipt', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'konaklama odeme makbuzu', 'accommodation payment receipt', 'hotel payment receipt', 'konaklama faturasi'
    ])) {
        score += 0.82;
        signals.push('title:hotel_receipt');
    } else if (hasAnyPhrase(ctx, ['otel', 'hotel', 'konaklama'])
        && hasAnyPhrase(ctx, ['odeme makbuzu', 'tahsilat makbuzu', 'payment receipt', 'fatura'])) {
        score += 0.8;
        signals.push('phrase:hotel_receipt');
    }
    if (score > 0 && hasFilenameHint(ctx, ['makbuz', 'receipt', 'fatura'])) {
        score += 0.05;
        signals.push('filename:hotel_receipt');
    }
    return { kind: 'address_hotel_receipt', score: clamp01(score), signals };
}

function scoreHostIdentityCopy(ctx, mrz) {
    if (mrz.passportLine1 || hasAnyPhrase(ctx, ['pasaport', 'passport', 'ikamet izni', 'nufus kayit ornegi'])) {
        return { kind: 'host_identity_copy', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (mrz.idLine1) {
        score += 0.88;
        signals.push('mrz:tr_id');
    }
    if (hasAnyPhrase(ctx, [
        'turkiye cumhuriyeti kimlik karti', 'nufus cuzdani', 'republic of turkey identity card'
    ])) {
        score += 0.74;
        signals.push('title:tr_identity_card');
    }
    const idFields = countMatchingPhrases(ctx, ['t.c. kimlik no', 'kimlik no', 'seri no', 'anne adi', 'baba adi', 'dogum tarihi']);
    if (idFields >= 2 && hasAnyPhrase(ctx, ['kimlik karti', 'nufus cuzdani', 'identity card'])) {
        score += 0.16;
        signals.push('fields:identity_card');
    }
    if (score > 0 && hasFilenameHint(ctx, ['kimlik', 'identity', 'nufus_cuzdani'])) {
        score += 0.06;
        signals.push('filename:identity_card');
    }
    return { kind: 'host_identity_copy', score: clamp01(score), signals };
}

function scoreMinorFamilyEvidence(ctx) {
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'velayet karari', 'velayet belgesi', 'custody decision', 'custody order',
        'olum belgesi', 'vefat belgesi', 'death certificate', 'gaiplik karari', 'declaration of absence'
    ])) {
        score += 0.78;
        signals.push('title:minor_family_evidence');
    }
    if (hasAnyPhrase(ctx, ['aile mahkemesi', 'mahkeme karari', 'velayet', 'vefat', 'gaiplik', 'apostil', 'noter'])) {
        score += 0.14;
        signals.push('fields:minor_family');
    }
    if (score > 0 && hasFilenameHint(ctx, ['velayet', 'custody', 'vefat', 'death', 'gaiplik'])) {
        score += 0.06;
        signals.push('filename:minor_family_evidence');
    }
    return { kind: 'minor_family_evidence', score: clamp01(score), signals };
}

function scoreParentPermitCopy(ctx) {
    if (hasAnyPhrase(ctx, ['ikamet izni basvuru formu', '9207', 'vergi dairesi'])) {
        return { kind: 'parent_permit_copy', score: 0, signals: [] };
    }
    const signals = [];
    let score = 0;
    if (hasAnyPhrase(ctx, [
        'calisma izni belgesi', 'calisma izni karti', 'calisma izni muafiyet',
        'work permit card', 'work permit exemption', 'work permit'
    ])) {
        score += 0.76;
        signals.push('title:work_permit');
    }
    if (hasAnyPhrase(ctx, ['calisma ve sosyal guvenlik bakanligi', 'izin no', 'gecerlilik suresi', 'isveren'])) {
        score += 0.16;
        signals.push('fields:work_permit');
    }
    if (score > 0 && hasFilenameHint(ctx, ['calisma_izni', 'work_permit', 'parent_permit'])) {
        score += 0.06;
        signals.push('filename:parent_permit_copy');
    }
    return { kind: 'parent_permit_copy', score: clamp01(score), signals };
}

/**
 * Recognises the document kind from extracted text, optional MRZ text, page count, and filename hints.
 *
 * @param {object} [input]
 * @param {string} [input.text] Extracted text layer or OCR text.
 * @param {string} [input.fileName] Original file name (used only as a weak tie-breaker, never decisive alone).
 * @param {string} [input.mrzText] Optional dedicated MRZ text block.
 * @param {number} [input.pageCount] Optional page count.
 * @returns {{ kind: string|null, confidence: number, signals: string[] }}
 */
export function detectDocumentKind({ text = '', fileName = '', mrzText = '', pageCount } = {}) {
    const ctx = buildContext({ text, fileName, mrzText, pageCount });
    const nonSpaceLength = ctx.folded.replace(/\s+/g, '').length;
    if (nonSpaceLength < MIN_TEXT_CHARS) {
        return { kind: null, confidence: 0, signals: [] };
    }

    const mrz = detectMrzSignals(ctx);
    const residenceCertificates = scoreResidenceCertificates(ctx);

    const candidates = [
        scoreResidenceApplicationForm(ctx),
        scorePassport(ctx, mrz),
        scoreVisa(ctx, mrz),
        scoreResidenceCard(ctx),
        scoreStudentCertificate(ctx),
        scoreHealthInsurance(ctx),
        scoreResidencePermitFee(ctx),
        scoreUets(ctx),
        scoreAddressRentalContract(ctx),
        residenceCertificates.student,
        residenceCertificates.host,
        scoreHostPopulationRecord(ctx),
        scoreAddressUndertaking(ctx),
        scoreMinorConsent(ctx),
        scoreBirthCertificate(ctx),
        scoreHomeUtilityBill(ctx),
        scoreAddressTitleDeed(ctx),
        scoreAddressNumbering(ctx),
        scoreAddressDask(ctx),
        scoreAddressDormitory(ctx),
        scoreDormitoryTaxCertificate(ctx),
        scoreDormitorySignatureCircular(ctx),
        scoreAddressHotel(ctx),
        scoreAddressHotelReceipt(ctx),
        scoreHostIdentityCopy(ctx, mrz),
        scoreMinorFamilyEvidence(ctx),
        scoreParentPermitCopy(ctx)
    ].filter((entry) => entry.score > 0);

    if (candidates.length === 0) {
        return { kind: null, confidence: 0, signals: [] };
    }

    // The e-İkamet form embeds insurance, address and required-document sections that score as other kinds. Measured on
    // real uploads (2026-12-08) none of 38 text-layer forms was answered. Its title together with the Göç barcode
    // (GCGM) or the e-İkamet registration number is unique to the form, so that combination is decisive.
    const eIkametForm = candidates.find((candidate) => candidate.kind === 'residence_application_form');
    if (eIkametForm
        && eIkametForm.signals.includes('title:residence_application_form')
        && (eIkametForm.signals.includes('pattern:gcgm') || eIkametForm.signals.includes('pattern:application_number'))
        && eIkametForm.score >= DETECTION_CONFIDENCE_THRESHOLD) {
        return { kind: 'residence_application_form', confidence: eIkametForm.score, signals: [...eIkametForm.signals, 'decisive:e_ikamet_form'] };
    }

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    const runnerUp = candidates[1];

    // Enforce filename-hint safety cap: filename alone can add at most MAX_FILENAME_BONUS
    // and only non-filename signals can lift confidence above 0.25.
    const filenameSignals = best.signals.filter((s) => s.startsWith('filename:'));
    const hasContentSignal = best.signals.some((s) => !s.startsWith('filename:'));
    if (!hasContentSignal || (filenameSignals.length > 0 && best.score - MAX_FILENAME_BONUS < 0.25)) {
        return { kind: null, confidence: Math.min(0.2, best.score), signals: best.signals };
    }

    if (runnerUp && runnerUp.score >= DETECTION_CONFIDENCE_THRESHOLD && (best.score - runnerUp.score) < AMBIGUOUS_MARGIN) {
        return {
            kind: null,
            confidence: best.score,
            signals: [...best.signals, `ambiguous:${runnerUp.kind}`]
        };
    }

    if (best.score < DETECTION_CONFIDENCE_THRESHOLD) {
        return { kind: null, confidence: best.score, signals: best.signals };
    }

    return {
        kind: best.kind,
        confidence: best.score,
        signals: best.signals
    };
}

/**
 * Evaluates detector accuracy across a labelled sample set, returning per-code counts.
 *
 * @param {Array<{ expectedCode: string, text?: string, fileName?: string, mrzText?: string, pageCount?: number }>} samples
 * @returns {Object<string, { total: number, correct: number, wrong: number, unknown: number }>}
 */
export function evaluateDetector(samples) {
    if (!Array.isArray(samples)) {
        throw new TypeError('samples must be an array');
    }
    const report = {};
    for (const sample of samples) {
        if (!sample || typeof sample.expectedCode !== 'string' || !sample.expectedCode.trim()) {
            throw new TypeError('Each sample must include a non-empty expectedCode');
        }
        const expectedCode = sample.expectedCode;
        if (!Object.hasOwn(report, expectedCode)) {
            report[expectedCode] = { total: 0, correct: 0, wrong: 0, unknown: 0 };
        }
        const bucket = report[expectedCode];
        bucket.total += 1;
        const result = detectDocumentKind({
            text: sample.text,
            fileName: sample.fileName,
            mrzText: sample.mrzText,
            pageCount: sample.pageCount
        });
        if (result.kind === null) {
            bucket.unknown += 1;
        } else if (result.kind === expectedCode) {
            bucket.correct += 1;
        } else {
            bucket.wrong += 1;
        }
    }
    return report;
}
