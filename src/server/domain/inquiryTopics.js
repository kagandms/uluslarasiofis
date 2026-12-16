/**
 * Pure rule-based topic classifier for visitor inquiries about residence permits.
 * Keeps classification deterministic and dependency-free (no AI, no network).
 */

export const INQUIRY_TOPICS = Object.freeze([
    'immigration_missing_sms',
    'police_document',
    'cancel_request',
    'type_correction',
    'duration_correction',
    'upload_problem',
    'forgot_number',
    'payment',
    'result_time',
    'submission_check',
    'other'
]);

/**
 * Folds text for resilient keyword matching:
 * - lowercases with Turkish locale ('I' -> 'ı', 'İ' -> 'i')
 * - maps dotless 'ı' to 'i'
 * - strips combining diacritics from Latin characters only (keeping Cyrillic and Arabic intact)
 * - collapses whitespace
 * @param {string} message Raw visitor inquiry.
 * @returns {string} Folded text or empty string for non-string input.
 */
export function foldInquiryText(message) {
    if (typeof message !== 'string') {
        return '';
    }
    const lower = message.toLocaleLowerCase('tr-TR').replace(/\u0131|\u0130/g, 'i');
    const latinFolded = lower.replace(
        /[a-z\u00c0-\u024f\u1e00-\u1eff][\u0300-\u036f]*/g,
        (segment) => segment.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    );
    return latinFolded.replace(/\s+/g, ' ').trim();
}

// Ordered strictly by priority: first matching topic wins.
const TOPIC_RULES = Object.freeze([
    {
        topic: 'immigration_missing_sms',
        patterns: [
            /\beksik\s*(evrak\w*|belge\w*)\b/,
            /\b(eskik|ekisk|eksk)\s*(evrak\w*|belge\w*)\b/,
            /\b(evrak|belge)\w*\s+(eksik|eskik|ekisk)\b/,
            /\bnolu\s+basvur\w*\s+iliskin\b/,
            /\bbasvur\w*\s+iliskin\s+eksik\b/,
            /\bb0\d{2}\b/,
            /\b(il\s+)?goc\w*\s+(idaresi\w*|mudurlug\w*)?\s*(tarafindan|den)?\s*(sms|mesaj\w*|bildirim\w*)\b/,
            /\b(sms|mesaj\w*)\s+geldi\b.*\b(goc|evrak|belge|eksik)\b/,
            /\b(e-?ikamet|ikamet\s+portal\w*|immigration|migration)\b.*\b(missing|incomplete)\s+(?:(?:some|a|the|any|my|certain|several)\s+)?(document|file|paper)\w*\b/,
            /\b(missing|incomplete)\s+(?:(?:some|a|the|any|my|certain|several)\s+)?(document|file|paper)\w*\b.*\b(e-?ikamet|ikamet|immigration|migration|portal\w*|sms|message|text|upload\w*)\b/,
            /\b(message|sms|text)\s+from\s+(the\s+)?(immigration|migration)\b/,
            /\b(kem|yetismedik)\s+resminama\b/,
            /\bgoc\s+gullug\w*\s+habar\b/,
            /недостающ[а-яё]*\s+документ/,
            /не\s+хватает\s+документ/,
            /сообщени[а-яё]*\s+(от|из)\s+миграц/,
            /смс[а-яё\s]*(миграц|недостающ)/,
            /مستندات\s+ناقص/,
            /وثائق\s+ناقص/,
            /[اأ]وراق\s+ناقص/,
            /نقص\s+في\s+(المستندات|ال[اأ]وراق|الوثائق)/,
            /رسالة\s+من\s+(الهجرة|دائرة\s+الهجرة)/
        ]
    },
    {
        topic: 'police_document',
        patterns: [
            /\b(polis|polise|polisi|polisin|polisler|polisle|polisiya|pols|police)\b/,
            /\b(dosya\s+teslim|muracaat)\s+belge\w*\b/,
            /\b(ne\s+goster\w*|gostereyim|gosterebilirim|gostermeliyim)\b/,
            /\b(ikamet\w*|iznim\w*|izni\w*|oturum\s+izn\w*|vize\w*|kartim\w*|pasaport\w*)\s+(bitiyor|bitti|bitecek|btiyor|bityor|doluyor|doldu|dolacak|sona\s+er\w*)\b/,
            /\b(bitiyor|bitti|bitecek|btiyor|bityor|doluyor|doldu|dolacak|sona\s+er\w*)\s+(ikamet\w*|iznim\w*|izni\w*|oturum\s+izn\w*|vize\w*|kartim\w*)\b/,
            /\b(kacak\s+durum\w*|kacak\s+kal\w*|sinir\s+disi|deport\w*|kimlik\s+kontrol\w*|cevirme\w*)\b/,
            /\b(permit|visa|residence|card)\b.*\b(expir\w*|running\s+out|run\s+out|ended|overstay\w*)\b/,
            /\b(expir\w*|overstay\w*)\b.*\b(permit|visa|residence|card)\b/,
            /\b(what\s+document\s+(to|can\s+i|should\s+i)\s+show|proof\s+of\s+application|file\s+submission\s+document)\b/,
            /\brugsatnamam\s+gutaryar\b/,
            /\bmohleti\s+gutard\w*\b/,
            /полиц/,
            /что\s+показать/,
            /какой\s+документ\s+показать/,
            /справка\s+о\s+подаче/,
            /(истекает|истек|заканчивается)[а-яё\s]*(внж|виз|икамет|разрешен|срок)/,
            /(الشرطة|البوليس)/,
            /(تنتهي|انتهت)\s+(إقامتي|اقامتي|التأشيرة|التاشيرة)/,
            /ماذا\s+[اأ]ظهر/,
            /وثيقة\s+تقديم/
        ]
    },
    {
        topic: 'cancel_request',
        patterns: [
            /\b(iptal\w*|ipdal\w*|iptl)\b/,
            /\b(basvur\w*|kayd\w*|sistemden)\s+(kaldir\w*|sil\w*)\b/,
            /\b(kaldir\w*|silin\w*|silmek)\s+(basvur\w*|kayd\w*|sistemden)\b/,
            /\bsistemden\s+kaldir\w*\b/,
            /\b(kaldirilmasini|silinmesini|kaldirin|siliniz)\b/,
            /\b(cancel\w*|withdraw\w*)\b/,
            /\b(delete|remove)\s+(my\s+|the\s+)?(application|request|record|submission)\b/,
            /\b(yatyr\w*|pozmak|pozmagyny|ulgamdan\s+ayyr\w*)\b/,
            /отмен(ить|ите|а|у|ы)/,
            /аннулир/,
            /удал(ить|ите)\s+(заяв|из\s+системы)/,
            /убрать\s+заяв/,
            /отозвать\s+заяв/,
            /(إلغاء|الغاء|[اأ]لغي)\s*(الطلب|التقديم)?/,
            /(حذف|مسح|[اإ]زالة)\s+الطلب/
        ]
    },
    {
        topic: 'type_correction',
        patterns: [
            /\b(basvuru|ikamet|izni?)\s+turu\w*\s*(yanlis|hatali|degis\w*|duzelt\w*|olarak)\b/,
            /\b(yanlis|hatali)\s+(tur\w*|basvuru\s+turu\w*|ikamet\s+turu\w*)\b/,
            /\b(basvuru|ikamet)\s+turu\w*\b.*\b(degistir\w*|duzelt\w*|yanlis|hatali|ilk\s+basvuru|uzatma|yenileme|gecis)\b/,
            /\bdegistir\w*\s+(basvuru\s+tur\w*|ikamet\s+tur\w*|turunu)\b/,
            /\b(wrong|incorrect)\s+(application|permit)\s+type\b/,
            /\b(correct|fix|change|modify|update)\s+(my\s+|the\s+)?(application|permit)\s+type\b/,
            /\byalnys\s+(arza\s+)?gornus\w*\b/,
            /неправильн[а-яё]*\s+(тип|вид)\s+заяв/,
            /ошиб[а-яё]*\s+(в\s+)?(тип|вид)[а-яё]*\s+заяв/,
            /(исправ|поменять)[а-яё]*\s+(тип|вид)\s+заяв/,
        /(измен|поменя|смен|исправ)[а-яё]*\s+(тип|вид)[а-яё]*\s+(заяв|подач)/,
        /(тип|вид)[а-яё]*\s+(заяв|подач)[а-яё]*[а-яё\s]*(измен|поменя|смен|исправ)/,
        /с\s+первичн[а-яё]*\s+на\s+(продлен|повторн)/,
        /с\s+(продлени|повторн)[а-яё]*\s+на\s+первичн/,
            /نوع\s+الطلب\s+(خاطئ|خط[اأ]|غير\s+صحيح)/,
            /خط[اأ]\s+في\s+نوع\s+الطلب/,
            /(تعديل|تصحيح)\s+نوع\s+الطلب/
        ]
    },
    {
        topic: 'duration_correction',
        patterns: [
            /\b\d+\s*(aylik|ay|yil|yillik)\s+(sec\w*|isaret\w*|yaz\w*|gir\w*|olmus|duzelt\w*|degis\w*|olarak)\b/,
            /\b(sure\w*|tarih\w*)\s+(yanlis|hatali|degistir\w*|duzelt\w*)\b/,
            /\bdegistir\w*\s+(sure\w*|tarih\w*)\b/,
            /\b(wrong|incorrect)\s+(duration|date|dates|period)\b/,
            /\b(correct|fix|change|modify|update)\s+(my\s+|the\s+)?(duration|date|dates|period)\b/,
            /неправильн[а-яё]*\s+(дат|срок)/,
            /ошиб[а-яё]*\s+(в\s+)?(дат|срок)/,
            /(исправ|поменять)[а-яё]*\s+(дат|срок)/,
            /(التاريخ|المدة)\s+(خاطئ|خط[اأ]|غير\s+صحيح)/,
            /خط[اأ]\s+في\s+(تاريخ|مدة)/,
            /(تعديل|تصحيح)\s+(التاريخ|المدة)/
        ]
    },
    {
        topic: 'upload_problem',
        patterns: [
            /\b(yukleyem\w*|yuklenm\w*|yuklyem\w*|yukliyem\w*|yukleme\s+hata\w*|yukleyemedim|yuklemiyor\w*)\b/,
            /\b(guvenli\s+oturum|oturum\s+sona\s+erdi|oturum\s+suresi|oturum\s+kapandi|oturum\s+hatasi)\b/,
            /\b(sistem\s+hata\w*|site\s+hata\w*|sayfa\s+acilmiyor|hata\s+veriyor|hata\s+aliyorum|dosya\s+yuklenmiyor|ekleyemiyorum)\b/,
            /\b(can'?t|cannot|unable\s+to|failed\s+to|not\s+able\s+to|problem\w*|issue\w*|error\w*|trouble)\b.*\b(upload\w*|attach\w*)\b/,
            /\b(upload\w*|portal|website|site|system|page)\b.*\b(error\w*|fail\w*|problem\w*|issue\w*|broken|not\s+working|stuck)\b/,
            /\b(secure\s+)?session\s+(has\s+)?(expired|ended|timed\s+out|timeout)\b/,
            /\b(yuklap\s+bilemok|yuklenmeyar|ulgam\s+islanok|sahypa\s+acylanok|sessiya\s+gutard\w*)\b/,
            /не\s+(могу|получается|удается)\s+загрузить/,
            /\b(belge|evrak)(yi|leri|ler)?\s+degistirem\w*\b/,
            /не\s+загружает/,
            /ошибка\s+(загрузки|сайта|системы)/,
            /(безопасная\s+)?сессия\s+(истекла|закончилась|завершена)/,
            /сайт\s+не\s+работает/,
            /(لا\s+[اأ]ستطيع|لا\s+يمكنني|تعذر)\s+(رفع|تحميل)/,
            /مشكلة\s+في\s+(الرفع|التحميل)/,
            /انتهت\s+الجلسة/,
            /خط[اأ]\s+في\s+(الموقع|النظام|الرفع)/
        ]
    },
    {
        topic: 'forgot_number',
        patterns: [
            /\b(basvuru|takip|kayit|referans|itu)\s*(numara\w*|numra\w*|no)\b.*\b(ogren\w*|unuttum|unttum|bilmiyorum|bulamiyorum|kaybettim|ihtiyac\w*|ulasam\w*|lazim|gerek|nerede|alabilir|verebilir|hatirlamiyorum)\b/,
            /\b(ogren\w*|unuttum|unttum|bilmiyorum|bulamiyorum|kaybettim|ulasam\w*|hatirlamiyorum)\b.*\b(basvuru|takip|kayit|referans|itu)\s*(numara\w*|numra\w*|no)\b/,
            /\b(basvuru|takip|kayit|referans)\s*(numara\w*|numra\w*)\s+(istiyor\w*|kac|nedir)\b/,
            /\b(e-?posta|mail|telefon)\w*\b.*\b(yanlis|hatali)\b.*\b(basvuru|takip)\s*(numara\w*|no)\b/,
            /\bitu\b.*\b(numara\w*|baslayan|kod\w*|takip|basvuru)\b/,
            /\b(numara\w*|kod\w*)\b.*\bitu\b/,
            /\b(basvur\w*|kayit\w*)\s+(yapmadim|etmedim|olusturmadim)\b.*\b(sistem\w*|gorunuyor|var|cikiyor)\b/,
            /\b(sistem\w*|ekran\w*)\b.*\b(basvuru|kayit)\b.*\b(gorunuyor|var|cikiyor)\b.*\b(yapmadim|etmedim|benim\s+degil)\b/,
            /\b(forgot|lost|cannot\s+find|can'?t\s+find|need|retrieve|get|don'?t\s+know|do\s+not\s+know|where\s+is)\b.*\b(application|tracking|reference|itu)\s*(number|no|code|id)\b/,
            /\b(application|tracking|reference|itu)\s*(number|no|code|id)\b.*\b(forgot|lost|cannot\s+find|can'?t\s+find|need|retrieve|missing|where)\b/,
            /\b(did\s+not|didn'?t|never)\s+apply\b.*\b(system|portal)\s+(shows|has|displays)\b/,
            /\b(system|portal)\s+(shows|displays)\b.*\b(did\s+not|didn'?t|never)\s+apply\b/,
            /\b(arzanyn\s+nomer\w*|belgisini\s+(unutd\w*|bilemok)|itu\s+belgi\w*)\b/,
            /(забыл|потерял|не\s+знаю|не\s+могу\s+найти|нужен|узнать|подскажите)[а-яё\s]*(номер|код)[а-яё\s]*(заяв|отслежив|itu)/,
            /(номер|код)[а-яё\s]*(заяв|отслежив)[а-яё\s]*(забыл|потерял|не\s+могу\s+найти|нужен|узнать)/,
            /я\s+не\s+подавал[а-яё\s]*в\s+системе/,
            /(نسيت|فقدت|لا\s+[اأ]جد|[اأ]حتاج|معرفة)\s+رقم\s+(الطلب|التتبع|التسجيل)/,
            /رقم\s+(الطلب|التتبع)[\u0600-\u06ff\s]*(نسيت|فقدت|لا\s+[اأ]جد|[اأ]حتاج)/
        ]
    },
    {
        topic: 'payment',
        patterns: [
            /\b(odeme\w*|odemem\w*|odmem\w*|odme\w*|odendi\w*|odeyem\w*|ucret\w*|harc\w*|dekont\w*|deknt\w*|makbuz\w*|tahsilat\w*)\b/,
            /\b(pay|paid|paying|payment\w*|fee|fees|receipt\w*|refund\w*|tax)\b/,
            /\b(toleg\w*|toledim|kwitansiya\w*)\b/,
            /(оплат|платеж|квитанц|пошлин|чек|оплатил)/,
            /(الدفع|دفع|الرسوم|رسوم|[اإ]يصال|وصل\s+الدفع)/
        ]
    },
    {
        topic: 'result_time',
        patterns: [
            /\b(sonuc\w*|sonc\w*|snc)\b/,
            /\b(ne\s+zaman|nezaman|ne\s+zmn)\s+(cik\w*|belli|onay\w*|bit\w*|sonuclan\w*|gelir|gonderil\w*|teslim)\b/,
            /\b(kac\s+(gun|hafta|ay)|ne\s+kadar\s+surer|ne\s+kadar\s+zaman)\b/,
            /\b(neden\s+(uzun|bu\s+kadar|hala|gecikti|cikmadi|onaylanmadi)|niye\s+(uzun|gecikti|cikmadi|onaylanmadi)|uzun\s+sur\w*)\b/,
            /\b(degerlendirme\w*|inceleme\w*|hangi\s+asama\w*|asama\w*|son\s+durum\w*|basvuru\s+durum\w*|durumu\s+(ne|nedir|nasil)|ne\s+durumda)\b/,
            /\b(aydir|haftadir|gundur)\s+(bekl\w*|degerlendirme\w*|inceleme\w*|ses\s+yok|haber\s+yok)\b/,
            /\b(hangi\s+tarihte|ne\s+zaman)\s+(goc\w*\s+idaresine\s+)?(gonderildi|iletildi|verildi)\b/,
            /\bgoc\w*\s+idaresine\s+(gonderildi\s+mi|ne\s+zaman|hangi\s+tarih\w*)\b/,
            /\b(hicbir\s+sey|hic\s+bir\s+sey|hec\s+sye|haber|mesaj|cevap|bildirim|sonuc)\s+(gelmedi|cikmadi|yok)\b/,
            /\b(islem\w*\s+ne\s+oldu|gostermiyor|gorunmuyor)\b/,
            /\b(daha|henuz)\s+onaylanmadi\b/,
            /\bkimlig\w*\b.*\bonaylanmadi\b/,
            /\bbasu?ru\s+durum\w*\b/,
            /\bwaiting\s+for\b.*\bmessage\b/,
            /\bmessage\b.*\bnot\s+(coming|arriv\w*)\b/,
            /\b(when|how\s+long)\b.*\b(finish|complete\w*|approv\w*|result\w*|ready|decision|process|take|sent|card)\b/,
            /\b(which|what)\s+date\b.*\b(sent|migration|immigration|approv\w*|process)\b/,
            /\b(why)\b.*\b(not\s+approved|long|delay\w*|pending|waiting|still)\b/,
            /\b(application\s+status|current\s+status|status\s+of\s+my\s+application|under\s+review|under\s+evaluation|still\s+waiting|still\s+pending|taking\s+so\s+long)\b/,
            /\b(already\s+)?submit(?:ted)?\s+(my\s+)?(document|documents|file|files|application)\b/,
            /\b(confirm|check)\s+if\b.*\b(need\w*|anything\s+else|good|ok|received)\b/,
            /\b(nothing|no\s+message|no\s+update)\s+(has\s+)?(arrived|came|received)\b/,
            /\b(netije\w*|hacan\s+cyk\w*|hacan\s+tayyn|yagdayy\s+name|barlagda)\b/,
            /когда[а-яё\s]*(результат|готов|одобр|законч|заверш|выйдет|отправлен)/,
            /почему[а-яё\s]*(долго|не\s+одобр|задерж)/,
            /сколько[а-яё\s]*(ждать|времени|дней|месяцев)/,
            /(какой\s+статус|статус\s+заяв|на\s+рассмотрении|на\s+каком\s+этапе)/,
            /какого\s+числа[а-яё\s]*(отправлен|передан)/,
            /متى[\u0600-\u06ff\s]*(النتيجة|النتائج|تخرج|تنتهي|الموافقة|أرسلت|ارسلت|تجهز)/,
            /لماذا[\u0600-\u06ff\s]*(طويل|تأخر|تاخر|لم\s+تتم\s+الموافقة)/,
            /(حالة\s+الطلب|قيد\s+التقييم|قيد\s+المراجعة|تحت\s+الدراسة)/,
            /في\s+[اأ]ي\s+تاريخ\s+[اأ]رسلت/
        ]
    },
    {
        topic: 'submission_check',
        patterns: [
            /\b(kayit|kayyt|basvurum|dosyam)\s*(oldu\s*mu|oldumu|alindi\s*mi|ulasti\s*mi|gonderildi\s*mi)\b/,
            /\b(was|is)\s+(my\s+)?(application|file|registration)\s+(registered|submitted|received)\b/
        ]
    }
]);

const MIGRATION_DATE_PATTERNS = Object.freeze([
    /\b(hangi\s+tarihte|ne\s+zaman)\s+(goc\w*\s+idaresine\s+)?(gonderildi|iletildi|verildi)\b/,
    /\bgoc\w*\s+idaresine\s+(ne\s+zaman|hangi\s+tarih\w*)\b/,
    /\b(which|what)\s+date\b.*\b(sent|forward\w*|transfer\w*)\b.*\b(migration|immigration)\b/,
    /\b(when)\b.*\b(sent|forward\w*|transfer\w*)\b.*\b(migration|immigration)\b/,
    /какого\s+числа[а-яё\s]*(отправлен|передан)/,
    /когда[а-яё\s]*(отправлен|передан)[а-яё\s]*(в\s+)?миграц/,
    /في\s+[اأ]ي\s+تاريخ\s+[اأ]رسلت/,
    /متى\s+[اأ]رسلت[\u0600-\u06ff\s]*الهجرة/
]);

/**
 * Returns true when the visitor specifically asks on which date their file was sent to Migration Authority.
 * @param {unknown} message Visitor question text.
 * @returns {boolean} True when a forwarding date was requested.
 */
export function isMigrationDateQuestion(message) {
    const folded = foldInquiryText(message);
    if (!folded) return false;
    return MIGRATION_DATE_PATTERNS.some((pattern) => pattern.test(folded));
}

const WRONG_CONTACT_PATTERNS = Object.freeze([
    /\b(e-?posta|mail|telefon)\w*\b.*\b(yanlis|hatali)/,
    /\b(yanlis|hatali)\w*\b.*\b(e-?posta|mail|telefon)/,
    /\b(wrong|incorrect)\b.*\b(email|e-mail|phone)/,
    /\b(email|e-mail|phone)\b.*\b(wrong|incorrect)\b/
]);

/**
 * Returns true when the visitor says the e-mail or phone given during the application is wrong,
 * so self-service recovery (resending the number) cannot reach them and staff must assist.
 * @param {unknown} message Visitor question text.
 * @returns {boolean} True when a wrong/incorrect contact detail is mentioned.
 */
export function isWrongContactForRecovery(message) {
    const folded = foldInquiryText(message);
    if (!folded) return false;
    return WRONG_CONTACT_PATTERNS.some((pattern) => pattern.test(folded));
}

/**
 * Classifies a visitor inquiry into a canonical residence-permit topic key.
 * @param {unknown} message Visitor question text.
 * @returns {'result_time'|'cancel_request'|'police_document'|'immigration_missing_sms'|'forgot_number'|'upload_problem'|'type_correction'|'payment'|'other'} Topic key.
 */
export function classifyInquiryTopic(message) {
    const folded = foldInquiryText(message);
    if (!folded) {
        return 'other';
    }
    for (const rule of TOPIC_RULES) {
        for (const pattern of rule.patterns) {
            if (pattern.test(folded)) {
                return rule.topic;
            }
        }
    }
    return 'other';
}
