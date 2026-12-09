import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapDocumentRequirementCodeForTypeSwitch } from '../src/server/domain/documentPolicy.js';
import {
    DETECTION_CONFIDENCE_THRESHOLD,
    RECOGNIZED_DOCUMENT_CODES,
    detectDocumentKind,
    evaluateDetector
} from '../src/shared/documentKindDetector.js';

const POSITIVE_SAMPLES = Object.freeze({
    residence_application_form: 'T.C. İÇİŞLERİ BAKANLIĞI GÖÇ İDARESİ BAŞKANLIĞI İKAMET İZNİ ÖĞRENCİ KAYIT FORMU Kayıt Numarası: 2026-01-1245580',
    passport: 'P<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001012F3001015<<<<<<<<<<<<<<04',
    visa: 'REPUBLIC OF TÜRKİYE ELECTRONIC VISA E-VISA Number of Entries: Single Duration of Stay: 90 Days Valid From: 01.09.2026',
    residence_card: 'TÜRKİYE CUMHURİYETİ İKAMET İZNİ BELGESİ Yabancı Kimlik No: 99123456789 İzin Türü: Öğrenci Kart Seri: A12B',
    student_certificate: 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Öğrencilik Durumu: Aktif 2026-2027',
    health_insurance: 'YABANCILAR İÇİN ÖZEL SAĞLIK SİGORTASI POLİÇESİ 06/06/2014 tarih ve 9 sayılı Genelge Poliçe No: 123456 Yatarak Tedavi',
    residence_permit_fee: 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI 9207-İKM.TEZDEF.B Toplam Ödenen 1.234,00 TL dijital.gib.gov.tr',
    uets: 'PTT ULUSAL ELEKTRONİK TEBLİGAT SİSTEMİ UETS HESAP BİLGİLERİ E-tebligat Adresi: 15849-42117-84830',
    address_rental_contract: 'MESKEN KİRA SÖZLEŞMESİ Kiraya Veren: Ali Demir Kiracı: Ayşe Yılmaz Aylık Kira Bedeli: 15.000 TL Noter Onaylı',
    address_residence_certificate: 'NÜFUS VE VATANDAŞLIK İŞLERİ GENEL MÜDÜRLÜĞÜ YERLEŞİM YERİ VE DİĞER ADRES BELGESİ e-Devlet Kapısı turkiye.gov.tr',
    host_residence_certificate: 'TAAHHÜT VERENİN YERLEŞİM YERİ VE DİĞER ADRES BELGESİ Nüfus ve Vatandaşlık İşleri Genel Müdürlüğü e-Devlet Kapısı',
    host_population_record: 'VUKUATLI NÜFUS KAYIT ÖRNEĞİ Nüfus ve Vatandaşlık İşleri Genel Müdürlüğü Aile Sıra No: 12 Cilt No: 4 Medeni Hali: Evli',
    address_undertaking: 'TÜRKİYE CUMHURİYETİ BEYOĞLU 5. NOTERLİĞİ MİSAFİR TAAHHÜTNAMESİ Adresimde misafir edeceğimi taahhüt ederim.',
    home_utility_bill: 'İGDAŞ DOĞAL GAZ FATURASI Abone No: 400123456 Tesisat No: 98765 Son Ödeme Tarihi: 20.11.2026 Tüketim Bedeli 850 TL m3',
    address_title_deed: 'TAPU VE KADASTRO GENEL MÜDÜRLÜĞÜ TAPU SENEDİ Ada No: 120 Parsel No: 14 Bağımsız Bölüm: 5 Malik: Mehmet Kaya',
    address_numbering: 'ZEYTİNBURNU BELEDİYE BAŞKANLIĞI İmar ve Şehircilik Müdürlüğü NUMARATAJ BELGESİ Dış Kapı No: 10 UAVT: 123456',
    address_dask: 'DOĞAL AFET SİGORTALARI KURUMU ZORUNLU DEPREM SİGORTASI POLİÇESİ DASK Poliçe No: 987654 UAVT: 112233',
    address_dormitory: 'ÖZEL İSTANBUL YÜKSEKÖĞRENİM ÖĞRENCİ YURDU YURTTA KALIŞ BELGESİ Öğrencimiz yurdumuzda kalmaktadır. Yurt Müdürlüğü',
    dormitory_tax_certificate: 'GELİR İDARESİ BAŞKANLIĞI VERGİ LEVHASI Vergi Dairesi: Zeytinburnu Faaliyet Kodu: 559001 Takvim Yılı: 2026',
    dormitory_signature_circular: 'İSTANBUL 12. NOTERLİĞİ İMZA SİRKÜLERİ Ticaret Sicil Temsil ve İlzam Münferiden İmzaya Yetkili',
    address_hotel: 'OTEL REZERVASYON ONAYI KONAKLAMA BELGESİ Grand Hotel Check-in: 01.10.2026 Check-out: 01.06.2027 Guest Name: Ali Veli',
    address_hotel_receipt: 'GRAND İSTANBUL HOTEL KONAKLAMA ÖDEME MAKBUZU Accommodation Payment Receipt 15.000 TL',
    minor_consent: 'NOTER ONAYLI VELİ MUVAFAKATNAMESİ 18 yaşından küçük çocuğumun Türkiye\'de ikamet etmesine muvafakat ederim. Veli imzası.',
    birth_certificate_under18: 'ULUSLARARASI DOĞUM KAYIT ÖRNEĞİ FORMÜL A Doğum Belgesi Anne Adı: Fatma Baba Adı: Hasan Doğum Yeri: Bakü',
    host_identity_copy: 'TÜRKİYE CUMHURİYETİ KİMLİK KARTI T.C. Kimlik No: 12345678901 Seri No: A12B34567 Anne Adı: Ayşe Baba Adı: Ali',
    minor_family_evidence: 'İSTANBUL AİLE MAHKEMESİ VELAYET KARARI Mahkeme Kararı ile velayet anneye verilmiştir. Apostil şerhi.',
    parent_permit_copy: 'T.C. ÇALIŞMA VE SOSYAL GÜVENLİK BAKANLIĞI ÇALIŞMA İZNİ BELGESİ İzin No: 2026-9988 Geçerlilik Süresi: 01.10.2027'
});

test('exports threshold and only recognised codes that exist in the repository document policy list', () => {
    assert.equal(DETECTION_CONFIDENCE_THRESHOLD, 0.8);
    assert.equal(Object.isFrozen(RECOGNIZED_DOCUMENT_CODES), true);
    assert.ok(RECOGNIZED_DOCUMENT_CODES.length > 0);
    for (const code of RECOGNIZED_DOCUMENT_CODES) {
        assert.equal(mapDocumentRequirementCodeForTypeSwitch(code), code, `${code} must exist in documentPolicy`);
        assert.ok(Object.hasOwn(POSITIVE_SAMPLES, code), `missing synthetic positive test sample for ${code}`);
    }
});

test('recognises every supported document code from realistic synthetic text and rejects unrelated text', () => {
    const unrelated = 'Merhaba, bu sadece sıradan bir açıklama metnidir ve herhangi bir resmi evrak başlığı taşımamaktadır.';
    assert.equal(detectDocumentKind({ text: unrelated }).kind, null);

    for (const [code, text] of Object.entries(POSITIVE_SAMPLES)) {
        const detected = detectDocumentKind({ text });
        assert.equal(detected.kind, code, `expected ${code}, got ${detected.kind} (confidence=${detected.confidence}, signals=${detected.signals.join(',')})`);
        assert.ok(detected.confidence >= DETECTION_CONFIDENCE_THRESHOLD, `${code} confidence ${detected.confidence}`);
        assert.ok(detected.signals.length > 0, `${code} should include signals`);
    }
});

test('handles English variants and OCR-noisy Turkish texts accurately', () => {
    const cases = [
        ['residence_application_form', 'RESIDENCE PERMIT APPLICATION FORM Presidency of Migration Management Registration Number: 2026-09-123456'],
        ['residence_application_form', 'lKAMET iZNi OGRENCi KAYIT F0RMU G0C iDARESi Kayit Numarasi: 2026-01-1245580'],
        ['student_certificate', 'lstanbuI T0pkapl Üniverstesi ögrenci beIgesi 2026-2027'],
        ['student_certificate', 'ISTANBUL TOPKAPI UNIVERSITY Student Certificate Active Student 2026-2027'],
        ['health_insurance', 'Foreigners Health Insurance Policy No: 998877 Coverage for residence permit'],
        ['health_insurance', 'YABANCILAR SAGLIK SiG0RTASI P0LiCESi 9 sayili genelge Police No: 554433'],
        ['residence_permit_fee', 'INTERNET TAX OFFICE PAYMENT RECEIPT 9207-IKM.TEZDEF.B Total Paid 1.234,00 TL dijital.gib.gov.tr'],
        ['address_rental_contract', 'RESIDENTIAL LEASE AGREEMENT Rental Contract Landlord and Tenant Monthly Rent 20.000 TL'],
        ['address_residence_certificate', 'YERLESiM YERi VE DiGER ADRES BELGESi Nufus ve Vatandaslik Isleri turkiye.gov.tr'],
        ['uets', 'ULUSAL ELEKTR0NiK TEBLiGAT SiSTEMi UETS HESAP BiLGiLERi PTT'],
        ['birth_certificate_under18', 'INTERNATIONAL EXTRACT OF BIRTH CERTIFICATE Mother: Fatima Father: Hasan Date of Birth: 01.05.2012']
    ];
    for (const [expectedCode, text] of cases) {
        const detected = detectDocumentKind({ text });
        assert.equal(detected.kind, expectedCode, text);
        assert.ok(detected.confidence >= DETECTION_CONFIDENCE_THRESHOLD, text);
    }
});

test('detects passports via TD3 MRZ, dedicated mrzText, or PASSPORT + MRZ tokens; handles visa pages correctly', () => {
    const td3 = detectDocumentKind({
        text: 'PASSPORT',
        mrzText: 'P<TURKAYA<<MEHMET<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU987654321TUR9802034M3102031<<<<<<<<<<<<<<08'
    });
    assert.equal(td3.kind, 'passport');
    assert.ok(td3.confidence >= 0.95);

    const pasaportWithMrzTokens = detectDocumentKind({
        text: 'TÜRKİYE CUMHURİYETİ PASAPORT PASSPORT Surname Soyadı Given Name Adı P<TURKAYA<<MEHMET'
    });
    assert.equal(pasaportWithMrzTokens.kind, 'passport');

    // Real uploads (measured 2026-12-08) showed dorm letters, undertakings and insurance policies with the word
    // "pasaport" and bio fields; without a machine-readable line the detector must not answer "passport".
    const bioFieldsWithoutMrz = detectDocumentKind({
        text: 'PASSPORT PASAPORT Surname Soyadı: YILMAZ Given Name Adı: AYSE Nationality Uyruğu: SYR Date of Expiry Geçerlilik Tarihi: 2030'
    });
    assert.equal(bioFieldsWithoutMrz.kind, null);
    const dormLetterWithPassportNo = detectDocumentKind({
        text: 'YURT KONAKLAMA YAZISI Öğrencimiz Adı Soyadı: AYŞE YILMAZ Pasaport No: U1234567 Uyruğu: Türkmenistan Doğum Tarihi: 01.01.2004'
    });
    assert.notEqual(dormLetterWithPassportNo.kind, 'passport');

    // Multi-page PDF containing both passport bio page and visa page must stay 'passport'
    const passportPlusVisa = detectDocumentKind({
        text: 'P<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001012F3001015<<<<<<<<<<<<<<04\n--- PAGE 2 ---\nREPUBLIC OF TÜRKİYE ELECTRONIC VISA E-VISA Number of Entries: Single Duration of Stay: 90 Days',
        pageCount: 2
    });
    assert.equal(passportPlusVisa.kind, 'passport');

    // Standalone visa page returns 'visa'
    const visaMrz = detectDocumentKind({
        text: 'V<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\n1234567890TUR0001012F2701015<<<<<<<<<<<<<<02',
        pageCount: 1
    });
    assert.equal(visaMrz.kind, 'visa');

    const visaWithPassportField = detectDocumentKind({
        text: 'VISA\nPassport No: U12345678\nV<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\n1234567890TUR0001012F2701015<<<<<<<<<<<<<<02',
        pageCount: 1
    });
    assert.equal(visaWithPassportField.kind, 'visa');

    // Turkish citizen ID card MRZ returns 'host_identity_copy', not 'passport'
    const trIdMrz = detectDocumentKind({
        text: 'TÜRKİYE CUMHURİYETİ KİMLİK KARTI\nI<TUR1234567890<<<<<<<<<<<<<<<\n8001012M3001015TUR<<<<<<<<<<<4'
    });
    assert.equal(trIdMrz.kind, 'host_identity_copy');
});

test('confusable pairs never misclassify into the wrong slot', () => {
    // 1. Generic receipts vs residence permit fee receipt
    const storeReceipt = detectDocumentKind({
        text: 'SÜPERMARKET ÖDEME ALINDISI Kredi Kartı Tahsilat Toplam Ödenen 450,00 TL Teşekkür Ederiz'
    });
    assert.equal(storeReceipt.kind, null);

    const tuitionReceipt = detectDocumentKind({
        text: 'İSTANBUL TOPKAPI ÜNİVERSİTESİ ÖĞRENİM ÜCRETİ ÖDEME DEKONTU Toplam Ödenen 45.000,00 TL'
    });
    assert.equal(tuitionReceipt.kind, null);

    const mtvTaxReceipt = detectDocumentKind({
        text: 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI Motorlu Taşıtlar Vergisi Toplam Ödenen 3.200,00 TL dijital.gib.gov.tr'
    });
    assert.equal(mtvTaxReceipt.kind, null);

    // Unpaid tahakkuk fişi for residence permit IS classified as residence_permit_fee (so rules flag fee_unpaid_assessment)
    const unpaidResidenceTahakkuk = detectDocumentKind({
        text: 'VERGİ DAİRESİ TAHAKKUK FİŞİ Harç tutarı 1.234,00 TL Ödeme süresi 30 gün'
    });
    assert.equal(unpaidResidenceTahakkuk.kind, 'residence_permit_fee');

    // 2. e-İkamet form fee page (mentions harç and vergi dairesi inside the form) stays residence_application_form
    const eIkametFormFeePage = detectDocumentKind({
        text: 'T.C. GÖÇ İDARESİ BAŞKANLIĞI İKAMET İZNİ BAŞVURU FORMU Kayıt Numarası: 2026-11-123456 Harç Tutarı: 1.234 TL Vergi Dairesi Ödeme Bilgisi'
    });
    assert.equal(eIkametFormFeePage.kind, 'residence_application_form');

    // 3. DASK vs Health Insurance
    const dask = detectDocumentKind({
        text: 'ZORUNLU DEPREM SİGORTASI POLİÇESİ DOĞAL AFET SİGORTALARI KURUMU DASK Poliçe No: 555666'
    });
    assert.equal(dask.kind, 'address_dask');

    // 4. Transcript vs Student Certificate
    const transcript = detectDocumentKind({
        text: 'NOT DÖKÜM BELGESİ (TRANSKRİPT) İstanbul Topkapı Üniversitesi 2025-2026 Güz Yarıyılı Dersleri GNO: 3.20'
    });
    assert.equal(transcript.kind, null);

    // 5. Generic e-Devlet header without a document title returns null
    const genericEDevlet = detectDocumentKind({
        text: 'e-Devlet Kapısı turkiye.gov.tr Barkodlu Belge Doğrulama T.C. Kimlik Numarası: 12345678901'
    });
    assert.equal(genericEDevlet.kind, null);

    // 6. Undertaking vs Minor Consent (both notarized)
    const undertaking = detectDocumentKind({
        text: 'BEYOĞLU 3. NOTERLİĞİ TAAHHÜTNAME Evimde misafir edeceğimi, bakım ve geçimini sağlayacağımı taahhüt ederim.'
    });
    assert.equal(undertaking.kind, 'address_undertaking');

    const consent = detectDocumentKind({
        text: 'NOTERLİĞİ VELİ MUVAFAKATNAMESİ 18 yaşından küçük oğlumun Türkiye\'de öğrenim görmesine ve ikametine muvafakat ederim.'
    });
    assert.equal(consent.kind, 'minor_consent');

    // 7. Ambiguous mixed text carrying two full document titles returns null rather than guessing
    const mixed = detectDocumentKind({
        text: `${POSITIVE_SAMPLES.student_certificate}\n${POSITIVE_SAMPLES.address_rental_contract}`
    });
    assert.equal(mixed.kind, null);
});

test('filename hints never decide alone and threshold suppresses low-confidence guesses', () => {
    const filenameOnlyCases = [
        ['', 'passport.pdf'],
        ['   ', 'ogrenci_belgesi.pdf'],
        ['Kısa', 'ikamet_izni_basvuru_formu.pdf'],
        ['e-Devlet Kapısı turkiye.gov.tr Barkodlu Belge Doğrulama', 'ogrenci_belgesi.pdf'],
        ['Ödeme makbuzu 500 TL', 'harc_makbuzu.pdf']
    ];
    for (const [text, fileName] of filenameOnlyCases) {
        const result = detectDocumentKind({ text, fileName });
        assert.equal(result.kind, null, `${fileName} should not decide without strong text`);
        assert.ok(result.confidence < DETECTION_CONFIDENCE_THRESHOLD);
    }
});

test('evaluateDetector computes per-code total, correct, wrong, and unknown counts', () => {
    assert.throws(() => evaluateDetector(null), TypeError);
    assert.throws(() => evaluateDetector([{}]), TypeError);

    const report = evaluateDetector([
        { expectedCode: 'student_certificate', text: POSITIVE_SAMPLES.student_certificate, fileName: 'a.pdf' },
        { expectedCode: 'student_certificate', text: POSITIVE_SAMPLES.address_rental_contract, fileName: 'wrong.pdf' },
        { expectedCode: 'student_certificate', text: 'Okunamayan kısa metin', fileName: 'student_certificate.pdf' },
        { expectedCode: 'passport', text: POSITIVE_SAMPLES.passport, fileName: 'p.pdf' }
    ]);

    assert.deepEqual(report, {
        student_certificate: { total: 3, correct: 1, wrong: 1, unknown: 1 },
        passport: { total: 1, correct: 1, wrong: 0, unknown: 0 }
    });
});

test('an e-İkamet form with its health-insurance section is the form, not health insurance (measured on real forms)', () => {
    const form = detectDocumentKind({
        text: 'T.C. İÇİŞLERİ BAKANLIĞI GÖÇ İDARESİ BAŞKANLIĞI İKAMET İZNİ BAŞVURU FORMU Kayıt Numarası 2026-04-0644400 '
            + 'GCGM03-92026041234567 Talep Edilen İkamet İzni Öğrenci İkamet İzni Uzatma Başvurusu '
            + 'Sağlık Sigortası Bilgileri Yabancılar Sağlık Sigortası Poliçe No 123456 Sigorta Şirketi Örnek Sigorta '
            + '9 sayılı genelge kapsamında'
    });
    assert.equal(form.kind, 'residence_application_form');
    assert.ok(form.confidence >= DETECTION_CONFIDENCE_THRESHOLD);
});

test('an e-İkamet form listing address and other required documents is still the form (title + GCGM is decisive)', () => {
    const form = detectDocumentKind({
        text: 'GÖÇ İDARESİ BAŞKANLIĞI İKAMET İZNİ BAŞVURU FORMU GCGM03-92026041234567 Kayıt Numarası 2026-04-0644400 '
            + 'İstenen belgeler: Öğrenci Belgesi, Yerleşim Yeri ve Diğer Adres Belgesi (e-Devlet, Nüfus ve Vatandaşlık İşleri), '
            + 'Kira Sözleşmesi (noter onaylı, kiraya veren ve kiracı), Elektrik Faturası, Ulusal Elektronik Tebligat Sistemi adresi, '
            + 'Yabancılar Sağlık Sigortası poliçesi'
    });
    assert.equal(form.kind, 'residence_application_form');
    // Without the form title, the same address wording is not turned into a form.
    const certificate = detectDocumentKind({
        text: 'YERLEŞİM YERİ VE DİĞER ADRES BELGESİ Nüfus ve Vatandaşlık İşleri Genel Müdürlüğü e-Devlet barkodlu belge'
    });
    assert.equal(certificate.kind, 'address_residence_certificate');
});

test('an insurer cover page "Sağlık Sigortası Poliçeleri Listesi" with a YSS policy number is health insurance', () => {
    const cover = detectDocumentKind({
        text: 'SAĞLIK SİGORTASI POLİÇELERİ LİSTESİ YSS Poliçe No: 000000000000 THH Poliçe No: 000000000001 '
            + 'Başlangıç Tarihi Bitiş Tarihi Sigorta Süresi 365 Gün SİGORTALI ADI SOYADI UYRUK YKN/Pasaport'
    });
    assert.equal(cover.kind, 'health_insurance');
    assert.equal(detectDocumentKind({ text: 'YABANCILARA ÖZEL SAĞLIK SİGORTASI POLİÇESİ Poliçe No 1' }).kind, 'health_insurance');
});
