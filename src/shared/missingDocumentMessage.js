import { isValidPhoneNumber, normalizePhoneNumber } from './phoneNumber.js';

export const MISSING_DOCUMENT_LANGUAGES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);

export const OFFICE_ADDRESS = 'Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul';
export const OFFICE_MAPS_URL = 'https://maps.google.com/?q=İstanbul+Topkapı+Üniversitesi+Kazlıçeşme+Kampüsü';

const MAX_WHATSAPP_HREF_LENGTH = 8000;
const SUPPORTED_LANGUAGE_SET = new Set(MISSING_DOCUMENT_LANGUAGES);

/**
 * 5-language labels for system document requirements, aligned with `src/public/i18n/messages.js`,
 * `document-condition-messages.js`, and `final-document-messages.js`.
 */
export const REQUIREMENT_DOCUMENT_LABELS = Object.freeze({
    residence_application_form: Object.freeze({
        tr: 'İkamet izni başvuru formu',
        en: 'Residence permit application form',
        ru: 'Заявление на вид на жительство',
        tk: 'Ýaşaýyş rugsady üçin arza formasy',
        ar: 'نموذج طلب تصريح الإقامة'
    }),
    passport: Object.freeze({
        tr: 'Pasaport ve Vize',
        en: 'Passport and Visa',
        ru: 'Паспорт и виза',
        tk: 'Pasport we wiza',
        ar: 'جواز السفر والتأشيرة'
    }),
    passport_identity: Object.freeze({
        tr: 'Pasaport',
        en: 'Passport',
        ru: 'Паспорт',
        tk: 'Pasport',
        ar: 'جواز السفر'
    }),
    visa: Object.freeze({
        tr: 'Vize sayfası (varsa)',
        en: 'Visa page (if applicable)',
        ru: 'Страница визы (если есть)',
        tk: 'Wiza sahypasy (bar bolsa)',
        ar: 'صفحة التأشيرة (إن وجدت)'
    }),
    residence_card: Object.freeze({
        tr: 'İkamet kartı',
        en: 'Residence card',
        ru: 'Карта вида на жительство',
        tk: 'Ýaşaýyş rugsady kartasy',
        ar: 'بطاقة الإقامة'
    }),
    photographs: Object.freeze({
        tr: 'Biyometrik fotoğraflar (2 adet)',
        en: 'Biometric photographs (2)',
        ru: 'Биометрические фотографии (2)',
        tk: 'Biometrik suratlar (2 sany)',
        ar: 'صورتان بيومتريتان (2)'
    }),
    student_certificate: Object.freeze({
        tr: 'Öğrenci belgesi',
        en: 'Student certificate',
        ru: 'Справка об обучении',
        tk: 'Talyp kepilnamasy',
        ar: 'شهادة الطالب'
    }),
    health_insurance: Object.freeze({
        tr: 'Sağlık sigortası',
        en: 'Health insurance',
        ru: 'Медицинская страховка',
        tk: 'Saglyk ätiýaçlandyryşy',
        ar: 'التأمين الصحي'
    }),
    residence_permit_fee: Object.freeze({
        tr: 'İkamet izni harç belgesi',
        en: 'Residence permit fee receipt',
        ru: 'Квитанция об оплате вида на жительство',
        tk: 'Ýaşaýyş rugsady töleg resminamasy',
        ar: 'إيصال رسوم تصريح الإقامة'
    }),
    uets: Object.freeze({
        tr: 'UETS belgesi',
        en: 'UETS document',
        ru: 'Документ UETS',
        tk: 'UETS resminamasy',
        ar: 'مستند UETS'
    }),
    address_rental_contract: Object.freeze({
        tr: 'Kira sözleşmesi',
        en: 'Rental contract',
        ru: 'Договор аренды',
        tk: 'Kärende şertnamasy',
        ar: 'عقد إيجار'
    }),
    address_residence_certificate: Object.freeze({
        tr: 'Yerleşim yeri belgesi',
        en: 'Residence certificate',
        ru: 'Справка о месте жительства',
        tk: 'Ýaşaýan ýeri barada şahadatnama',
        ar: 'شهادة محل الإقامة'
    }),
    address_undertaking: Object.freeze({
        tr: 'Taahhütname',
        en: 'Undertaking',
        ru: 'Обязательство',
        tk: 'Borçnama',
        ar: 'تعهد'
    }),
    host_residence_certificate: Object.freeze({
        tr: 'Taahhüt veren kişinin yerleşim yeri belgesi',
        en: 'Address certificate for the host',
        ru: 'Справка о месте жительства лица, давшего обязательство',
        tk: 'Borçnama beren adamyň ýaşaýan ýeri barada şahadatnama',
        ar: 'شهادة محل إقامة مقدم التعهد'
    }),
    host_identity_copy: Object.freeze({
        tr: 'Taahhüt veren kişinin kimlik fotokopisi',
        en: 'Identity copy of the host',
        ru: 'Копия удостоверения личности этого лица',
        tk: 'Şol adamyň şahsyýet resminamasynyň nusgasy',
        ar: 'نسخة هوية مقدم التعهد'
    }),
    home_utility_bill: Object.freeze({
        tr: 'Taahhüt veren kişi adına fatura',
        en: 'Utility bill in the undertaking provider’s name',
        ru: 'Счёт за коммунальные услуги на имя поручителя',
        tk: 'Kepil geçýäniň adyna kommunal töleg resminamasy',
        ar: 'فاتورة خدمات باسم مقدم التعهد'
    }),
    host_population_record: Object.freeze({
        tr: 'Taahhüt verenin vukuatlı nüfus kayıt örneği',
        en: 'Host’s detailed population registration record',
        ru: 'Расширенная выписка из реестра населения принимающего лица',
        tk: 'Borçnama berýäniň giňişleýin ilat ýazgysy',
        ar: 'قيد النفوس المفصل لمقدم التعهد'
    }),
    address_title_deed: Object.freeze({
        tr: 'Tapu fotokopisi',
        en: 'Title deed copy',
        ru: 'Копия документа о собственности',
        tk: 'Eýeçilik resminamasynyň nusgasy',
        ar: 'نسخة سند الملكية'
    }),
    address_numbering: Object.freeze({
        tr: 'Numarataj belgesi',
        en: 'House numbering document',
        ru: 'Документ о нумерации адреса',
        tk: 'Jaýyň belgilenme resminamasy',
        ar: 'وثيقة ترقيم العنوان'
    }),
    address_dask: Object.freeze({
        tr: 'DASK (varsa)',
        en: 'DASK earthquake insurance (if available)',
        ru: 'Страховка DASK (при наличии)',
        tk: 'DASK (bar bolsa)',
        ar: 'تأمين الزلازل DASK (إن وجد)'
    }),
    address_dormitory: Object.freeze({
        tr: 'Yurtta kalış belgesi',
        en: 'Dormitory residence document',
        ru: 'Справка о проживании в общежитии',
        tk: 'Umumy ýaşaýyş jaýynda galýanlyk resminamasy',
        ar: 'إثبات الإقامة في السكن الطلابي'
    }),
    dormitory_tax_certificate: Object.freeze({
        tr: 'Yurdun vergi levhası',
        en: 'Dormitory tax certificate',
        ru: 'Налоговое свидетельство общежития',
        tk: 'Ýaşaýyş jaýynyň salgyt şahadatnamasy',
        ar: 'الشهادة الضريبية للسكن الطلابي'
    }),
    dormitory_signature_circular: Object.freeze({
        tr: 'Yurdun imza sirküleri',
        en: 'Dormitory signature circular',
        ru: 'Циркуляр образцов подписей общежития',
        tk: 'Ýaşaýyş jaýynyň gol nusgalary',
        ar: 'تعميم التوقيعات للسكن الطلابي'
    }),
    address_hotel: Object.freeze({
        tr: 'Konaklama belgesi',
        en: 'Accommodation document',
        ru: 'Подтверждение проживания в отеле',
        tk: 'Myhmanhanada galýanlyk resminamasy',
        ar: 'وثيقة الإقامة في الفندق'
    }),
    address_hotel_receipt: Object.freeze({
        tr: 'Konaklama ödeme makbuzu',
        en: 'Accommodation payment receipt',
        ru: 'Квитанция об оплате проживания',
        tk: 'Ýerleşiş töleginiň kwitansiýasy',
        ar: 'إيصال دفع الإقامة'
    }),
    host_spouse_undertaking: Object.freeze({
        tr: 'Ev sahibinin eşinin noter onaylı taahhütnamesi',
        en: 'Notarized undertaking from the host’s spouse',
        ru: 'Нотариальное обязательство супруга хозяина жилья',
        tk: 'Öý eýesiniň ýanýoldaşynyň notarial borçnamasy',
        ar: 'تعهد موثق من زوج أو زوجة المضيف'
    }),
    minor_consent: Object.freeze({
        tr: 'Noter onaylı muvafakatname',
        en: 'Notarized parental consent',
        ru: 'Нотариально заверенное согласие родителей',
        tk: 'Notarius tarapyndan tassyklanan ene-ata razylygy',
        ar: 'موافقة الوالدين الموثقة لدى كاتب العدل'
    }),
    minor_family_evidence: Object.freeze({
        tr: 'Velayet / vefat / gaiplik / tek ebeveyn belgesi',
        en: 'Custody / death / absence / single-parent evidence',
        ru: 'Документ об опеке, смерти, отсутствии или единственном родителе',
        tk: 'Hossarlyk / ölüm / gaýyplyk / ýeke ene-ata resminamasy',
        ar: 'وثيقة حضانة / وفاة / غياب / والد واحد'
    }),
    parent_permit_copy: Object.freeze({
        tr: 'Anne/babaya ait ikamet/çalışma izni veya başvuru belgesi (varsa)',
        en: 'Parent’s residence/work permit or application document (if available)',
        ru: 'Разрешение родителя на проживание/работу или заявление (если имеется)',
        tk: 'Ene-atanyň ýaşamak/işlemek rugsady ýa-da arzasy (bar bolsa)',
        ar: 'إقامة/تصريح عمل الوالد أو طلبه (إن وجد)'
    }),
    birth_certificate_under18: Object.freeze({
        tr: 'Doğum belgesi',
        en: 'Birth certificate',
        ru: 'Свидетельство о рождении',
        tk: 'Dogluş şahadatnamasy',
        ar: 'شهادة الميلاد'
    }),
    address_document: Object.freeze({
        tr: 'Adres belgesi',
        en: 'Address document',
        ru: 'Документ об адресе',
        tk: 'Salgy resminamasy',
        ar: 'مستند العنوان'
    }),
    fingerprint: Object.freeze({
        tr: 'Parmak izi belgesi',
        en: 'Fingerprint registration document',
        ru: 'Документ о регистрации отпечатков пальцев',
        tk: 'Barmak yzy hasaby resminamasy',
        ar: 'وثيقة تسجيل البصمات'
    })
});

function normalizeLanguage(language) {
    const code = String(language || '').trim().toLowerCase();
    return SUPPORTED_LANGUAGE_SET.has(code) ? code : 'tr';
}

function cleanSingleLine(value) {
    return String(value || '')
        .replace(/[\u0000-\u001F\u007F-\u009F]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
}

/**
 * Formats a valid ISO calendar date (`YYYY-MM-DD`) as `DD.MM.YYYY`.
 * @param {unknown} isoDate Candidate ISO date.
 * @returns {string|null} Formatted date, or null when absent/invalid.
 */
export function formatDeadlineDdMmYyyy(isoDate) {
    if (typeof isoDate !== 'string') return null;
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        return null;
    }
    return `${match[3]}.${match[2]}.${match[1]}`;
}

/**
 * Returns the 5-language label dictionary for a known requirement code, or null if unknown.
 * @param {string} code Stable document requirement code.
 * @returns {{ tr: string, en: string, ru: string, tk: string, ar: string }|null}
 */
export function getRequirementDocumentLabels(code) {
    if (typeof code !== 'string') return null;
    return Object.hasOwn(REQUIREMENT_DOCUMENT_LABELS, code)
        ? REQUIREMENT_DOCUMENT_LABELS[code]
        : null;
}

/**
 * Resolves a missing-document entry's display label for the target WhatsApp language.
 * Requirement documents are translated to the student's language; Göç-provided names and "other"
 * entries are kept as-is in Turkish.
 * @param {{ source?: string, code?: string|null, label?: string }} doc Document entry.
 * @param {string} language Target language (`tr`|`en`|`ru`|`tk`|`ar`).
 * @returns {string} Display label for the message bullet.
 */
export function resolveDocumentLabelForLanguage(doc, language) {
    const lang = normalizeLanguage(language);
    if (doc?.source === 'requirement' && typeof doc.code === 'string') {
        const labels = getRequirementDocumentLabels(doc.code);
        if (labels?.[lang]) return labels[lang];
    }
    return String(doc?.label || '').trim();
}

const MESSAGE_COPY = Object.freeze({
    tr: Object.freeze({
        greeting: (name) => (name ? `Merhaba ${name},` : 'Merhaba,'),
        intro: "İstanbul Topkapı Üniversitesi Uluslararası Öğrenci Ofisi'nden yazıyorum.",
        request: 'İkamet izni başvurunuz için Göç İdaresi aşağıdaki eksik evrakları istemiştir:',
        deadlineWithDate: (date) => `Bu evrakları en geç ${date} tarihine kadar, hafta içi 09:00–18:00 saatleri arasında ofisimize getirmeniz gerekmektedir.`,
        deadlineWithoutDate: 'Bu evrakları en kısa sürede, hafta içi 09:00–18:00 saatleri arasında ofisimize getirmeniz gerekmektedir.',
        addressPrefix: 'Adres:',
        locationPrefix: 'Konum:',
        codePrefix: 'Başvuru numaranız:'
    }),
    en: Object.freeze({
        greeting: (name) => (name ? `Hello ${name},` : 'Hello,'),
        intro: 'I am writing from the International Student Office of Istanbul Topkapı University.',
        request: 'The Migration Authority has requested the following missing documents for your residence permit application:',
        deadlineWithDate: (date) => `You need to bring these documents to our office no later than ${date}, on weekdays between 09:00 and 18:00.`,
        deadlineWithoutDate: 'You need to bring these documents to our office as soon as possible, on weekdays between 09:00 and 18:00.',
        addressPrefix: 'Address:',
        locationPrefix: 'Location:',
        codePrefix: 'Your application number:'
    }),
    ru: Object.freeze({
        greeting: (name) => (name ? `Здравствуйте, ${name}!` : 'Здравствуйте!'),
        intro: 'Пишу вам из Международного студенческого офиса Стамбульского университета Топкапы.',
        request: 'По вашей заявке на вид на жительство Миграционное управление запросило следующие недостающие документы:',
        deadlineWithDate: (date) => `Вам необходимо принести эти документы в наш офис не позднее ${date}, в будние дни с 09:00 до 18:00.`,
        deadlineWithoutDate: 'Вам необходимо принести эти документы в наш офис как можно скорее, в будние дни с 09:00 до 18:00.',
        addressPrefix: 'Адрес:',
        locationPrefix: 'Мы на карте:',
        codePrefix: 'Номер вашей заявки:'
    }),
    tk: Object.freeze({
        greeting: (name) => (name ? `Salam ${name},` : 'Salam,'),
        intro: 'Stambul Topkapy uniwersitetiniň Halkara talyplar ofisinden ýazýaryn.',
        request: 'Ýaşaýyş rugsady arzaňyz üçin Migrasiýa edarasy aşakdaky ýetmeýän resminamalary sorady:',
        deadlineWithDate: (date) => `Bu resminamalary iň giç ${date} senesine çenli, iş günleri 09:00–18:00 aralygynda ofisimize getirmegiňiz gerek.`,
        deadlineWithoutDate: 'Bu resminamalary mümkin boldugyça gysga wagtda, iş günleri 09:00–18:00 aralygynda ofisimize getirmegiňiz gerek.',
        addressPrefix: 'Salgy:',
        locationPrefix: 'Kartadaky ýerimiz:',
        codePrefix: 'Arza belgiňiz:'
    }),
    ar: Object.freeze({
        greeting: (name) => (name ? `مرحباً ${name}،` : 'مرحباً،'),
        intro: 'أكتب إليكم من مكتب الطلاب الدوليين في جامعة إسطنبول توبكابي.',
        request: 'طلبت إدارة الهجرة المستندات الناقصة التالية لطلب تصريح الإقامة الخاص بكم:',
        deadlineWithDate: (date) => `يرجى إحضار هذه المستندات إلى مكتبنا في موعد أقصاه ${date}، وذلك في أيام العمل (من الاثنين إلى الجمعة) بين الساعة 09:00 و18:00.`,
        deadlineWithoutDate: 'يرجى إحضار هذه المستندات إلى مكتبنا في أقرب وقت ممكن، وذلك في أيام العمل (من الاثنين إلى الجمعة) بين الساعة 09:00 و18:00.',
        addressPrefix: 'العنوان:',
        locationPrefix: 'الموقع على الخريطة:',
        codePrefix: 'رقم طلبكم:'
    })
});

/**
 * Builds the 5-language WhatsApp message for missing residence-permit documents.
 * Turkish copy matches plan section A.3 verbatim; address and Maps URL stay untranslated.
 *
 * @param {{
 *   language?: string,
 *   fullName?: string,
 *   documents?: string[],
 *   deadline?: string|null,
 *   applicationCode?: string|null
 * }} [params] Message parameters.
 * @returns {string} Ready-to-send WhatsApp message text.
 */
export function buildMissingDocumentMessage({
    language = 'tr',
    fullName = '',
    documents = [],
    deadline = null,
    applicationCode = ''
} = {}) {
    const lang = normalizeLanguage(language);
    const copy = MESSAGE_COPY[lang];
    const cleanName = cleanSingleLine(fullName);
    const cleanCode = cleanSingleLine(applicationCode);
    const formattedDate = formatDeadlineDdMmYyyy(deadline);
    const bulletLines = (Array.isArray(documents) ? documents : [])
        .map((item) => String(item ?? '').replace(/\r\n/g, '\n').trim())
        .filter(Boolean)
        .map((label) => `• ${label}`);

    const lines = [
        copy.greeting(cleanName),
        copy.intro,
        copy.request,
        ...bulletLines,
        formattedDate ? copy.deadlineWithDate(formattedDate) : copy.deadlineWithoutDate,
        `${copy.addressPrefix} ${OFFICE_ADDRESS}`,
        `${copy.locationPrefix} ${OFFICE_MAPS_URL}`
    ];
    if (cleanCode) {
        lines.push(`${copy.codePrefix} ${cleanCode}`);
    }
    return lines.join('\n');
}

/**
 * Checks whether a stored phone number can be used to open a WhatsApp `wa.me` link.
 * Country-less legacy numbers are never guessed as Turkish.
 *
 * @param {unknown} phone Stored phone number.
 * @returns {{ ok: boolean, issue: null|'missing'|'no_country_code'|'invalid' }}
 */
export function inspectWhatsAppPhone(phone) {
    const normalized = normalizePhoneNumber(phone);
    if (!normalized) {
        return { ok: false, issue: 'missing' };
    }
    if (!normalized.startsWith('+')) {
        return { ok: false, issue: 'no_country_code' };
    }
    if (!isValidPhoneNumber(normalized)) {
        return { ok: false, issue: 'invalid' };
    }
    const digits = normalized.replace(/\D/gu, '');
    if (!digits) {
        return { ok: false, issue: 'invalid' };
    }
    return { ok: true, issue: null };
}

function encodeBoundedWhatsAppText(baseUrl, text, maxHrefLength) {
    const fullHref = `${baseUrl}&text=${encodeURIComponent(text)}`;
    if (fullHref.length <= maxHrefLength) {
        return fullHref;
    }
    const prefix = `${baseUrl}&text=`;
    const suffix = encodeURIComponent('…');
    const budget = maxHrefLength - prefix.length - suffix.length;
    if (budget <= 0) {
        return baseUrl;
    }
    let encoded = '';
    for (const char of text) {
        const piece = encodeURIComponent(char);
        if (encoded.length + piece.length > budget) {
            break;
        }
        encoded += piece;
    }
    return `${prefix}${encoded}${suffix}`;
}

/**
 * Builds a WhatsApp Web link only for valid international phone numbers starting with `+`.
 * The office sends from WhatsApp Web on its PCs; `wa.me` first shows a "open the app?" page (seen in Yandex on
 * 2026-12-09), so the link goes straight to web.whatsapp.com/send with the chat and text filled in.
 *
 * @param {unknown} phone Stored phone number.
 * @param {string} [text] Pre-filled WhatsApp message text.
 * @returns {{ href: string|null, phoneIssue: null|'missing'|'no_country_code'|'invalid' }}
 */
export function buildWhatsAppHref(phone, text = '') {
    const status = inspectWhatsAppPhone(phone);
    if (!status.ok) {
        return { href: null, phoneIssue: status.issue };
    }
    const digits = normalizePhoneNumber(phone).replace(/\D/gu, '');
    const base = `https://web.whatsapp.com/send?phone=${digits}`;
    if (typeof text !== 'string' || !text.trim()) {
        return { href: base, phoneIssue: null };
    }
    return {
        href: encodeBoundedWhatsAppText(base, text, MAX_WHATSAPP_HREF_LENGTH),
        phoneIssue: null
    };
}

function normalizeNationalityKey(value) {
    return String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f\u064B-\u065F\u0670]/gu, '')
        .replace(/[إأآٱ]/gu, 'ا')
        .replace(/ة/gu, 'ه')
        .replace(/ى/gu, 'ي')
        .replace(/İ/gu, 'i')
        .replace(/I/gu, 'i')
        .replace(/ı/gu, 'i')
        .toLowerCase()
        .replace(/ё/gu, 'е')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
}

const NATIONALITY_LANGUAGE_ENTRIES = Object.freeze([
    ['tr', [
        'tr', 'tur', 'turkiye', 'turkiye cumhuriyeti', 'turkey', 'republic of turkey', 'republic of turkiye',
        'turk', 'turkish', 'турция', 'турецкая республика', 'تركيا', 'الجمهوريه التركيه'
    ]],
    ['tk', [
        'tm', 'tkm', 'turkmenistan', 'turkmen', 'туркменистан', 'туркмения', 'تركمانستان'
    ]],
    ['ru', [
        // Russia
        'ru', 'rus', 'rusya', 'rusya federasyonu', 'russia', 'russian federation', 'russian',
        'россия', 'российская федерация', 'russiya', 'روسيا', 'روسيا الاتحاديه',
        // Kazakhstan
        'kz', 'kaz', 'kazakistan', 'kazakhstan', 'republic of kazakhstan', 'казахстан', 'gazagystan', 'كازاخستان',
        // Kyrgyzstan
        'kg', 'kgz', 'kirgizistan', 'kyrgyzstan', 'kyrgyz republic', 'киргизия', 'кыргызстан',
        'кыргызская республика', 'gyrgyzystan', 'قرغيزستان', 'قيرغيزستان',
        // Uzbekistan
        'uz', 'uzb', 'ozbekistan', 'uzbekistan', 'republic of uzbekistan', 'узбекистан', 'ozbegistan', 'اوزبكستان',
        // Tajikistan
        'tj', 'tjk', 'tacikistan', 'tajikistan', 'republic of tajikistan', 'таджикистан', 'tajigistan', 'طاجيكستان',
        // Azerbaijan
        'az', 'aze', 'azerbaycan', 'azerbaijan', 'republic of azerbaijan', 'азербайджан', 'azerbayjan', 'اذربيجان',
        // Belarus
        'by', 'blr', 'belarus', 'beyaz rusya', 'republic of belarus', 'беларусь', 'белоруссия',
        'бeларусь', 'بيلاروس', 'بيلاروسيا', 'روسيا البيضاء',
        // Ukraine
        'ua', 'ukr', 'ukrayna', 'ukraine', 'украина', 'ukraina', 'اوكرانيا'
    ]],
    ['ar', [
        // Syria
        'sy', 'syr', 'suriye', 'suriye arap cumhuriyeti', 'syria', 'syrian arab republic', 'сирия',
        'сирийская арабская республика', 'siriya', 'سوريا', 'سوريه', 'الجمهوريه العربيه السوريه',
        // Iraq
        'iq', 'irq', 'irak', 'iraq', 'republic of iraq', 'ирак', 'yrak', 'العراق', 'عراق',
        // Egypt
        'eg', 'egy', 'misir', 'egypt', 'arab republic of egypt', 'египет', 'musur', 'مصر', 'جمهوريه مصر العربيه',
        // Jordan
        'jo', 'jor', 'urdun', 'jordan', 'hashemite kingdom of jordan', 'иордания', 'iordaniya', 'الاردن', 'اردن',
        // Lebanon
        'lb', 'lbn', 'lubnan', 'lebanon', 'lebanese republic', 'ливан', 'liwan', 'لبنان',
        // Palestine
        'ps', 'pse', 'filistin', 'filistin devleti', 'palestine', 'state of palestine',
        'palestinian territory', 'palestine state of', 'палестина', 'palestina', 'فلسطين', 'دوله فلسطين',
        // Saudi Arabia
        'sa', 'sau', 'suudi arabistan', 'saudi arabia', 'kingdom of saudi arabia',
        'саудовская аравия', 'saud arabystany', 'السعوديه', 'المملكه العربيه السعوديه',
        // Yemen
        'ye', 'yem', 'yemen', 'republic of yemen', 'йемен', 'اليمن', 'يمن',
        // Morocco
        'ma', 'mar', 'fas', 'morocco', 'kingdom of morocco', 'марокко', 'marokko', 'المغرب', 'مغرب',
        // Algeria
        'dz', 'dza', 'cezayir', 'algeria', 'алжир', 'alzir', 'الجزائر', 'جزائر',
        // Tunisia
        'tn', 'tun', 'tunus', 'tunisia', 'тунис', 'tunis', 'تونس',
        // Libya
        'ly', 'lby', 'libya', 'state of libya', 'ливия', 'liwiya', 'ليبيا',
        // Sudan
        'sd', 'sdn', 'sudan', 'republic of the sudan', 'судан', 'السودان', 'سودان',
        // United Arab Emirates
        'ae', 'are', 'birlesik arap emirlikleri', 'bae', 'united arab emirates', 'uae',
        'оаэ', 'объединенные арабские эмираты', 'birlesen arap emirlikleri',
        'الامارات', 'الامارات العربيه المتحده',
        // Qatar
        'qa', 'qat', 'katar', 'qatar', 'state of qatar', 'катар', 'قطر',
        // Kuwait
        'kw', 'kwt', 'kuveyt', 'kuwait', 'state of kuwait', 'кувейт', 'kuweyt', 'الكويت', 'كويت',
        // Bahrain
        'bh', 'bhr', 'bahreyn', 'bahrain', 'kingdom of bahrain', 'бахрейн', 'bahreyn', 'البحرين', 'بحرين',
        // Oman
        'om', 'omn', 'umman', 'oman', 'sultanate of oman', 'оман', 'عمان', 'سلطنه عمان',
        // Mauritania
        'mr', 'mrt', 'moritanya', 'mauritania', 'мавритания', 'mawritaniya', 'موريتانيا',
        // Somalia
        'so', 'som', 'somali', 'somalia', 'сомали', 'الصومال', 'صومال',
        // Djibouti
        'dj', 'dji', 'cibuti', 'djibouti', 'джибути', 'jibuti', 'جيبوتي',
        // Comoros
        'km', 'com', 'komorlar', 'comoros', 'коморы', 'komor', 'جزر القمر'
    ]]
]);

const NATIONALITY_LANGUAGE_MAP = new Map();
for (const [lang, aliases] of NATIONALITY_LANGUAGE_ENTRIES) {
    for (const alias of aliases) {
        const key = normalizeNationalityKey(alias);
        if (key && !NATIONALITY_LANGUAGE_MAP.has(key)) {
            NATIONALITY_LANGUAGE_MAP.set(key, lang);
        }
    }
}

/**
 * Suggests a WhatsApp message language from the student's stored nationality value
 * (which may be a localized country name from `countryData.js`, an ISO code, or common alias).
 *
 * @param {unknown} nationality Stored nationality string.
 * @returns {'tr'|'en'|'ru'|'tk'|'ar'} Suggested message language.
 */
export function suggestLanguageForNationality(nationality) {
    const normalized = normalizeNationalityKey(nationality);
    if (!normalized) return 'en';
    const exact = NATIONALITY_LANGUAGE_MAP.get(normalized);
    if (exact) return exact;

    // Strip common official prefixes/suffixes (e.g. "Republic of ...", "... Cumhuriyeti") for exact lookup.
    const stripped = normalized
        .replace(/^(?:the )?(?:islamic |arab |democratic |people s |federal |hashemite |united )?(?:republic|state|kingdom|sultanate) of /u, '')
        .replace(/ (?:republic|cumhuriyeti|devleti|kralligi|federasyonu)$/u, '')
        .trim();
    if (stripped && stripped !== normalized) {
        const strippedMatch = NATIONALITY_LANGUAGE_MAP.get(stripped);
        if (strippedMatch) return strippedMatch;
    }

    return 'en';
}
