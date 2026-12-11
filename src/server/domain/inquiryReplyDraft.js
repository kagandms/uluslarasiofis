import { buildInquiryDraft } from '../../staff/inquiryWhatsAppDraft.js';
import { CHATBOT_LANGUAGES } from './chatbotKnowledge.js';
import { INQUIRY_REPLY_TEXTS, pickInquiryReplyText } from './inquiryReplyTexts.js';

const APPLICATION_NOT_FOUND_TEXTS = Object.freeze({
    tr: 'Paylaştığınız numarayla eşleşen bir başvuru bulunamadı. Lütfen ITU başvuru numaranızı veya öğrenci numaranızı kontrol edip tekrar gönderin.',
    // DRAFT: needs office approval
    en: 'No application matching the number you shared was found. Please check your ITU application number or student number and send it again.',
    // DRAFT: needs office approval
    ru: 'По указанному вами номеру заявка не найдена. Пожалуйста, проверьте номер заявки ITU или номер студента и отправьте его повторно.',
    // DRAFT: needs office approval
    tk: 'Paýlaşan belgiňiz boýunça laýyk gelýän arza tapylmady. ITU arza belgiňizi ýa-da talyp belgiňizi barlap täzeden iberiň.',
    // DRAFT: needs office approval
    ar: 'لم يتم العثور على طلب مطابق للرقم الذي أرسلتموه. يرجى التحقق من رقم الطلب ITU أو رقم الطالب وإعادة إرساله.'
});

const NO_IDENTIFIER_TEXTS = Object.freeze({
    tr: 'Başvurunuzu kontrol edebilmemiz için lütfen ITU başvuru numaranızı veya öğrenci numaranızı paylaşın.',
    // DRAFT: needs office approval
    en: 'Please share your ITU application number or student number so our office can check your application.',
    // DRAFT: needs office approval
    ru: 'Пожалуйста, сообщите ваш номер заявки ITU или номер студента, чтобы наш офис мог проверить ваше заявление.',
    // DRAFT: needs office approval
    tk: 'Ofisimiz arzaňyzy barlap biler ýaly, ITU arza belgiňizi ýa-da talyp belgiňizi paýlaşmagyňyzy haýyş edýäris.',
    // DRAFT: needs office approval
    ar: 'يرجى تزويدنا برقم الطلب ITU أو رقم الطالب حتى يتمكن مكتبنا من التحقق من طلبكم.'
});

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

const REVIEW_STATUSES = Object.freeze(['submitted', 'under_review', 'approved_for_processing']);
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
        return ready('x', 'topic_immigration_sms', INQUIRY_REPLY_TEXTS.immigrationMissing, lang, skeleton);
    }
    if (topic === 'police_document') {
        return ready('x', 'topic_police', INQUIRY_REPLY_TEXTS.police, lang, skeleton);
    }
    if (topic === 'type_correction' || topic === 'payment') return manual('needs_staff_topic');

    const status = match?.found === true ? match.application?.status : null;
    if (typeof status === 'string') {
        if (status === 'draft') {
            return ready(topic, 'draft_application', INQUIRY_REPLY_TEXTS.unsubmittedDraft, lang, skeleton);
        }
        if (topic === 'cancel_request') {
            return MIGRATION_STATUSES.includes(status)
                ? ready(topic, 'topic_cancel_active', INQUIRY_REPLY_TEXTS.cancelActive, lang, skeleton)
                : manual('needs_staff_topic');
        }
        if (topic === 'upload_problem') {
            return ready(topic, 'topic_upload', INQUIRY_REPLY_TEXTS.upload, lang, skeleton);
        }
        if (status === 'resubmission_required') {
            return ready(topic, 'status_resubmission', INQUIRY_REPLY_TEXTS.resubmission, lang, skeleton);
        }
        if (status === 'sent_to_migration') {
            return ready(topic, 'status_migration', INQUIRY_REPLY_TEXTS.migration, lang, skeleton);
        }
        if (REVIEW_STATUSES.includes(status)) {
            return ready(topic, 'status_review', INQUIRY_REPLY_TEXTS.review, lang, skeleton);
        }
        // Onaylanmış, tamamlanmış, iptal veya reddedilmiş kayıtlar için sabit metin yok; personel yazar.
        return manual('status_needs_staff');
    }

    // Kayıt bulunamadı: numara isteği.
    const reason = hasAnyIdentifiers(identifiers) ? 'application_not_found' : 'no_identifier';
    const body = reason === 'application_not_found' ? APPLICATION_NOT_FOUND_TEXTS[lang] : NO_IDENTIFIER_TEXTS[lang];
    return { kind: 'partial', reason, text: insertBodyIntoSkeleton(skeleton, body) };
}
