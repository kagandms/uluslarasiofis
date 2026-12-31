// Kural motorunun gövde üretemediği (manual) gelen sorular için 5 dilli güvenli yedek metinler
// ve WhatsApp yanıt taslağı gövdesini güvenli biçimde okuyup değiştirme yardımcıları.

export const MANUAL_INQUIRY_FALLBACK_TEXTS = Object.freeze({
    tr: 'Başvurunuzun güncel durumuyla ilgili detaylı inceleme yapabilmemiz için lütfen öğrenci numaranızı veya ITU başvuru numaranızı bizimle paylaşın. Bilgilerinizi ilettiğinizde durumu kontrol ederek size geri dönüş sağlayabiliriz. Dilerseniz ofisimizi ziyaret ederek de bilgi alabilirsiniz.',
    en: 'To review the current status of your application in detail, please share your student number or ITU application number with us. Once you send your details, we can check your record and get back to you. You may also visit our office for assistance.',
    ru: 'Чтобы мы могли подробно проверить текущий статус вашей заявки, пожалуйста, сообщите нам ваш номер студента или номер заявки ITU. После получения ваших данных мы проверим информацию и свяжемся с вами. Вы также можете обратиться лично в наш офис.',
    tk: 'Arzaňyzyň häzirki ýagdaýyny jikme-jik barlap bilmegimiz üçin talyp belgiňizi ýa-da ITU arza belgiňizi biziň bilen paýlaşmagyňyzy haýyş edýäris. Maglumatlaryňyzy ibereniňizde ýagdaýy barlap size gaýtadan jogap berip bileris. Islegiňize görä ofisimize gelip hem maglumat alyp bilersiňiz.',
    ar: 'لكي نتمكن من مراجعة الحالة الحالية لطلبكم بالتفصيل، يُرجى مشاركة رقم الطالب أو رقم طلب ITU معنا. عند إرسال بياناتكم سنقوم بالتحقق من الحالة والرد عليكم. كما يمكنكم زيارة مكتبنا للحصول على المساعدة.'
});

const MANUAL_FALLBACK_SET = new Set(Object.values(MANUAL_INQUIRY_FALLBACK_TEXTS));

/**
 * İstenen dil için güvenli yedek yanıt gövdesini döner; bilinmeyen dilde İngilizceye düşer.
 * @param {string} [language] Dil kodu (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {string} Yedek gövde metni.
 */
export function pickManualInquiryFallbackText(language) {
    const code = typeof language === 'string' ? language.trim().toLowerCase() : '';
    return MANUAL_INQUIRY_FALLBACK_TEXTS[code] ?? MANUAL_INQUIRY_FALLBACK_TEXTS.en;
}

/**
 * Bir WhatsApp taslak metninin gövde bölümünün boş (`\n\n\n\n` iskelet) olup olmadığını bildirir.
 * @param {string} [text] Taslak metni.
 * @returns {boolean} Gövde boşsa `true`.
 */
export function hasEmptyInquiryDraftBody(text) {
    return typeof text === 'string' && text.includes('\n\n\n\n');
}

/**
 * Selamlama + alıntı ve kapanış arasındaki taslak gövdesini ayıklar.
 * @param {string} [text] Taslak metni.
 * @returns {string} Ayıklanan gövde veya boş dize.
 */
export function extractInquiryDraftBody(text) {
    if (typeof text !== 'string' || !text.trim() || hasEmptyInquiryDraftBody(text)) return '';
    const firstBreak = text.indexOf('\n\n');
    const lastBreak = text.lastIndexOf('\n\n');
    if (firstBreak <= 0 || lastBreak <= firstBreak) return '';
    return text.slice(firstBreak + 2, lastBreak).trim();
}

/**
 * Verilen gövde metninin 5 dilli sabit yedek metinlerden biri olup olmadığını kontrol eder.
 * @param {string} [body] Gövde metni.
 * @returns {boolean} Sabit yedek metinle eşleşiyorsa `true`.
 */
export function isManualInquiryFallbackBody(body) {
    return typeof body === 'string' && MANUAL_FALLBACK_SET.has(body.trim());
}

/**
 * Taslaktaki boş gövdeyi veya mevcut gövdeyi yeni metinle değiştirir; selamlama, alıntı ve kapanışı korur.
 * @param {string} currentText Mevcut taslak metni.
 * @param {string} nextBody Yerleştirilecek gövde metni.
 * @returns {string} Güncellenmiş taslak metni.
 */
export function replaceInquiryDraftBody(currentText, nextBody) {
    const cleanBody = String(nextBody || '').trim();
    const text = String(currentText || '');
    if (!cleanBody) return text;
    if (text.includes('\n\n\n\n')) {
        return text.replace('\n\n\n\n', () => `\n\n${cleanBody}\n\n`);
    }
    const firstBreak = text.indexOf('\n\n');
    const lastBreak = text.lastIndexOf('\n\n');
    if (firstBreak > 0 && lastBreak > firstBreak) {
        return `${text.slice(0, firstBreak)}\n\n${cleanBody}\n\n${text.slice(lastBreak + 2)}`;
    }
    if (lastBreak > 0) {
        return `${text.slice(0, lastBreak)}\n\n${cleanBody}${text.slice(lastBreak)}`;
    }
    return text ? `${text}\n\n${cleanBody}` : cleanBody;
}
