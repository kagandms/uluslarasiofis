import { CHATBOT_LANGUAGES } from './chatbotKnowledge.js';

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/gu;
const CYRILLIC_CHAR_RE = /[\u0400-\u04FF]/gu;
const TURKMEN_ONLY_CHAR_RE = /[ýžňäÝŽŇÄ]/gu;
const TURKISH_ONLY_CHAR_RE = /[ğĞıİ]/gu;

const TURKISH_WORDS = new Set([
    'merhaba', 'selam', 'iyi', 'gunler', 'lutfen', 'tesekkur', 'tesekkurler', 'rica', 'ederim',
    'basvuru', 'basvurum', 'basvurumu', 'basvurumun', 'basvurusu', 'basvurumuz', 'basvurumuzun',
    'basvurdum', 'basvurur', 'ogrenci', 'ikamet', 'izni', 'iznim', 'iznimi', 'oturum', 'kimlik',
    'goc', 'idaresi', 'idaresine', 'idaresinden', 'numara', 'numaram', 'numarami', 'numaramiz',
    'evrak', 'evrakim', 'evraklar', 'belge', 'belgeler', 'belgelerim', 'belgelerimi', 'belgesi',
    'dosya', 'dosyam', 'sonuc', 'sonuclar', 'sonuclanacak', 'durum', 'durumu', 'durumunu',
    'istiyorum', 'istiyordum', 'istiyoruz', 'misiniz', 'musunuz', 'miyim', 'yardim', 'yardimci',
    'olurmusunuz', 'zaman', 'nezaman', 'kadar', 'neden', 'niye', 'nasil', 'hala', 'aydir',
    'haftadir', 'gundur', 'aylik', 'yillik', 'odeme', 'odemem', 'odememin', 'onaylandigini',
    'onaylandi', 'harc', 'dekont', 'kayit', 'oldumu', 'kayyt', 'gelmedi', 'gostermiyor',
    'gostere', 'sona', 'erdi', 'iletildi', 'gonderildi', 'ogrenmek', 'degistir', 'degistirebilir',
    'duzelt', 'duzeltebilir', 'duzeltebilirim', 'yanlis', 'hatali', 'iptal', 'silinmesini',
    'kaldirilmasini', 'tarihte', 'tarihinde', 'benim', 'bana', 'icin', 'olarak', 'ancak',
    'fakat', 'cunku', 'oysa', 'vize', 'vizem', 'turkiye', 'turkiyeye', 'yaptim', 'yapmisdi',
    'yapmistim', 'yaptik', 'yukledigimde', 'yukleyemiyorum', 'sorgulama', 'sorgulada',
    'sayfasinda', 'uzatma', 'yenileme', 'gecis', 'ilk', 'eksik', 'polis', 'yakalasa',
    'beklemekte', 'sisteminizde', 'sistemde', 'gorunuyor', 'yerine', 'secmek', 'secmisim',
    'bilgi', 'sorum', 'sorun', 'hata', 'degil', 'sonra', 'once', 'simdi', 'bugun'
]);

const ENGLISH_WORDS = new Set([
    'hello', 'dear', 'sir', 'madam', 'please', 'thank', 'thanks', 'regards', 'help',
    'application', 'applications', 'document', 'documents', 'file', 'files', 'paper', 'papers',
    'submit', 'submitted', 'submission', 'status', 'missing', 'incomplete', 'portal', 'website',
    'immigration', 'migration', 'student', 'permit', 'residence', 'renewal', 'extension',
    'confirm', 'when', 'where', 'what', 'which', 'why', 'how', 'would', 'could', 'should',
    'needed', 'need', 'anything', 'else', 'process', 'processing', 'information', 'waiting',
    'review', 'reviewing', 'evaluation', 'approved', 'approval', 'already', 'today', 'want',
    'know', 'more', 'online', 'almost', 'completed', 'days', 'months', 'showing', 'however',
    'because', 'upload', 'uploading', 'cannot', 'unable', 'session', 'expired', 'email', 'reply',
    'asked', 'contact', 'school', 'university', 'message', 'received', 'cancel', 'delete',
    'wrong', 'change', 'fix', 'payment', 'receipt', 'fee', 'police', 'expiring', 'card',
    'this', 'that', 'they', 'there', 'their', 'from', 'with', 'about', 'into', 'have', 'been',
    'will', 'your', 'some', 'give', 'case', 'good', 'forward', 'look'
]);

const TURKMEN_WORDS = new Set([
    'salam', 'arza', 'arzam', 'arzamy', 'arzanyz', 'arzanyn', 'belgi', 'belgini', 'belginiz',
    'belgisini', 'talyp', 'talyb', 'yagdayy', 'hacan', 'bilemok', 'gutaryar', 'gutardy',
    'toleg', 'toledim', 'resminama', 'resminamalar', 'ulgam', 'ulgamdan', 'ulgamda', 'bilen',
    'bolsa', 'gorunyar', 'iberildi', 'sorag', 'netije', 'barlagda', 'rugsatnama', 'rugsatnamam',
    'gorkezmeli', 'hayys', 'edyarin', 'yatyrmak', 'yatyrmagynyzy', 'pozmak', 'kem', 'yetismedik',
    'gullugyndan', 'habar', 'cykar', 'tayyn', 'sahypa', 'yuklap', 'sessiya', 'yalnys', 'sayla',
    'duzet', 'gornus', 'sag', 'bolun'
]);

function normalizeFallbackLanguage(language) {
    const normalized = typeof language === 'string' ? language.trim().toLowerCase() : '';
    return CHATBOT_LANGUAGES.includes(normalized) ? normalized : 'en';
}

function foldLatinWord(word) {
    return word
        .toLocaleLowerCase('tr-TR')
        .replace(/\u0131|\u0130/gu, 'i')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/gu, '');
}

/**
 * Detects the language actually written in an inquiry message, falling back to the
 * form UI language when the message is too short or ambiguous.
 * Pure, deterministic, dependency-free (no AI).
 * @param {unknown} message Visitor inquiry text.
 * @param {unknown} fallbackLanguage Form UI language code.
 * @returns {'tr'|'en'|'ru'|'tk'|'ar'} Resolved reply language.
 */
export function detectInquiryMessageLanguage(message, fallbackLanguage) {
    const fallback = normalizeFallbackLanguage(fallbackLanguage);
    if (typeof message !== 'string') return fallback;
    const trimmed = message.trim();
    if (!trimmed) return fallback;

    const arabicCount = (trimmed.match(ARABIC_CHAR_RE) || []).length;
    const cyrillicCount = (trimmed.match(CYRILLIC_CHAR_RE) || []).length;
    if (arabicCount >= 3 || cyrillicCount >= 3) {
        if (arabicCount > cyrillicCount) return 'ar';
        if (cyrillicCount > arabicCount) return 'ru';
    }

    const rawTokens = trimmed.match(/[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]+/gu) || [];
    if (rawTokens.length === 0) return fallback;

    const scores = { tr: 0, en: 0, tk: 0 };

    // Turkish- or Turkmen-exclusive characters are strong signals, capped so a single stray
    // character in a long message cannot override lexical evidence.
    const turkmenChars = (trimmed.match(TURKMEN_ONLY_CHAR_RE) || []).length;
    const turkishChars = (trimmed.match(TURKISH_ONLY_CHAR_RE) || []).length;
    scores.tk += Math.min(turkmenChars * 2, 4);
    scores.tr += Math.min(turkishChars * 2, 4);

    for (const rawToken of rawTokens) {
        const folded = foldLatinWord(rawToken);
        if (folded.length < 2) continue;
        if (TURKMEN_WORDS.has(folded)) scores.tk += 2;
        if (TURKISH_WORDS.has(folded)) scores.tr += 2;
        if (ENGLISH_WORDS.has(folded)) scores.en += 2;
    }

    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const [topLang, topScore] = ranked[0];
    const [, secondScore] = ranked[1];

    if (topScore < 4) return fallback;
    if (topScore === secondScore) return fallback;
    return topLang;
}
