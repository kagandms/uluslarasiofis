import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';

/**
 * Synthetic e-İkamet student form. Every person, number, code and address is made up; the layout follows
 * design/residence-form-example/*.png. Coordinates below are pixels of those images (1240x1754), converted to
 * A4 points, so a cell can be compared with the picture directly.
 */
const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const PX = PAGE_WIDTH / 1240;
const FONT_SIZE = 7;
const LINE_HEIGHT = 8.4;
const BARCODE = 'GCGM03-12345678901234';

export const SYNTHETIC_FINGERPRINT_CODE = 'GI3401PC012345678';

/** Wording of the "Başvuru Türü" box for each application type of the portal. */
export const SYNTHETIC_APPLICATION_TYPES = Object.freeze({
    initial: 'İlk Başvuru',
    renewal: 'Uzatma Başvurusu',
    transition: 'Geçiş Başvurusu'
});

/** Text of every value box. An empty string leaves the box empty; "\n" starts a second line in the box. */
export const SYNTHETIC_FORM_VALUES = Object.freeze({
    registrationDate: '20.12.2026',
    registrationNumber: '2026-33-1234567',
    applicationType: SYNTHETIC_APPLICATION_TYPES.initial,
    appointmentPlace: 'CEVİZLİBAĞ GRUP\nBAŞKANLIĞI',
    permitType: 'ÖĞRENCİ',
    appointmentDate: 'Üniversitenize başvurabilirsiniz.',
    purposeOfStay: 'Lisans (4 yıl)',
    requestedStart: '21 / 12 / 2026',
    requestedEnd: '21 / 12 / 2028',
    foreignNationalId: '',
    surname: 'ÖRNEK',
    firstName: 'AYLİN',
    previousSurname: '',
    fatherName: 'MURAT',
    motherName: 'LEYLA',
    foreignerId: '',
    fingerprintCode: SYNTHETIC_FINGERPRINT_CODE,
    biometricPhoto: '',
    nationality: 'Kazakistan',
    otherNationality: '',
    birthNationality: 'Kazakistan',
    birthPlace: '',
    birthCountry: 'Kazakistan',
    gender: 'Kadın',
    maritalStatus: 'Bekar',
    birthDate: '15 / 3 / 2004',
    uetsAddress: '',
    documentType: 'Umuma Mahsus Pasaport',
    documentDates: '10.6.2023 / 9.6.2033',
    passportNumber: 'N12345678',
    issuingAuthority: 'Kazakistan / ÖRNEK MAKAM',
    officeAddress: 'CEVİZLİBAĞ GRUP BAŞKANLIĞI',
    officePhone: '-',
    officeFax: '-',
    officeEmail: '-',
    abroadAddress: '',
    abroadPostalCode: '',
    abroadCity: '',
    abroadCountry: '',
    abroadPhone1: '',
    abroadPhone2: '',
    abroadEmail: '',
    turkeyAddress: 'İSTANBUL, ZEYTİNBURNU, ÖRNEK MAH.',
    movingDate: '19.12.2026',
    turkeyPhone1: '5000000001',
    turkeyPhone2: '',
    turkeyEmail: 'ornek.ogrenci@example.com',
    educationLevel: 'Lisans ve dengi',
    educationStart: '20.12.2026',
    schoolName: 'İSTANBUL TOPKAPI ÜNİVERSİTESİ',
    department: '',
    studentNumber: '27012345678',
    schoolCity: 'İstanbul',
    schoolPostalCode: '',
    schoolType: 'Vakıf',
    educationEnd: '20.12.2030',
    faculty: '',
    schoolYear: '1. Sınıf',
    schoolCountry: 'Türkiye',
    schoolPhone1: '',
    schoolPhone2: '',
    schoolAddress: 'ÖRNEK MAH. DENEME CAD. NO: 10 ZEYTİNBURNU / İSTANBUL',
    explanation: '',
    incomeStatus: 'NAÜ veya 2 katına kadar',
    monthlyIncome: '30000',
    incomeSource: 'AILEDEN',
    occupation: 'Öğrenci',
    insuranceType: 'SGK-Genel Sağlık Sigortası',
    insuranceValidity: '',
    insuranceCompany: 'SGK',
    policyNumber: ''
});

// Adobe Helvetica advance widths for codes 32..126.
const REGULAR_WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667,
    556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500,
    556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
    260, 334, 584];
const BOLD_WIDTHS = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722,
    611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556,
    611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389,
    280, 389, 584];
// The standard Helvetica encodings have no slot for these letters, so the font dictionary adds them by glyph name.
const TURKISH_GLYPHS = [['ğ', 'gbreve'], ['Ğ', 'Gbreve'], ['İ', 'Idotaccent'], ['ı', 'dotlessi'], ['ş', 'scedilla'], ['Ş', 'Scedilla'], ['’', 'quoteright']];
const FIRST_TURKISH_CODE = 128;

function encodeCharacter(character) {
    const index = TURKISH_GLYPHS.findIndex(([letter]) => letter === character);
    if (index >= 0) return FIRST_TURKISH_CODE + index;
    const code = character.codePointAt(0);
    if (code > 255) throw new Error('Synthetic form font has no glyph for this character.');
    return code;
}

function characterWidth(character, bold) {
    if (character === 'ı') return 278;
    const base = character === '’' ? "'" : character.normalize('NFD')[0];
    return (bold ? BOLD_WIDTHS : REGULAR_WIDTHS)[base.codePointAt(0) - 32] ?? 556;
}

function textWidth(text, size, bold) {
    return [...text].reduce((sum, character) => sum + characterWidth(character, bold), 0) * size / 1000;
}

function createCanvas() {
    const runs = [];
    const lines = [];
    /** Draws one run per word, like the real form, and returns the x position after the last word. */
    function text(value, xPx, centerPx, { font = 'regular', size = FONT_SIZE, color, dy = 0 } = {}) {
        const bold = font === 'bold';
        let x = xPx * PX;
        const y = PAGE_HEIGHT - centerPx * PX - 2.4 + dy;
        for (const word of value.split(' ')) {
            const width = textWidth(word, size, bold);
            if (word) runs.push({ str: word, x, y, width, height: size, font, color });
            x += width + characterWidth(' ', bold) * size / 1000;
        }
        return x / PX;
    }
    function box(left, top, right, bottom) {
        lines.push([left * PX, PAGE_HEIGHT - bottom * PX, (right - left) * PX, (bottom - top) * PX]);
    }
    function value(content, xPx, centerPx) {
        const rows = content.split('\n');
        rows.forEach((row, index) => text(row, xPx, centerPx, { dy: ((rows.length - 1) / 2 - index) * LINE_HEIGHT }));
    }
    return { runs, lines, text, box, value };
}

function drawHeading(canvas, titleTr, titleEn, centerPx, left = 64, right = 1196) {
    canvas.box(left, centerPx - 11, right, centerPx + 11);
    const end = canvas.text(titleTr, left + 3, centerPx, { font: 'bold' });
    canvas.text(titleEn, end + 6, centerPx, { font: 'italic' });
}

/** Rows: [trPx, enPx, [labelTr, labelEn, valueKey] | null, [labelTr, labelEn, valueKey] | null]. */
function drawTable(canvas, values, [labelLeft, valueLeft, labelRight, valueRight, end], rows) {
    for (const [trPx, enPx, left, right] of rows) {
        const middle = (trPx + enPx) / 2;
        const half = (enPx - trPx) / 2 + 9.5;
        for (const [cell, labelX, valueX, nextX] of [[left, labelLeft, valueLeft, labelRight], [right, labelRight, valueRight, end]]) {
            if (!cell) continue;
            canvas.box(labelX - 3, middle - half, valueX - 3, middle + half);
            canvas.box(valueX - 3, middle - half, nextX - 3, middle + half);
            const [labelTr, labelEn, key] = cell;
            if (labelTr) canvas.text(labelTr, labelX, trPx, { font: 'bold' });
            if (labelEn) canvas.text(labelEn, labelX, enPx, { font: 'italic' });
            canvas.value(values[key] || '', valueX, middle);
        }
    }
}

function drawPageFrame(canvas, pageLabel, printDate) {
    canvas.text('GÖÇ İDARESİ BAŞKANLIĞI', 170, 85, { font: 'bold', size: 9 });
    canvas.text('ÖRNEK', 170, 115, { font: 'bold', size: 14, color: '0.75 0.45 0.5' });
    for (let index = 0; index < 90; index += 1) {
        if ((index * 7919) % 11 < 6) canvas.box(622 + index * 5, 35, 624 + index * 5, 80);
    }
    canvas.text(BARCODE, 738, 99, { size: 8.5 });
    canvas.text('İKAMET İZNİ ÖĞRENCİ KAYIT FORMU', 567, 122, { font: 'bold', size: 9 });
    canvas.text('Declaration for Student Residence Permit Registration Form', 488, 145, { font: 'italic', size: 9 });
    canvas.text('İŞBU BELGE PASAPORT YA DA PASAPORT YERİNE GEÇEN SEYAHAT BELGESİ OLMAKSIZIN TEK BAŞINA KULLANILAMAZ', 170, 178, { font: 'bold' });
    canvas.text(`Bu belgenin doğruluğu https://www.turkiye.gov.tr/belge-dogrulama adresinden Barkod: ${BARCODE}`, 79, 1575);
    canvas.text('Referans No: 12345678 ile kontrol edilebilir.', 79, 1597);
    canvas.text(`${printDate} 10:30:00`, 70, 1710);
    canvas.text(`${pageLabel} / 4`, 537, 1710);
    canvas.text('GöçNet Sürüm No : 2026/04', 871, 1710);
}

function drawFirstPage(canvas, values, handwrittenCode) {
    const top = [
        [229, 246, 'Kayıt Tarihi', '(Date of Registration)', 'registrationDate', 'Kayıt Numarası (Registration', 'Number)', 'registrationNumber'],
        [284, 284, 'Başvuru Türü (Type of Application)', '', 'applicationType', 'Randevu Yeri (Place of', 'Appointment)', 'appointmentPlace'],
        [332, 349, 'Başvurulan İkamet İzni Türü', '(Applied Residence Permit Type)', 'permitType', 'Randevu Tarihi (Date of', 'Appointment)', 'appointmentDate'],
        [398, 398, 'Kalış Nedeni (Purpose of Stay)', '', 'purposeOfStay'],
        [450, 467, 'Talep Edilen İzin Başlangıç Tarihi', '(Requested Start Date)', 'requestedStart', 'Talep Edilen Bitiş Tarihi', '(Requested End Date)', 'requestedEnd']
    ];
    const edges = [212, 258, 305, 371, 422, 491];
    top.forEach(([trPx, enPx, labelTr, labelEn, key, rightTr, rightEn, rightKey], index) => {
        const cells = rightTr ? [[62, 310], [310, 529], [529, 741], [741, 970]] : [[62, 310], [310, 970]];
        for (const [from, to] of cells) canvas.box(from, edges[index], to, edges[index + 1]);
        const valuePx = (trPx + enPx) / 2 - 3;
        canvas.text(labelTr, 66, trPx, { font: 'bold', size: 6.6 });
        if (labelEn) canvas.text(labelEn, 66, enPx, { font: 'italic' });
        canvas.value(values[key], 314, valuePx);
        if (!rightTr) return;
        canvas.text(rightTr, 533, rightEn ? Math.min(trPx, valuePx - 6) : trPx, { font: 'bold', size: 6.6 });
        if (rightEn) canvas.text(rightEn, 533, Math.max(enPx, valuePx + 11), { font: 'italic' });
        canvas.value(values[rightKey], 745, valuePx);
    });
    canvas.text('Fotoğrafınız', 1038, 232);
    if (handwrittenCode) canvas.text(handwrittenCode, 560, 398, { font: 'handwriting', size: 13, color: '0.1 0.2 0.75' });

    drawHeading(canvas, 'KİŞİ BİLGİLERİ', '( Personal Information )', 506);
    drawTable(canvas, values, [67, 244, 631, 807, 1197], [
        [526, 546, ['Uyruk Kimlik No', 'Foreign ID Number', 'foreignNationalId'], ['Uyruğu', 'Nationality', 'nationality']],
        [567, 587, ['Soyadı', 'Surname', 'surname'], ['Diğer Uyruğu', 'Other Citizenship', 'otherNationality']],
        [607, 627, ['Adı', 'Name', 'firstName'], ['Doğumdaki Uyruğu', 'Nationality in Born', 'birthNationality']],
        [647, 668, ['Önceki Soyadı', 'Previous Surname', 'previousSurname'], ['Doğum Yeri', 'Place of Birth', 'birthPlace']],
        [688, 708, ['Baba Adı', "Father's Name", 'fatherName'], ['Doğum Yeri Ülkesi', 'Born Country', 'birthCountry']],
        [728, 749, ['Anne Adı', "Mother's Name", 'motherName'], ['Cinsiyeti', 'Gender', 'gender']],
        [769, 789, ['Yabancı Kimlik No', 'Foreigner ID Number', 'foreignerId'], ['Medeni Hali', 'Marital Status', 'maritalStatus']],
        [809, 829, ['', '', 'fingerprintCode'], ['Doğum Tarihi', 'Date of Birth', 'birthDate']]
    ]);
    drawTable(canvas, values, [67, 480, 631, 807, 1197], [
        [848, 865, ['Biyometrik Fotoğraf Özelliklerini Sağlayamıyorum', '(I Do Not Meet Biometric Photo Specifications)', 'biometricPhoto'], ['UETS Adresi', 'UETS Address', 'uetsAddress']]
    ]);
    drawHeading(canvas, 'SEYAHAT BELGESİ BİLGİLERİ', '( Travel Document Information )', 892);
    drawTable(canvas, values, [67, 370, 673, 881, 1197], [
        [912, 931, ['Belge Türü', 'Type of Document', 'documentType'], ['Belge No', 'Number of Document', 'passportNumber']],
        [950, 970, ['Düzenleme Tarihi / Geçerlilik Tarihi', 'Date of Issue / Date of Validity', 'documentDates'], ['Veren Ülke / Makam', 'Granting Country / Authority', 'issuingAuthority']]
    ]);
    drawHeading(canvas, 'HARÇ BİLGİLERİ', '( Fees Information )', 994);
    canvas.text('Harç Bedeli (Fee Amount)', 67, 1017);
    canvas.text('0.00 TL', 330, 1015);
    drawHeading(canvas, 'TAHAKKUK ÖDEME BİLGİLERİ', '(Accrue Payment Informations)', 1064);
    canvas.text('Tahakkuk No (Accrue No)', 67, 1090);
    canvas.text('202601012345678', 395, 1090);
    drawHeading(canvas, 'RANDEVU YERİ İLETİŞİM BİLGİLERİ', '( Contact Informations of Place of Appointment)', 1142);
    for (const [label, key, centerPx] of [['Adres (Address)', 'officeAddress', 1165], ['Telefon Numarası (Phone Number)', 'officePhone', 1188], ['E-Posta (E-Mail)', 'officeEmail', 1213]]) {
        canvas.text(label, 67, centerPx, { font: 'bold' });
        canvas.text(values[key], 329, centerPx);
    }
    drawHeading(canvas, 'HUKUKİ SORUMLULUK', '(Civil Liability)', 1236);
    canvas.text('Yukarıda beyan ettiğim bilgilerin doğruluğunu kabul ederim. I hereby confirm the information mentioned above.', 67, 1265);
    drawHeading(canvas, 'FORMA İLİŞKİN AÇIKLAMALAR', '( Information about the Application Form)', 1361);
    canvas.text('1. Bu form, hamilinin ikamet izni başvurusu yaptığına delil oluşturur ve başkaları tarafından kullanılamaz.', 69, 1390);
    canvas.text('İmza', 1055, 1511);
}

function drawSecondPage(canvas, values) {
    drawHeading(canvas, 'DAİMİ ADRESİ VE İLETİŞİM BİLGİLERİ', '(Permanent Address and Contact Information)', 220);
    drawTable(canvas, values, [68, 246, 634, 811, 1199], [
        [244, 267, ['Açık Adres', 'Full Address', 'abroadAddress'], ['Telefon 1', 'Phone 1', 'abroadPhone1']],
        [291, 315, ['Posta Kodu', 'Postal Code', 'abroadPostalCode'], ['Telefon 2', 'Phone 2', 'abroadPhone2']],
        [338, 362, ['Şehir', 'City', 'abroadCity'], ['E Posta', 'E-mail', 'abroadEmail']],
        [386, 409, ['Ülke', 'Country', 'abroadCountry'], null]
    ]);
    drawHeading(canvas, "TÜRKİYE'DE KALACAĞI ANA ADRES VE İLETİŞİM BİLGİLERİ", '( Information on Main Address/Contact in Turkey )', 439);
    drawTable(canvas, values, [68, 246, 634, 811, 1199], [
        [464, 487, null, ['Telefon 1', 'Phone 1', 'turkeyPhone1']],
        [511, 534, null, ['Telefon 2', 'Phone 1', 'turkeyPhone2']],
        [555, 578, ['Taşınma Tarihi', 'Moving Date', 'movingDate'], ['E Posta', 'E-mail', 'turkeyEmail']]
    ]);
    canvas.box(65, 452, 243, 546);
    canvas.box(243, 452, 631, 546);
    canvas.text('Adres', 68, 487, { font: 'bold' });
    canvas.text('Address', 68, 511, { font: 'italic' });
    canvas.value(values.turkeyAddress, 246, 498);
    drawHeading(canvas, 'ÖĞRENİM BİLGİLERİ DEVAM EDEN', '(Information on Continuing Education)', 646);
    drawTable(canvas, values, [68, 307, 640, 876, 1199], [
        [667, 687, ['Öğrenim Durumu', 'Educational Background', 'educationLevel'], ['Okul Türü', 'Type of School', 'schoolType']],
        [708, 731, ['Öğrenim Başlangıç Tarihi', 'Beginning Date of Education', 'educationStart'], ['Öğrenim Bitiş Tarihi', 'Ending Date of Education', 'educationEnd']],
        [754, 774, ['Okul Adı', 'Name of School', 'schoolName'], ['Fakülte', 'Faculty', 'faculty']],
        [794, 814, ['Bölüm', 'Department', 'department'], ['Sınıf', 'Year', 'schoolYear']],
        [836, 858, ['Öğrenci No', 'Student Number', 'studentNumber'], ['Ülke', 'Country', 'schoolCountry']],
        [879, 899, ['Şehir', 'City', 'schoolCity'], ['Telefon 1', 'Phone1', 'schoolPhone1']],
        [919, 940, ['Posta Kodu', 'Postal Code', 'schoolPostalCode'], ['Telefon 2', 'Phone2', 'schoolPhone2']]
    ]);
    canvas.text('Açık Adres', 68, 962, { font: 'bold' });
    canvas.text('Full Address', 68, 985, { font: 'italic' });
    canvas.value(values.schoolAddress, 307, 975);
    canvas.text('Başvuran Açıklaması', 68, 1009, { font: 'bold' });
    canvas.text('Explanation', 68, 1031, { font: 'italic' });
    canvas.value(values.explanation, 307, 1020);
    drawHeading(canvas, 'GELİR BİLGİLERİ', '(Information on Income)', 1060);
    drawTable(canvas, values, [68, 304, 634, 870, 1199], [
        [1081, 1102, ['Gelir Durumu', 'Income Status', 'incomeStatus'], ['Gelir Kaynağı', 'Source of Income', 'incomeSource']],
        [1122, 1141, ['Aylık Toplam Gelir', 'Total income per month', 'monthlyIncome'], ['Formasyon Mesleği', 'Current Occupation', 'occupation']]
    ]);
    drawHeading(canvas, 'Sigorta Bilgileri', '(Information on Insurance)', 1168);
    drawTable(canvas, values, [68, 305, 634, 870, 1199], [
        [1189, 1207, ['Sağlık Sigortası Türü', 'Type of Health Insurance', 'insuranceType'], ['SİGORTA ŞİRKETİ', 'Insurance Company', 'insuranceCompany']],
        [1226, 1245, ['Sağlık Sigortası Geçerlilik Tarihi', 'Validity Date of Health Insurance', 'insuranceValidity'], ['Poliçe No', 'Policy Number', 'policyNumber']]
    ]);
    drawHeading(canvas, 'İSTENEN BELGELER', '', 1378);
}

const REQUIRED_DOCUMENT_LINES = {
    3: [
        '1. İkamet izni başvuru formu (başvuran ve yasal temsilcisi tarafından imzalanmış)',
        'Residence permit application form (signed by the applicant and the legal representative)',
        '2. Pasaport ya da pasaport yerine geçen belgenin aslı ve fotokopisi',
        'Original and photocopy of the passport or the document substituting it',
        '3. Dört adet biyometrik fotoğraf',
        'Four biometric photographs',
        '4. Geçerli sağlık sigortası',
        'Valid health insurance'
    ],
    4: [
        '5. Öğrenci belgesi (e-imzalı ya da ıslak imzalı ve kaşeli)',
        'Student certificate (signed electronically or with a wet signature and stamp)',
        '6. Adres bilgilerini gösteren belge',
        'Document showing the address information',
        '7. İkamet izni kart bedelinin ödendiğini gösterir belge',
        'Document showing that the residence permit card fee has been paid',
        'Başvuru sahibinin beyanı: Yukarıdaki belgeleri eksiksiz teslim edeceğim.'
    ]
};

function drawPage(pageLabel, values, { handwrittenCode }) {
    const canvas = createCanvas();
    drawPageFrame(canvas, pageLabel, values.registrationDate || SYNTHETIC_FORM_VALUES.registrationDate);
    if (pageLabel === 1) drawFirstPage(canvas, values, handwrittenCode);
    else if (pageLabel === 2) drawSecondPage(canvas, values);
    else {
        drawHeading(canvas, 'İSTENEN BELGELER', '( Required Documents )', 220);
        REQUIRED_DOCUMENT_LINES[pageLabel].forEach((line, index) => canvas.text(line, 72, 260 + index * 34, { size: 8 }));
    }
    return canvas;
}

function resolveValues(values, printedCode) {
    const unknown = Object.keys(values).filter((key) => !Object.hasOwn(SYNTHETIC_FORM_VALUES, key));
    if (unknown.length > 0) throw new Error(`Unknown synthetic form value: ${unknown.join(', ')}`);
    const resolved = { ...SYNTHETIC_FORM_VALUES, ...(printedCode ? {} : { fingerprintCode: '' }), ...values };
    return Object.fromEntries(Object.entries(resolved).map(([key, value]) => [key, value ?? '']));
}

function registerFonts(doc) {
    const { context } = doc;
    const encoding = context.register(context.obj({
        Type: 'Encoding',
        BaseEncoding: 'WinAnsiEncoding',
        Differences: [FIRST_TURKISH_CODE, ...TURKISH_GLYPHS.map(([, glyph]) => PDFName.of(glyph))]
    }));
    const addFont = (baseFont, bold) => context.register(context.obj({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: baseFont,
        Encoding: encoding,
        FirstChar: 32,
        LastChar: 255,
        Widths: Array.from({ length: 224 }, (_, index) => {
            const turkish = TURKISH_GLYPHS[index + 32 - FIRST_TURKISH_CODE];
            return characterWidth(turkish ? turkish[0] : String.fromCharCode(index + 32), bold);
        })
    }));
    return {
        regular: addFont('Helvetica', false),
        bold: addFont('Helvetica-Bold', true),
        italic: addFont('Helvetica-Oblique', false),
        // Only for the page photos: slanted text that a person would read as written by hand.
        handwriting: addFont('Helvetica-Oblique', false)
    };
}

const FONT_KEYS = { regular: 'FR', bold: 'FB', italic: 'FI', handwriting: 'FH' };

function addCanvasPage(doc, fonts, canvas) {
    const { context } = doc;
    const number = (value) => value.toFixed(2);
    const operators = ['0.6 w'];
    for (const rectangle of canvas.lines) operators.push(`${rectangle.map(number).join(' ')} re S`);
    for (const run of canvas.runs) {
        const hex = [...run.str].map((character) => encodeCharacter(character).toString(16).padStart(2, '0')).join('');
        const skew = run.font === 'handwriting' ? '1 0.03 0.15 1' : '1 0 0 1';
        // Marked content per word makes PDF.js return one item per word, as it does for real forms.
        operators.push(`/Span BMC BT ${run.color || '0 0 0'} rg /${FONT_KEYS[run.font]} ${number(run.height)} Tf ${skew} ${number(run.x)} ${number(run.y)} Tm <${hex}> Tj ET EMC`);
    }
    const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    page.node.set(PDFName.of('Contents'), context.register(context.flateStream(operators.join('\n'))));
    page.node.set(PDFName.of('Resources'), context.obj({
        Font: Object.fromEntries(Object.entries(fonts).map(([name, ref]) => [FONT_KEYS[name], ref]))
    }));
    return page;
}

/**
 * Creates a synthetic residence form PDF.
 * @param {{ values?: Partial<typeof SYNTHETIC_FORM_VALUES>, pages?: Array<1|2|3|4>, printedCode?: boolean, handwrittenCode?: string, scale?: number }} [options]
 *   `pages` may repeat or reorder, e.g. [3, 1, 2, 4, 4]; `scale` enlarges the sheet for page photos.
 * @returns {Promise<Uint8Array>}
 */
export async function createSyntheticResidenceForm({ values = {}, pages = [1, 2, 3, 4], printedCode = true, handwrittenCode = '', scale = 1 } = {}) {
    const doc = await PDFDocument.create();
    const fonts = registerFonts(doc);
    const resolved = resolveValues(values, printedCode);
    for (const pageLabel of pages) {
        const page = addCanvasPage(doc, fonts, drawPage(pageLabel, resolved, { handwrittenCode }));
        if (scale !== 1) page.scale(scale, scale);
    }
    return doc.save();
}

/** Same form as positioned pages, without a PDF or PDF.js, for unit tests of the field reader. */
export function createSyntheticResidenceFormPages({ values = {}, pages = [1, 2, 3, 4], printedCode = true } = {}) {
    const resolved = resolveValues(values, printedCode);
    return pages.map((pageLabel, index) => {
        const items = drawPage(pageLabel, resolved, {}).runs.map(({ str, x, y, width, height }) => ({ str, x, y, width, height }));
        return { pageNumber: index + 1, width: PAGE_WIDTH, height: PAGE_HEIGHT, text: items.map(({ str }) => str).join(' '), items };
    });
}

const OTHER_DOCUMENTS = {
    passport: [
        'ÖRNEK ÜLKE PASAPORT / PASSPORT',
        'Soyadı / Surname: ORNEK',
        'Adı / Given names: AYLIN',
        'Uyruğu / Nationality: KAZ',
        'Doğum Tarihi / Date of birth: 15.03.2004',
        'Pasaport No / Passport No: N12345678',
        'P<KAZORNEK<<AYLIN<<<<<<<<<<<<<<<<<<<<<<<<<<<',
        'N123456789KAZ0403154F3306091<<<<<<<<<<<<<<00'
    ],
    'student-certificate': [
        'T.C. YÜKSEKÖĞRETİM KURULU',
        'ÖĞRENCİ BELGESİ',
        'İSTANBUL TOPKAPI ÜNİVERSİTESİ',
        'KİŞİ BİLGİLERİ',
        'Adı: BAŞKA',
        'Soyadı: KİŞİ',
        'Öğrenci No: 11111111111',
        'Öğrencilik Durumu: Aktif Öğrenci',
        'Eğitim Öğretim Yılı: 2026-2027',
        'Sınıf: 1. Sınıf'
    ]
};

/** @param {'passport'|'student-certificate'} kind @returns {Promise<Uint8Array>} One page with a text layer. */
export async function createSyntheticOtherPdf(kind) {
    const content = OTHER_DOCUMENTS[kind];
    if (!content) throw new Error(`Unknown synthetic document: ${kind}`);
    const doc = await PDFDocument.create();
    const canvas = createCanvas();
    canvas.text('ÖRNEK', 900, 100, { font: 'bold', size: 18 });
    content.forEach((line, index) => canvas.text(line, 120, 200 + index * 50, { size: 11 }));
    addCanvasPage(doc, registerFonts(doc), canvas);
    return doc.save();
}

/** @param {Uint8Array[]} list @returns {Promise<Uint8Array>} All pages in one PDF, in the given order. */
export async function mergePdfs(list) {
    const target = await PDFDocument.create();
    for (const bytes of list) {
        const source = await PDFDocument.load(bytes);
        for (const page of await target.copyPages(source, source.getPageIndices())) target.addPage(page);
    }
    return target.save();
}

const GREY_PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGO4DwAA6gDpK0iGGwAAAABJRU5ErkJggg==';

/**
 * @param {number} [pageCount]
 * @param {Uint8Array[]} [jpegs] Page photos to use instead of a plain grey picture.
 * @returns {Promise<Uint8Array>} Pages that hold a picture and no text.
 */
export async function createScannedPdf(pageCount = 4, jpegs = []) {
    const doc = await PDFDocument.create();
    for (let index = 0; index < pageCount; index += 1) {
        const image = jpegs[index] ? await doc.embedJpg(jpegs[index]) : await doc.embedPng(GREY_PIXEL_PNG);
        doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]).drawImage(image, { x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT });
    }
    return doc.save();
}

/** A PDF whose encryption dictionary accepts no password, so readers ask for one. Its pages cannot be decrypted. */
export async function createPasswordProtectedPdf() {
    const doc = await PDFDocument.create();
    doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
    const { context } = doc;
    const filler = PDFHexString.of('5a'.repeat(32));
    context.trailerInfo.Encrypt = context.register(context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4, O: filler, U: filler }));
    context.trailerInfo.ID = context.obj([PDFHexString.of('00'.repeat(16)), PDFHexString.of('00'.repeat(16))]);
    return doc.save({ useObjectStreams: false });
}
