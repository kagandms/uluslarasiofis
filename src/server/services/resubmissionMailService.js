/**
 * Personel bir belgeyi yeniden istediğinde öğrenciye kısa bir bilgilendirme e-postası gönderir.
 * Belge adı, personel notu, pasaport bilgisi ve erişim kodu e-postaya girmez. Adres ve gövde saklanmaz;
 * `public_rate_limits` tablosunda yalnızca başvuru kimliğinin özeti ve gönderim zamanı tutulur.
 */
import { suggestLanguageForNationality } from '../../shared/missingDocumentMessage.js';
import { hashRateLimitIdentity } from '../security/requestRateLimit.js';
import { sendMail } from './mailSender.js';
import {
  isValidReferenceMailRecipient,
  normalizeMailLanguage,
  releaseGmailFallbackSlot,
  reserveGmailFallbackSlot,
  sendGmailFallbackMail
} from './referenceMailService.js';

const RESUBMISSION_MAIL_ENDPOINT = 'resubmission-mail';
const RESUBMISSION_MAIL_WINDOW_SECONDS = 86_400;

const RESUBMISSION_MAIL_TEXT = Object.freeze({
  tr: {
    subject: 'Başvurunuz için belge yüklemeniz gerekiyor',
    greeting: 'Merhaba,',
    intro: 'Başvurunuzdaki bir belgeyi yeniden yüklemeniz gerekiyor.',
    next: 'Hangi belgenin istendiğini görmek ve yüklemek için başvuru takip sayfasını açın:',
    login: 'Giriş için başvuru numaranız ve öğrenci numaranız gerekir.',
    done: 'Belgeyi zaten yüklediyseniz bu e-postayı dikkate almayın.'
  },
  en: {
    subject: 'Your application needs a document upload',
    greeting: 'Hello,',
    intro: 'You need to upload a document for your application again.',
    next: 'To see which document is requested and upload it, open the application tracking page:',
    login: 'To sign in you need your application number and student number.',
    done: 'If you have already uploaded the document, please ignore this email.'
  },
  ru: {
    subject: 'По вашей заявке нужно загрузить документ',
    greeting: 'Здравствуйте!',
    intro: 'Вам нужно повторно загрузить документ по вашей заявке.',
    next: 'Чтобы узнать, какой документ требуется, и загрузить его, откройте страницу отслеживания заявки:',
    login: 'Для входа нужны номер заявки и номер студента.',
    done: 'Если вы уже загрузили документ, не обращайте внимания на это письмо.'
  },
  tk: {
    subject: 'Arzaňyz üçin resminama ýüklemeli',
    greeting: 'Salam,',
    intro: 'Arzaňyzdaky bir resminamany täzeden ýüklemeli.',
    next: 'Haýsy resminamanyň soralýandygyny görmek we ýüklemek üçin arzany yzarlamak sahypasyny açyň:',
    login: 'Girmek üçin arzaňyzyň belgisi we talyp belgisi gerek.',
    done: 'Resminamany eýýäm ýüklän bolsaňyz, bu hata üns bermäň.'
  },
  ar: {
    subject: 'طلبك يحتاج إلى رفع مستند',
    greeting: 'مرحبًا،',
    intro: 'يجب عليك رفع أحد مستندات طلبك مرة أخرى.',
    next: 'لمعرفة المستند المطلوب ورفعه، افتح صفحة متابعة الطلب:',
    login: 'للدخول تحتاج إلى رقم الطلب ورقم الطالب.',
    done: 'إذا كنت قد رفعت المستند بالفعل، فتجاهل هذه الرسالة.'
  }
});

/** Returns whether the owner has switched the re-upload mail on. Anything but the exact text `true` keeps it off. */
export function isResubmissionMailEnabled(environment) {
  return environment?.RESUBMISSION_MAIL_ENABLED === 'true';
}

/**
 * Builds the single-language plain-text notice.
 * @param {{language: string, portalUrl: string}} input Supported language and tracking page URL.
 * @returns {{subject: string, text: string}} Mail subject and body.
 */
export function buildResubmissionMail({ language, portalUrl }) {
  const labels = RESUBMISSION_MAIL_TEXT[language];
  if (!labels) throw new TypeError('Unsupported mail language.');
  if (typeof portalUrl !== 'string' || portalUrl.length === 0) throw new TypeError('Invalid portal URL.');
  return {
    subject: labels.subject,
    text: [labels.greeting, labels.intro, '', labels.next, portalUrl, '', labels.login, labels.done].join('\n')
  };
}

// Tek SQL ifadesi: aynı anda gelen iki istekten yalnızca biri son 24 saat için gönderim hakkını alır.
async function claimDailyMail(database, requestKeyHash, nowSeconds) {
  const result = await database.prepare(`
    INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(endpoint, request_key_hash) DO UPDATE SET
      window_started_at = excluded.window_started_at, updated_at = CURRENT_TIMESTAMP
    WHERE public_rate_limits.window_started_at <= ?
  `).bind(RESUBMISSION_MAIL_ENDPOINT, requestKeyHash, nowSeconds, nowSeconds - RESUBMISSION_MAIL_WINDOW_SECONDS).run();
  return result?.meta?.changes === 1;
}

async function releaseDailyMail(database, requestKeyHash, nowSeconds) {
  await database.prepare(`
    DELETE FROM public_rate_limits WHERE endpoint = ? AND request_key_hash = ? AND window_started_at = ?
  `).bind(RESUBMISSION_MAIL_ENDPOINT, requestKeyHash, nowSeconds).run();
}

async function sendThroughGmail(environment, message, { requestKeyHash, now, fetchImplementation }) {
  const slot = await reserveGmailFallbackSlot(environment, { requestKeyHash, now });
  if (!slot.isReserved) return { status: 'rejected', errorCode: slot.errorCode };
  const outcome = await sendGmailFallbackMail(environment, message, { fetchImplementation });
  if (outcome.status === 'rejected') await releaseGmailFallbackSlot(environment, { requestKeyHash, now });
  return outcome;
}

/**
 * Sends at most one re-upload notice per application in 24 hours. Never throws, so the staff action that
 * triggered it always stands. When the mail definitely did not leave, the next request may try again.
 * @param {object} environment Worker bindings.
 * @param {{applicationId: string, portalUrl: string, now?: string, fetchImplementation?: Function}} input
 * @returns {Promise<{status: 'sent'|'rejected'|'unknown'|'skipped', channel: string|null, errorCode: string|null}>}
 */
export async function sendResubmissionRequestMail(environment, { applicationId, portalUrl, now = new Date().toISOString(), fetchImplementation } = {}) {
  const skipped = (errorCode) => ({ status: 'skipped', channel: null, errorCode });
  try {
    if (!isResubmissionMailEnabled(environment)) return skipped('disabled');
    const database = environment.DB;
    const recipient = await database.prepare(`
      SELECT applications.student_email, applications.nationality,
             notification_preferences.whatsapp_consent_language AS chosen_language
      FROM applications
      LEFT JOIN notification_preferences ON notification_preferences.application_id = applications.id
      WHERE applications.id = ? AND applications.status = 'resubmission_required'
    `).bind(applicationId).first();
    if (!isValidReferenceMailRecipient(recipient?.student_email)) return skipped('no_recipient');

    const language = normalizeMailLanguage(recipient.chosen_language) ?? suggestLanguageForNationality(recipient.nationality);
    const message = { to: recipient.student_email, ...buildResubmissionMail({ language, portalUrl }) };
    const requestKeyHash = await hashRateLimitIdentity(applicationId);
    const nowSeconds = Math.floor(Date.parse(now) / 1000);
    if (!await claimDailyMail(database, requestKeyHash, nowSeconds)) return skipped('already_sent');

    const outcome = await sendMail(environment, message, {
      sendFallback: () => sendThroughGmail(environment, message, { requestKeyHash, now, fetchImplementation })
    });
    if (outcome.status === 'rejected') await releaseDailyMail(database, requestKeyHash, nowSeconds);
    return outcome;
  } catch (error) {
    console.warn('resubmission_mail_skipped', { errorName: error?.name || 'UnknownError' });
    return { status: 'unknown', channel: null, errorCode: 'internal' };
  }
}
