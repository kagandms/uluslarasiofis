import { buildInquiryDraft } from '../../staff/inquiryWhatsAppDraft.js';
import { CHATBOT_LANGUAGES } from './chatbotKnowledge.js';
import { INQUIRY_REPLY_TEXTS, pickInquiryReplyText } from './inquiryReplyTexts.js';
import { foldInquiryText, isMigrationDateQuestion, isWrongContactForRecovery } from './inquiryTopics.js';

const APPLICATION_NOT_FOUND_TEXTS = Object.freeze({
    tr: 'Paylaştığınız numarayla eşleşen bir başvuru bulunamadı. Lütfen ITU başvuru numaranızı veya öğrenci numaranızı kontrol edip tekrar gönderin.',
    en: 'No application matching the number you shared was found. Please check your ITU application number or student number and send it again.',
    ru: 'По указанному вами номеру заявка не найдена. Пожалуйста, проверьте номер заявки ITU или номер студента и отправьте его повторно.',
    tk: 'Paýlaşan belgiňiz boýunça laýyk gelýän arza tapylmady. ITU arza belgiňizi ýa-da talyp belgiňizi barlap täzeden iberiň.',
    ar: 'لم يتم العثور على طلب مطابق للرقم الذي أرسلتموه. يُرجى التحقق من رقم الطلب ITU أو رقم الطالب وإعادة إرساله.'
});

const NO_IDENTIFIER_TEXTS = Object.freeze({
    tr: 'Başvurunuzu kontrol edebilmemiz için lütfen ITU başvuru numaranızı veya öğrenci numaranızı paylaşın.',
    en: 'Please share your ITU application number or student number so our office can check your application.',
    ru: 'Пожалуйста, сообщите ваш номер заявки ITU или номер студента, чтобы наш офис мог проверить вашу заявку.',
    tk: 'Ofisimiz arzaňyzy barlap biler ýaly, ITU arza belgiňizi ýa-da talyp belgiňizi paýlaşmagyňyzy haýyş edýäris.',
    ar: 'يُرجى تزويدنا برقم الطلب ITU أو رقم الطالب حتى يتمكن مكتبنا من التحقق من طلبكم.'
});

const NO_IDENTIFIER_STATUS_TEXTS = Object.freeze({
    tr: 'Başvurunuzun durumunu "Başvurumu Sorgula" sayfasından ITU başvuru numaranızla kontrol edip oradaki duruma göre hareket edebilirsiniz; onay veya eksik belge bildirimi gelmediyse başvurunuz normal şekilde inceleme sürecindedir. Ofisimizin de kontrol etmesini isterseniz lütfen ITU başvuru numaranızı veya öğrenci numaranızı paylaşın.',
    en: 'You can check your application status on the "Track my application" page with your ITU application number and follow the guidance shown there; if no approval or missing-document notice has arrived yet, your application is normally under review. Please share your ITU application number or student number if you would like our office to check it as well.',
    ru: 'Вы можете проверить статус вашей заявки на странице «Проверить статус заявки» по номеру заявки ITU и действовать в соответствии с указанным там статусом; если уведомление об одобрении или недостающих документах не приходило, заявка находится на обычном рассмотрении. Если вы хотите, чтобы наш офис также проверил её, сообщите номер заявки ITU или номер студента.',
    tk: 'Arzaňyzyň ýagdaýyny «Arzamyň ýagdaýyny barla» sahypasyndan ITU arza belgiňiz bilen barlap, şol ýerdäki ýagdaýa görä hereket edip bilersiňiz; tassyklama ýa-da ýetmeýän resminama barada habar gelmedik bolsa, arzaňyz kadaly barlag tapgyryndadyr. Ofisimiz hem barlasyn diýseňiz, ITU arza belgiňizi ýa-da talyp belgiňizi paýlaşmagyňyzy haýyş edýäris.',
    ar: 'يمكنكم متابعة حالة طلبكم عبر صفحة «تتبّع طلبي» باستخدام رقم طلب ITU الخاص بكم والتصرف وفق الحالة الظاهرة هناك؛ وإذا لم يصلكم إشعار بالموافقة أو بنقص المستندات فطلبكم قيد المراجعة بشكل طبيعي. وإذا رغبتم في أن يتحقق مكتبنا أيضاً، يُرجى مشاركة رقم طلب ITU أو رقم الطالب.'
});

function formatMigrationDate(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value.trim())
        ? `${value.trim().replace(' ', 'T')}Z`
        : value.trim();
    const date = new Date(normalized);
    if (!Number.isFinite(date.valueOf())) return null;
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Istanbul'
    }).formatToParts(date).map((part) => [part.type, part.value]));
    return `${parts.day}.${parts.month}.${parts.year}`;
}

function resolveDraftLanguage(language) {
    const normalized = typeof language === 'string' ? language.trim().toLowerCase() : '';
    return CHATBOT_LANGUAGES.includes(normalized) ? normalized : 'en';
}

function hasAnyIdentifiers(identifiers) {
    if (!identifiers || typeof identifiers !== 'object') return false;
    return (
        (Array.isArray(identifiers.referenceNumbers) && identifiers.referenceNumbers.length > 0) ||
        (Array.isArray(identifiers.studentNumbers) && identifiers.studentNumbers.length > 0) ||
        (Array.isArray(identifiers.passportNumbers) && identifiers.passportNumbers.length > 0)
    );
}

function insertBodyIntoSkeleton(skeleton, body) {
    return skeleton.replace('\n\n\n\n', () => `\n\n${body}\n\n`);
}

const IMMIGRATION_CHANNEL_PATTERNS = Object.freeze([
    /\b(goc\w*|e-?ikamet|ikamet\s+portal\w*|immigration|migration|sms)\b/,
    /\b(gullug\w*|habar)\b/,
    /миграц|смс|sms/,
    /الهجرة|رسالة/
]);

const UPLOAD_ASK_PATTERNS = Object.freeze([
    /\b(yukle\w*|yukl\w*|upload\w*|portal\w*)\b/,
    /загруз|портал/,
    /رفع|تحميل|البوابة/
]);

function mentionsImmigrationChannel(message) {
    const folded = foldInquiryText(message);
    return IMMIGRATION_CHANNEL_PATTERNS.some((pattern) => pattern.test(folded));
}

function asksAboutUploading(message) {
    const folded = foldInquiryText(message);
    return UPLOAD_ASK_PATTERNS.some((pattern) => pattern.test(folded));
}

const REVIEW_STATUSES =Object.freeze(['submitted', 'under_review', 'approved_for_processing']);
const MIGRATION_STATUSES = Object.freeze(['sent_to_migration', 'migration_approved']);

function ready(topic, reason, group, language, skeleton) {
    // Konu "other" ise yanıt yalnızca durum bilgisidir; personelin gözden geçirmesi için kısmi sayılır.
    return {
        kind: topic === 'other' ? 'partial' : 'ready',
        reason,
        text: insertBodyIntoSkeleton(skeleton, pickInquiryReplyText(group, language))
    };
}

/**
 * Builds a deterministic WhatsApp reply draft for a visitor inquiry using only passed-in facts.
 * The skeleton (greeting + quoted question) is fixed; the body depends on the topic and on the status of the matched record.
 * @param {{
 *   language?: string,
 *   message?: string,
 *   topic?: string,
 *   identifiers?: {referenceNumbers?: string[], studentNumbers?: string[], passportNumbers?: string[]}|null,
 *   match?: {found?: boolean, ambiguous?: boolean, application?: {status?: string, updated_at?: string}|null}|null
 * }} [params]
 * @returns {{kind: 'ready'|'partial'|'manual', reason: string, text: string}}
 */
export function buildInquiryReplyDraft({ language, message, topic = 'other', identifiers, match } = {}) {
    const lang = resolveDraftLanguage(language);
    const skeleton = buildInquiryDraft({ language: lang, message });
    const manual = (reason) => ({ kind: 'manual', reason, text: skeleton });

    if (match?.ambiguous === true) return manual('ambiguous_match');

    // Kayda bakmadan da yanıtlanabilen konular.
    if (topic === 'immigration_missing_sms') {
        // "eksik belgelerimi nasıl yükleyebilirim?" gibi göç idaresi/SMS belirtmeyen sorular portal yüklemesidir.
        if (!mentionsImmigrationChannel(message)) {
            const portalStatus = match?.found === true ? match.application?.status : null;
            if (portalStatus === 'resubmission_required') {
                return ready('x', 'status_resubmission', INQUIRY_REPLY_TEXTS.resubmission, lang, skeleton);
            }
            if (asksAboutUploading(message)) {
                return ready('x', 'topic_upload', INQUIRY_REPLY_TEXTS.upload, lang, skeleton);
            }
        }
        return ready('x', 'topic_immigration_sms', INQUIRY_REPLY_TEXTS.immigrationMissing, lang, skeleton);
    }
    if (topic === 'police_document') {
        return ready('x', 'topic_police', INQUIRY_REPLY_TEXTS.police, lang, skeleton);
    }
    if (topic === 'type_correction') {
        return ready('x', 'topic_type_immutable', INQUIRY_REPLY_TEXTS.typeImmutable, lang, skeleton);
    }
    if (topic === 'payment') {
        return ready('x', 'topic_payment', INQUIRY_REPLY_TEXTS.payment, lang, skeleton);
    }
    if (topic === 'duration_correction') return manual('needs_staff_topic');
    // E-posta/telefon yanlış girildiyse numarayı yeniden göndermek işe yaramaz; personel kimliği doğrulayıp yardım eder.
    if (topic === 'forgot_number' && isWrongContactForRecovery(message)) return manual('forgot_wrong_contact');

    const status = match?.found === true ? match.application?.status : null;
    if (status === 'draft') {
        return ready(topic, 'draft_application', INQUIRY_REPLY_TEXTS.unsubmittedDraft, lang, skeleton);
    }
    if (topic === 'upload_problem') {
        return ready('x', 'topic_upload', INQUIRY_REPLY_TEXTS.upload, lang, skeleton);
    }
    if (typeof status === 'string') {
        if (topic === 'cancel_request') {
            return MIGRATION_STATUSES.includes(status)
                ? ready(topic, 'topic_cancel_active', INQUIRY_REPLY_TEXTS.cancelActive, lang, skeleton)
                : manual('needs_staff_topic');
        }
        if (status === 'resubmission_required') {
            return ready(topic, 'status_resubmission', INQUIRY_REPLY_TEXTS.resubmission, lang, skeleton);
        }
        if (status === 'migration_approved') {
            return ready(topic, 'status_migration_approved', INQUIRY_REPLY_TEXTS.migrationApproved, lang, skeleton);
        }
        if (status === 'sent_to_migration') {
            const migrationDate = isMigrationDateQuestion(message)
                ? formatMigrationDate(match?.application?.updated_at)
                : null;
            if (migrationDate) {
                const body = pickInquiryReplyText(INQUIRY_REPLY_TEXTS.migrationWithDate, lang)
                    .replace(/\{date\}/gu, () => migrationDate);
                return {
                    kind: topic === 'other' ? 'partial' : 'ready',
                    reason: 'status_migration',
                    text: insertBodyIntoSkeleton(skeleton, body)
                };
            }
            return ready(topic, 'status_migration', INQUIRY_REPLY_TEXTS.migration, lang, skeleton);
        }
        if (REVIEW_STATUSES.includes(status)) {
            return ready(topic, 'status_review', INQUIRY_REPLY_TEXTS.review, lang, skeleton);
        }
        // Onaylanmış, tamamlanmış, iptal veya reddedilmiş kayıtlar için sabit metin yok; personel yazar.
        return manual('status_needs_staff');
    }

    // Kayıt bulunamadı: numara isteği (durum sorusunda "Başvurumu Sorgula" hatırlatmasıyla).
    const reason = hasAnyIdentifiers(identifiers) ? 'application_not_found' : 'no_identifier';
    const body = reason === 'application_not_found'
        ? APPLICATION_NOT_FOUND_TEXTS[lang]
        : (topic === 'result_time' ? NO_IDENTIFIER_STATUS_TEXTS[lang] : NO_IDENTIFIER_TEXTS[lang]);
    return { kind: 'partial', reason, text: insertBodyIntoSkeleton(skeleton, body) };
}
