/**
 * Ortak e-posta göndericisi: ana yol Cloudflare Email Sending (`EMAIL` bağlaması), yedek yol çağıranın
 * verdiği göndericidir (bugün ofis Gmail hesabı). Alıcı adresi ve gövde kaydedilmez, loglanmaz.
 * Hata kodları: https://developers.cloudflare.com/email-service/api/send-emails/workers-api/#error-codes
 */
const CLOUDFLARE_TIMEOUT_MS = 10_000;
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/;
const ERROR_CODE_PATTERN = /^E_[A-Z_]{1,60}$/;
export const MAIL_SENDER_NAME = 'İstanbul Topkapı Üniversitesi Uluslararası Öğrenci Ofisi';

// Cloudflare iletiyi kesin olarak kabul etmedi; neden limit, plan veya kurulum. Yedek yol çift gönderim yaratmaz.
const FALLBACK_ERROR_CODES = new Set([
  'E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED', 'E_SENDER_NOT_VERIFIED', 'E_SENDER_DOMAIN_NOT_AVAILABLE',
  'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_EMAIL_SENDING_NOT_READY', 'E_RECIPIENT_NOT_ALLOWED',
  'E_RECIPIENT_PLAN_RESTRICTED', 'E_ACCOUNT_SUSPENDED'
]);
// İleti veya alıcı reddedildi; aynı ileti başka yoldan da gönderilmez.
const REJECTED_ERROR_CODES = new Set([
  'E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_RECIPIENT_SUPPRESSED', 'E_CONTENT_TOO_LARGE', 'E_DELIVERY_FAILED'
]);

// Aynı alıcı ve içerikle tekrar denemek sonucu değiştirmez.
const PERMANENT_ERROR_CODES = new Set(['E_VALIDATION_ERROR', 'E_FIELD_MISSING', 'E_RECIPIENT_SUPPRESSED', 'E_CONTENT_TOO_LARGE']);

/** Returns whether the Cloudflare binding and a valid sender address are both configured. */
export function isCloudflareMailReady(environment) {
  return typeof environment?.EMAIL?.send === 'function' && EMAIL_PATTERN.test(environment.MAIL_SENDER_ADDRESS || '');
}

/** Returns whether Cloudflare refused the recipient or content itself, so repeating the same mail is pointless. */
export function isPermanentMailRejection(errorCode) {
  return PERMANENT_ERROR_CODES.has(errorCode);
}

/**
 * @typedef {{status: 'sent'|'rejected'|'unknown', channel: 'cloudflare'|'fallback', errorCode: string|null}} MailOutcome
 * `rejected`: ileti kesin gönderilmedi. `unknown`: gönderilmiş olabilir; tekrar denenmemeli.
 */

function classifyCloudflareError(error) {
  const code = typeof error?.code === 'string' && ERROR_CODE_PATTERN.test(error.code) ? error.code : null;
  if (FALLBACK_ERROR_CODES.has(code)) return { status: 'rejected', errorCode: code, canUseFallback: true };
  if (REJECTED_ERROR_CODES.has(code)) return { status: 'rejected', errorCode: code, canUseFallback: false };
  return { status: 'unknown', errorCode: code ?? 'unclassified', canUseFallback: false };
}

async function sendWithCloudflare(environment, { to, subject, text }, timeoutMs) {
  if (!isCloudflareMailReady(environment)) {
    return { status: 'rejected', errorCode: 'unconfigured', canUseFallback: true };
  }
  const message = { to, from: { email: environment.MAIL_SENDER_ADDRESS, name: MAIL_SENDER_NAME }, subject, text };
  if (EMAIL_PATTERN.test(environment.MAIL_REPLY_TO || '')) message.replyTo = environment.MAIL_REPLY_TO;

  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unknown', errorCode: 'timeout', canUseFallback: false }), timeoutMs);
  });
  const delivery = (async () => {
    try {
      await environment.EMAIL.send(message);
      return { status: 'sent', errorCode: null, canUseFallback: false };
    } catch (error) {
      return classifyCloudflareError(error);
    }
  })();
  try {
    return await Promise.race([delivery, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends one plain-text mail through Cloudflare. The fallback runs only when Cloudflare definitely refused the
 * message because of a limit, plan or setup problem; an uncertain result never triggers a second send.
 * @param {object} environment Worker bindings (`EMAIL`, `MAIL_SENDER_ADDRESS`, optional `MAIL_REPLY_TO`).
 * @param {{to: string, subject: string, text: string}} message Recipient and plain-text content.
 * @param {{sendFallback?: () => Promise<{status: 'sent'|'rejected'|'unknown', errorCode: string|null}>, timeoutMs?: number}} [options]
 * @returns {Promise<MailOutcome>} Delivery outcome without recipient or content.
 */
export async function sendMail(environment, message, { sendFallback, timeoutMs = CLOUDFLARE_TIMEOUT_MS } = {}) {
  if (!EMAIL_PATTERN.test(message?.to || '')) {
    return { status: 'rejected', channel: 'cloudflare', errorCode: 'invalid_recipient' };
  }
  const { canUseFallback, ...primary } = await sendWithCloudflare(environment, message, timeoutMs);
  if (primary.status !== 'sent') {
    console.warn('mail_not_sent', { channel: 'cloudflare', status: primary.status, code: primary.errorCode });
  }
  if (!canUseFallback || typeof sendFallback !== 'function') return { ...primary, channel: 'cloudflare' };
  const fallback = await sendFallback();
  if (fallback.status !== 'sent') {
    console.warn('mail_not_sent', { channel: 'fallback', status: fallback.status, code: fallback.errorCode });
  }
  return { status: fallback.status, channel: 'fallback', errorCode: fallback.errorCode };
}
