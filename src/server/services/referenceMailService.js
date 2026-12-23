import { createRateLimitRepository } from '../repositories/d1/rateLimitRepository.js';
import { hashRateLimitIdentity } from '../security/requestRateLimit.js';
import { isCloudflareMailReady, isPermanentMailRejection, sendMail } from './mailSender.js';

const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 5_000;
const RETRY_BATCH_SIZE = 20;
const KNOWN_ERROR_CODES = new Set(['unauthorized', 'bad_request', 'quota', 'send_failed']);
const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,253}\.[^\s@]{2,63}$/;
const REFERENCE_PATTERN = /^ITU-(?:[0-9]{2}-[2-9A-HJKMNP-Z]{7}|[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4})$/;

export const DAILY_TOTAL_MAIL_QUOTA = 100;
export const DAILY_DRAFT_MAIL_QUOTA = 70;
export const DAILY_RECOVERY_MAIL_QUOTA = 30;
// Hatırlatma e-postaları için public_rate_limits üzerinde günlük 30 alıcılı sabit pencere politikası.
export const REFERENCE_REMINDER_MAIL_DAILY_LIMIT = Object.freeze({
  endpoint: 'reference-reminder-mail-daily',
  identity: 'global',
  maxRequests: DAILY_RECOVERY_MAIL_QUOTA,
  windowSeconds: 86_400
});
// Cloudflare yolunda hatırlatmaların günlük üst sınırı; hesabın ortak günlük gönderim payını korur.
export const REFERENCE_REMINDER_CLOUDFLARE_DAILY_LIMIT = Object.freeze({
  endpoint: 'reference-reminder-cloudflare-daily',
  identity: 'global',
  maxRequests: 200,
  windowSeconds: 86_400
});
// Tabloda ayrı kanal sütunu yoktur: Cloudflare'den giden 'sent' satırları bu işareti taşır ve Gmail kotasına sayılmaz.
const CLOUDFLARE_SENT_MARK = 'via_cloudflare';
// Diğer bildirimler Gmail'i yalnızca yedek olarak kullanır; her gönderim taslakların 70'lik payından düşer.
const GMAIL_FALLBACK_ENDPOINT = 'gmail-fallback-mail';
const GMAIL_WINDOW_SECONDS = 86_400;
// O anda gönderilmekte olan taslaklar henüz sayılamaz; yedek yol payın son 5 gönderimini onlara bırakır.
export const GMAIL_FALLBACK_SHARED_LIMIT = DAILY_DRAFT_MAIL_QUOTA - 5;
// Apps Script bu kodları göndermeden önce döndürür; ileti kesin çıkmamıştır.
const UNSENT_ERROR_CODES = new Set(['unauthorized', 'bad_request', 'quota']);
export const SUPPORTED_MAIL_LANGUAGES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);

const SUPPORTED_MAIL_LANGUAGE_SET = new Set(SUPPORTED_MAIL_LANGUAGES);
const DEFAULT_DRAFT_SUBJECT = 'Başvuru taslağınız kaydedildi · Application draft saved';
const DEFAULT_REMINDER_SUBJECT = 'Başvuru numaranız · Application number';

const MAIL_TEXT = Object.freeze({
  tr: { subject: 'Başvuru taslağınız kaydedildi', greeting: 'Merhaba,', intro: 'Başvuru taslağınız kaydedildi.', ref: 'Başvuru numaranız', student: 'Öğrenci numaranız', type: 'Başvuru türü', next: 'Başvurunuzu tamamlamak için portala girin:', login: 'Giriş için başvuru numaranız ve öğrenci numaranız gerekir. Lütfen bunları saklayın.', types: { initial: 'İlk başvuru', renewal: 'Yenileme', transition: 'Geçiş başvurusu' } },
  en: { subject: 'Application draft saved', greeting: 'Hello,', intro: 'Your application draft has been saved.', ref: 'Application number', student: 'Student number', type: 'Application type', next: 'To complete your application, open the portal:', login: 'To sign in you need your application number and student number. Please keep them safe.', types: { initial: 'Initial application', renewal: 'Renewal', transition: 'Transition application' } },
  ru: { subject: 'Черновик заявки сохранён', greeting: 'Здравствуйте!', intro: 'Черновик вашей заявки сохранён.', ref: 'Номер заявки', student: 'Номер студента', type: 'Тип заявки', next: 'Чтобы завершить заявку, откройте портал:', login: 'Для входа нужны номер заявки и номер студента. Пожалуйста, сохраните их.', types: { initial: 'Первичная заявка', renewal: 'Продление', transition: 'Заявка на переход' } },
  tk: { subject: 'Arzaňyzyň taslamasy saklandy', greeting: 'Salam,', intro: 'Arzaňyzyň taslamasy saklandy.', ref: 'Arzaňyzyň belgisi', student: 'Talyp belgisi', type: 'Arza görnüşi', next: 'Arzaňyzy tamamlamak üçin portala giriň:', login: 'Girmek üçin arzaňyzyň belgisi we talyp belgisi gerek. Olary saklaň.', types: { initial: 'Ilkinji arza', renewal: 'Täzeleme', transition: 'Geçiş arzasy' } },
  ar: { subject: 'تم حفظ مسودة طلبك', greeting: 'مرحبًا،', intro: 'تم حفظ مسودة طلبك.', ref: 'رقم الطلب', student: 'رقم الطالب', type: 'نوع الطلب', next: 'لإكمال طلبك، افتح البوابة:', login: 'للدخول تحتاج إلى رقم الطلب ورقم الطالب. احتفظ بهما.', types: { initial: 'طلب أولي', renewal: 'تجديد', transition: 'طلب انتقال' } }
});

const REMINDER_MAIL_TEXT = Object.freeze({
  tr: {
    subject: 'Başvuru numaranız',
    greeting: 'Merhaba,',
    intro: 'Aktif başvurunuza ait başvuru numaranız aşağıdadır.',
    ref: 'Başvuru numaranız',
    student: 'Öğrenci numaranız',
    next: 'Başvurunuza devam etmek için aşağıdaki bağlantıda başvuru numaranızı ve öğrenci numaranızı girin:',
    ignore: 'Bu işlemi siz istemediyseniz bu e-postayı yok sayabilirsiniz.',
    spam: 'E-posta birkaç dakika içinde görünmezse gereksiz (spam) klasörünü kontrol edin.'
  },
  en: {
    subject: 'Your application number',
    greeting: 'Hello,',
    intro: 'Here is the application number for your active application.',
    ref: 'Application number',
    student: 'Student number',
    next: 'To continue your application, enter your application number and student number at:',
    ignore: 'If you did not request this, you can safely ignore this email.',
    spam: 'If you do not see emails within a few minutes, please check your spam or junk folder.'
  },
  ru: {
    subject: 'Номер вашей заявки',
    greeting: 'Здравствуйте!',
    intro: 'Ниже указан номер вашей активной заявки.',
    ref: 'Номер заявки',
    student: 'Номер студента',
    next: 'Чтобы продолжить работу с заявкой, введите номер заявки и номер студента на странице:',
    ignore: 'Если вы не запрашивали это письмо, просто проигнорируйте его.',
    spam: 'Если письмо не появилось во входящих в течение нескольких минут, проверьте папку «Спам».'
  },
  tk: {
    subject: 'Arza belgiňiz',
    greeting: 'Salam,',
    intro: 'Işjeň arzaňyzyň belgisi aşakdadyr.',
    ref: 'Arzaňyzyň belgisi',
    student: 'Talyp belgisi',
    next: 'Arzaňyzy dowam etdirmek üçin aşakdaky baglanyşykda arza belgiňizi we talyp belgiňizi giriziň:',
    ignore: 'Bu amaly siz islemän bolsaňyz, bu haty üns bermän geçip bilersiňiz.',
    spam: 'Hat birnäçe minudyň içinde görünmese, gereksiz (spam) bukjasyny barlaň.'
  },
  ar: {
    subject: 'رقم طلبك',
    greeting: 'مرحبًا،',
    intro: 'فيما يلي رقم الطلب الخاص بطلبك النشط.',
    ref: 'رقم الطلب',
    student: 'رقم الطالب',
    next: 'لمتابعة طلبك، أدخل رقم الطلب ورقم الطالب عبر الرابط التالي:',
    ignore: 'إذا لم تطلب هذا الإجراء، يمكنك تجاهل هذا البريد الإلكتروني.',
    spam: 'إذا لم يصل البريد خلال بضع دقائق، يرجى التحقق من مجلد الرسائل غير المرغوب فيها (Spam).'
  }
});

/**
 * Geçerli desteklenen e-posta dilini döndürür; geçersiz veya eksik değerleri yok sayar.
 * @param {unknown} language İstemciden gelen dil değeri.
 * @returns {'tr'|'en'|'ru'|'tk'|'ar'|null} Doğrulanmış dil kodu veya null.
 */
export function normalizeMailLanguage(language) {
  if (typeof language !== 'string') return null;
  return SUPPORTED_MAIL_LANGUAGE_SET.has(language) ? language : null;
}

/** E-posta biçiminin gönderime uygun olup olmadığını denetler. */
export function isValidReferenceMailRecipient(email) {
  return typeof email === 'string' && EMAIL_PATTERN.test(email);
}

/** Başvuru numarası biçiminin e-posta şablonları için geçerli olup olmadığını denetler. */
export function isValidReferenceMailNumber(referenceNumber) {
  return typeof referenceNumber === 'string' && REFERENCE_PATTERN.test(referenceNumber);
}

/**
 * Reads the Apps Script mailer settings. Returns null unless both secrets are present and the
 * endpoint is an https Apps Script web app, so an unconfigured deployment simply skips mail.
 * @param {object} environment Worker bindings.
 * @returns {{token: string, endpoint: string}|null}
 */
export function readReferenceMailConfig(environment) {
  const token = environment?.REFERENCE_MAIL_TOKEN;
  if (typeof token !== 'string' || token.length < 32 || typeof environment?.REFERENCE_MAIL_ENDPOINT !== 'string') return null;
  let endpoint;
  try { endpoint = new URL(environment.REFERENCE_MAIL_ENDPOINT); } catch { return null; }
  const isAppsScriptWebApp = endpoint.protocol === 'https:' && endpoint.hostname === 'script.google.com'
    && endpoint.pathname.startsWith('/macros/s/') && !endpoint.username && !endpoint.password && !endpoint.search;
  return isAppsScriptWebApp ? { token, endpoint: endpoint.toString() } : null;
}

/**
 * Resolves the portal URL embedded in reference e-mails. Uses PORTAL_CANONICAL_ORIGIN when it is a
 * bare https origin without credentials, path, query or hash; otherwise falls back to the request origin.
 * @param {object} environment Worker bindings.
 * @param {string} requestUrl Incoming request URL.
 * @returns {string} Absolute portal entry URL.
 */
export function resolveMailPortalUrl(environment, requestUrl) {
  const rawOrigin = environment?.PORTAL_CANONICAL_ORIGIN;
  if (typeof rawOrigin === 'string' && rawOrigin.length > 0) {
    try {
      const parsed = new URL(rawOrigin);
      if (
        parsed.protocol === 'https:'
        && !parsed.username
        && !parsed.password
        && parsed.pathname === '/'
        && !parsed.search
        && !parsed.hash
        && rawOrigin.toLowerCase() === parsed.origin
      ) {
        return `${parsed.origin}/basvurum/`;
      }
    } catch {
      // Invalid canonical origin falls back to the request URL.
    }
  }
  return new URL('/basvurum/', requestUrl).href;
}

function formatDraftSection(labels, { referenceNumber, studentNumber, applicationType, portalUrl }) {
  return [
    labels.greeting,
    labels.intro,
    '',
    `${labels.ref}: ${referenceNumber}`,
    `${labels.student}: ${studentNumber}`,
    `${labels.type}: ${labels.types[applicationType] ?? labels.types.initial}`,
    '',
    `${labels.next} ${portalUrl}`,
    labels.login
  ].join('\n');
}

function formatReminderSection(labels, { referenceNumber, studentNumber, portalUrl }) {
  return [
    labels.greeting,
    labels.intro,
    '',
    `${labels.ref}: ${referenceNumber}`,
    `${labels.student}: ${studentNumber}`,
    '',
    `${labels.next} ${portalUrl}`,
    '',
    labels.ignore,
    labels.spam
  ].join('\n');
}

/**
 * Taslak kaydedildi e-postasını oluşturur. Geçerli bir dil verilirse yalnızca o dilde konu ve gövde
 * üretir; dil eksik veya geçersizse mevcut beş dilli birleşik gövdeyi ve konuyu döndürür.
 * @param {{referenceNumber: string, studentNumber: string, applicationType: string, portalUrl: string, language?: string|null}} input
 * @returns {{subject: string, text: string}} Mail subject and plain-text body.
 */
export function buildReferenceMail({ referenceNumber, studentNumber, applicationType, portalUrl, language = null }) {
  if (!REFERENCE_PATTERN.test(referenceNumber)) throw new TypeError('Invalid application reference.');
  if (typeof studentNumber !== 'string' || studentNumber.length === 0 || studentNumber.length > 64) {
    throw new TypeError('Invalid student number.');
  }
  const normalizedLanguage = normalizeMailLanguage(language);
  if (normalizedLanguage) {
    const labels = MAIL_TEXT[normalizedLanguage];
    return {
      subject: labels.subject,
      text: formatDraftSection(labels, { referenceNumber, studentNumber, applicationType, portalUrl })
    };
  }
  const sections = Object.values(MAIL_TEXT).map((labels) =>
    formatDraftSection(labels, { referenceNumber, studentNumber, applicationType, portalUrl })
  );
  return {
    subject: DEFAULT_DRAFT_SUBJECT,
    text: sections.join('\n\n---\n\n')
  };
}

/**
 * Başvuru numarası hatırlatma e-postasını düz metin olarak oluşturur. Geçerli dilde tek dilli, eksik veya
 * geçersiz dilde beş dilli birleşik gövde ve iki dilli konu üretir. Erişim kodu içermez; yön işaretçisi eklemez.
 * @param {{referenceNumber: string, studentNumber: string, portalUrl: string, language?: string|null}} input
 * @returns {{subject: string, text: string}} Konu ve düz metin e-posta gövdesi.
 */
export function buildReferenceReminderMail({ referenceNumber, studentNumber, portalUrl, language = null }) {
  if (!REFERENCE_PATTERN.test(referenceNumber)) throw new TypeError('Invalid application reference.');
  if (typeof studentNumber !== 'string' || studentNumber.length === 0 || studentNumber.length > 64) {
    throw new TypeError('Invalid student number.');
  }
  if (typeof portalUrl !== 'string' || portalUrl.length === 0) throw new TypeError('Invalid portal URL.');

  const normalizedLanguage = normalizeMailLanguage(language);
  if (normalizedLanguage) {
    const labels = REMINDER_MAIL_TEXT[normalizedLanguage];
    return {
      subject: labels.subject,
      text: formatReminderSection(labels, { referenceNumber, studentNumber, portalUrl })
    };
  }
  const sections = Object.values(REMINDER_MAIL_TEXT).map((labels) =>
    formatReminderSection(labels, { referenceNumber, studentNumber, portalUrl })
  );
  return {
    subject: DEFAULT_REMINDER_SUBJECT,
    text: sections.join('\n\n---\n\n')
  };
}

async function countGmailFallbackMails(database, nowSeconds) {
  const row = await database.prepare('SELECT COUNT(*) AS count FROM public_rate_limits WHERE endpoint = ? AND window_started_at > ?')
    .bind(GMAIL_FALLBACK_ENDPOINT, nowSeconds - GMAIL_WINDOW_SECONDS).first();
  return Number(row?.count || 0);
}

/**
 * Taslak ve hatırlatma e-posta kota kullanımını sayar; taslaklar 24 saatlik kayan pencereden,
 * hatırlatma e-postaları `public_rate_limits` üzerindeki sabit 24 saatlik küresel sayaçtan okunur.
 * Yedek olarak Gmail'den çıkan diğer bildirimler taslak payından düşülür.
 * @param {D1Database} database Cloudflare D1 bağlamı.
 * @param {string} [now] UTC ISO zaman damgası.
 * @returns {Promise<{draftSentCount: number, fallbackSentCount: number, recoverySentCount: number, totalSentCount: number, draftRemaining: number, recoveryRemaining: number, totalRemaining: number}>}
 */
export async function readMailQuotaStatus(database, now = new Date().toISOString()) {
  const timestampMs = Date.parse(now);
  const effectiveMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const cutoff = new Date(effectiveMs - 24 * 60 * 60 * 1000).toISOString();
  const nowSeconds = Math.floor(effectiveMs / 1000);
  const reminderHash = await hashRateLimitIdentity(REFERENCE_REMINDER_MAIL_DAILY_LIMIT.identity);
  const [draftRow, reminderRow, fallbackSentCount] = await Promise.all([
    database.prepare(`
      SELECT COUNT(*) AS count
      FROM application_reference_mails
      WHERE status = 'sent'
        AND sent_at IS NOT NULL
        AND datetime(sent_at) >= datetime(?)
        AND COALESCE(last_error_code, '') <> ?
    `).bind(cutoff, CLOUDFLARE_SENT_MARK).first(),
    createRateLimitRepository(database).peek({
      endpoint: REFERENCE_REMINDER_MAIL_DAILY_LIMIT.endpoint,
      requestKeyHash: reminderHash,
      nowSeconds,
      windowSeconds: REFERENCE_REMINDER_MAIL_DAILY_LIMIT.windowSeconds
    }),
    countGmailFallbackMails(database, nowSeconds)
  ]);
  const draftSentCount = Number(draftRow?.count || 0);
  // Engellenen denemeler request_count değerini 30 üstüne çıkarsa bile taslak bütçesinden düşmemek için üst sınır uygula.
  const recoverySentCount = Math.min(DAILY_RECOVERY_MAIL_QUOTA, Math.max(0, Number(reminderRow?.request_count || 0)));
  const totalSentCount = draftSentCount + fallbackSentCount + recoverySentCount;
  const totalRemaining = Math.max(0, DAILY_TOTAL_MAIL_QUOTA - totalSentCount);
  const draftRemaining = Math.min(totalRemaining, Math.max(0, DAILY_DRAFT_MAIL_QUOTA - draftSentCount - fallbackSentCount));
  const recoveryRemaining = Math.min(totalRemaining, Math.max(0, DAILY_RECOVERY_MAIL_QUOTA - recoverySentCount));
  return {
    draftSentCount,
    fallbackSentCount,
    recoverySentCount,
    totalSentCount,
    draftRemaining,
    recoveryRemaining,
    totalRemaining
  };
}

/**
 * Reserves one Gmail send for a notification that Cloudflare refused. The check and the write are one SQL
 * statement, so parallel requests cannot pass the shared limit; the 30 reminder sends stay untouched.
 * @param {object} environment Worker bindings.
 * @param {{requestKeyHash: string, now: string}} input Hashed identity of the mail and its UTC time.
 * @returns {Promise<{isReserved: boolean, errorCode: string|null}>}
 */
export async function reserveGmailFallbackSlot(environment, { requestKeyHash, now }) {
  if (!readReferenceMailConfig(environment)) return { isReserved: false, errorCode: 'unconfigured' };
  const nowMs = Date.parse(now);
  const nowSeconds = Math.floor(nowMs / 1000);
  const cutoffSeconds = nowSeconds - GMAIL_WINDOW_SECONDS;
  const result = await environment.DB.prepare(`
    INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count)
    SELECT ?, ?, ?, 1
    WHERE (SELECT COUNT(*) FROM public_rate_limits WHERE endpoint = ? AND window_started_at > ?)
        + (SELECT COUNT(*) FROM application_reference_mails
           WHERE status = 'sent' AND sent_at IS NOT NULL AND datetime(sent_at) >= datetime(?)
             AND COALESCE(last_error_code, '') <> ?) < ?
    ON CONFLICT(endpoint, request_key_hash) DO UPDATE SET
      window_started_at = excluded.window_started_at, updated_at = CURRENT_TIMESTAMP
    WHERE public_rate_limits.window_started_at <= ?
  `).bind(GMAIL_FALLBACK_ENDPOINT, requestKeyHash, nowSeconds, GMAIL_FALLBACK_ENDPOINT, cutoffSeconds,
    new Date(nowMs - GMAIL_WINDOW_SECONDS * 1000).toISOString(), CLOUDFLARE_SENT_MARK, GMAIL_FALLBACK_SHARED_LIMIT, cutoffSeconds).run();
  const isReserved = result?.meta?.changes === 1;
  return { isReserved, errorCode: isReserved ? null : 'quota' };
}

/** Gives back a reserved Gmail send after Apps Script confirmed that nothing was sent. */
export async function releaseGmailFallbackSlot(environment, { requestKeyHash, now }) {
  await environment.DB.prepare(`
    DELETE FROM public_rate_limits WHERE endpoint = ? AND request_key_hash = ? AND window_started_at = ?
  `).bind(GMAIL_FALLBACK_ENDPOINT, requestKeyHash, Math.floor(Date.parse(now) / 1000)).run();
}

/**
 * Sends one already reserved mail through the office Gmail account.
 * @param {object} environment Worker bindings.
 * @param {{to: string, subject: string, text: string}} message Recipient and plain-text content.
 * @param {{fetchImplementation?: Function}} [options] Test transport.
 * @returns {Promise<{status: 'sent'|'rejected'|'unknown', errorCode: string|null}>} `rejected` means nothing left Gmail.
 */
export async function sendGmailFallbackMail(environment, { to, subject, text }, { fetchImplementation } = {}) {
  const config = readReferenceMailConfig(environment);
  if (!config) return { status: 'rejected', errorCode: 'unconfigured' };
  try {
    const { status, errorCode } = await postToMailer(config, { to, subject, text },
      fetchImplementation || environment?.REFERENCE_MAIL_FETCH || fetch);
    if (status === 'sent') return { status, errorCode };
    return { status: UNSENT_ERROR_CODES.has(errorCode) ? 'rejected' : 'unknown', errorCode };
  } catch {
    return { status: 'unknown', errorCode: 'network' };
  }
}

/** Queues one reference mail per application. Existing rows are left unchanged. */
export async function enqueueReferenceMail(database, applicationId, now) {
  await database.prepare(`INSERT OR IGNORE INTO application_reference_mails
      (application_id, status, attempts, created_at, updated_at)
      VALUES (?, 'pending', 0, ?, ?)`).bind(applicationId, now, now).run();
}

async function postToMailer(config, payload, fetchImplementation) {
  const response = await fetchImplementation(config.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: config.token, ...payload }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const data = await response.json().catch(() => null);
  if (data?.ok === true) return { status: 'sent', errorCode: null };
  if (data?.error === 'quota' || response.status === 429) return { status: 'quota_deferred', errorCode: 'quota' };
  const errorCode = KNOWN_ERROR_CODES.has(data?.error) ? data.error : `http_${response.status}`;
  return { status: 'failed', errorCode };
}

async function postThroughGmail(config, message, fetchImplementation) {
  try {
    return await postToMailer(config, message, fetchImplementation);
  } catch {
    return { status: 'failed', errorCode: 'network' };
  }
}

/**
 * Sends one mail through Cloudflare; Gmail is used only when Cloudflare definitely refused it for a limit, plan or
 * setup reason. Without a Cloudflare setup the office Gmail account stays the only channel.
 * @param {object} environment Worker bindings.
 * @param {{to: string, subject: string, text: string}} message Recipient and plain-text content.
 * @param {{config: object|null, fetchImplementation: Function, hasGmailQuota: () => Promise<boolean>}} options
 * @returns {Promise<{status: 'sent'|'quota_deferred'|'failed', errorCode: string|null, channel: 'cloudflare'|'gmail'}>}
 */
async function sendReferenceMessage(environment, message, { config, fetchImplementation, hasGmailQuota }) {
  if (!isCloudflareMailReady(environment)) {
    return { ...await postThroughGmail(config, message, fetchImplementation), channel: 'gmail' };
  }
  let gmailOutcome = null;
  const sendFallback = async () => {
    gmailOutcome = await hasGmailQuota()
      ? await postThroughGmail(config, message, fetchImplementation)
      : { status: 'quota_deferred', errorCode: 'quota' };
    return gmailOutcome;
  };
  const outcome = await sendMail(environment, message, { sendFallback: config ? sendFallback : undefined });
  if (gmailOutcome) return { ...gmailOutcome, channel: 'gmail' };
  return { status: outcome.status === 'sent' ? 'sent' : 'failed', errorCode: outcome.errorCode, channel: 'cloudflare' };
}

/**
 * Sends one queued mail and records the outcome. Never throws for delivery problems.
 * @returns {Promise<{status: 'sent'|'quota_deferred'|'failed', channel: 'cloudflare'|'gmail'}>} Recorded outcome.
 */
async function deliverReferenceMail(environment, { config, applicationId, recipient, mail, now, fetchImplementation }) {
  const database = environment.DB;
  const outcome = await sendReferenceMessage(environment, { to: recipient, subject: mail.subject, text: mail.text }, {
    config, fetchImplementation,
    hasGmailQuota: async () => (await readMailQuotaStatus(database, now)).draftRemaining > 0
  });
  const isSent = outcome.status === 'sent';
  const code = isSent && outcome.channel === 'cloudflare' ? CLOUDFLARE_SENT_MARK : outcome.errorCode;
  // Kesin geçersiz alıcı kuyruktan yeniden denenmez; öğrenci adresini düzeltip ilerlerse yine gönderilir.
  const minimumAttempts = isPermanentMailRejection(outcome.errorCode) ? MAX_ATTEMPTS : 0;
  await database.prepare(`UPDATE application_reference_mails
      SET status = ?, attempts = MAX(attempts + 1, ?), last_error_code = ?, updated_at = ?, sent_at = ?
      WHERE application_id = ?`)
    .bind(outcome.status, minimumAttempts, code, now, isSent ? now : null, applicationId).run();
  return outcome;
}

function mailFromRow(row, portalUrl, language = null) {
  return buildReferenceMail({
    referenceNumber: row.reference_number,
    studentNumber: row.student_number,
    applicationType: row.application_route === 'transition' ? 'transition' : row.application_type,
    portalUrl,
    language
  });
}

/**
 * Called when an applicant saves a new draft. Queues and sends this application's mail, then retries a
 * few older deferred or failed mails. Any problem is contained so the draft itself still succeeds.
 * @param {object} environment Worker bindings.
 * @param {{applicationId: string, portalUrl: string, language?: string|null, now?: string, fetchImplementation?: Function}} input
 */
export async function sendDraftReferenceMail(environment, { applicationId, portalUrl, language = null, now = new Date().toISOString(), fetchImplementation } = {}) {
  try {
    const config = readReferenceMailConfig(environment);
    const database = environment.DB;
    const isCloudflareReady = isCloudflareMailReady(environment);
    if ((!config && !isCloudflareReady) || !database || typeof applicationId !== 'string') return;
    const transport = fetchImplementation || environment?.REFERENCE_MAIL_FETCH || fetch;

    const row = await database.prepare(`SELECT a.student_email, a.reference_number, a.application_type, a.application_route, s.student_number
        FROM applications a JOIN students s ON s.id = a.student_id WHERE a.id = ?`).bind(applicationId).first();
    if (!row || !EMAIL_PATTERN.test(row.student_email || '')) return;

    await enqueueReferenceMail(database, applicationId, now);
    const current = await database.prepare('SELECT status FROM application_reference_mails WHERE application_id = ?')
      .bind(applicationId).first();
    if (current?.status === 'sent') return;

    // Gmail'de ilk kayıt e-postaları kayan 24 saatte en fazla 70 gönderim yapar; 30 slot kurtarmaya ayrılır.
    // Cloudflare açıkken bu pay yalnızca yedek yola düşen iletilerde denetlenir.
    const quota = await readMailQuotaStatus(database, now);
    if (!isCloudflareReady && quota.draftRemaining <= 0) {
      await database.prepare(`UPDATE application_reference_mails
          SET status = 'quota_deferred', last_error_code = 'quota', updated_at = ?
          WHERE application_id = ? AND status <> 'sent'`)
        .bind(now, applicationId).run();
      return;
    }

    const outcome = await deliverReferenceMail(environment, {
      config, applicationId, recipient: row.student_email, mail: mailFromRow(row, portalUrl, language), now, fetchImplementation: transport
    });
    if (outcome.status === 'quota_deferred') return;

    let remainingDraftQuota = isCloudflareReady ? RETRY_BATCH_SIZE : quota.draftRemaining - (outcome.status === 'sent' ? 1 : 0);
    if (remainingDraftQuota <= 0) return;

    const retry = await database.prepare(`SELECT m.application_id, a.student_email, a.reference_number, a.application_type, a.application_route, s.student_number
        FROM application_reference_mails m
        JOIN applications a ON a.id = m.application_id
        JOIN students s ON s.id = a.student_id
        WHERE m.status IN ('quota_deferred', 'failed') AND m.attempts < ? AND m.application_id != ?
        ORDER BY m.updated_at LIMIT ?`).bind(MAX_ATTEMPTS, applicationId, Math.min(RETRY_BATCH_SIZE, remainingDraftQuota)).all();
    for (const retryRow of retry.results || []) {
      if (remainingDraftQuota <= 0) break;
      if (!EMAIL_PATTERN.test(retryRow.student_email || '') || !REFERENCE_PATTERN.test(retryRow.reference_number)) continue;
      // Kuyruk gönderilirken araya giren yedek bildirimler de aynı 70'lik paydan düşer.
      if (!isCloudflareReady) {
        const newFallbackCount = await countGmailFallbackMails(database, Math.floor(Date.parse(now) / 1000)) - quota.fallbackSentCount;
        if (remainingDraftQuota - newFallbackCount <= 0) break;
      }
      const retryOutcome = await deliverReferenceMail(environment, {
        config, applicationId: retryRow.application_id, recipient: retryRow.student_email,
        mail: mailFromRow(retryRow, portalUrl), now: new Date().toISOString(), fetchImplementation: transport
      });
      if (retryOutcome.status !== 'sent') break;
      remainingDraftQuota -= 1;
    }
  } catch {
    console.warn('reference_mail_skipped');
  }
}

/**
 * Başvuru numarası hatırlatma e-postasını gönderir. Gönderim hatasında asla hata fırlatmaz; uç noktanın 202 yanıtını bozmaz.
 * @param {object} environment Worker bağlamı.
 * @param {{recipient: string, referenceNumber: string, studentNumber: string, portalUrl: string, language?: string|null, fetchImplementation?: Function, reserveGmailQuota?: () => Promise<boolean>}} input
 *   `reserveGmailQuota`, Cloudflare reddettiğinde Gmail'in günlük hatırlatma payından bir hak alır.
 * @returns {Promise<{status: 'sent'|'quota_deferred'|'failed'|'skipped', errorCode: string|null}>}
 */
export async function sendReferenceReminderMail(environment, { recipient, referenceNumber, studentNumber, portalUrl, language = null, fetchImplementation, reserveGmailQuota = async () => false } = {}) {
  try {
    const config = readReferenceMailConfig(environment);
    const isConfigured = Boolean(config) || isCloudflareMailReady(environment);
    if (!isConfigured || !EMAIL_PATTERN.test(recipient || '')) {
      return { status: 'skipped', errorCode: isConfigured ? 'invalid_recipient' : 'unconfigured' };
    }
    const transport = fetchImplementation || environment?.REFERENCE_MAIL_FETCH || fetch;
    const mail = buildReferenceReminderMail({ referenceNumber, studentNumber, portalUrl, language });
    const { status, errorCode } = await sendReferenceMessage(environment, { to: recipient, subject: mail.subject, text: mail.text }, {
      config, fetchImplementation: transport, hasGmailQuota: reserveGmailQuota
    });
    return { status, errorCode };
  } catch {
    console.warn('reference_reminder_mail_skipped');
    return { status: 'failed', errorCode: 'network' };
  }
}
