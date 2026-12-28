/**
 * Başvuru Göç İdaresine iletilince ve Göç İdaresi onaylayınca öğrenciye başvuru numaralı kısa bir e-posta gönderir.
 * Her başvuruya her durum için bir kez gider. Kuyruk `notifications` ve `notification_outbox` tablolarındadır; adres ve
 * gövde saklanmaz, loglanmaz.
 */
import { suggestLanguageForNationality } from '../../shared/missingDocumentMessage.js';
import { createRateLimitRepository } from '../repositories/d1/rateLimitRepository.js';
import { consumePublicRateLimit } from '../security/requestRateLimit.js';
import { isCloudflareMailReady, isPermanentMailRejection, sendMail } from './mailSender.js';
import { isValidReferenceMailNumber, isValidReferenceMailRecipient, normalizeMailLanguage } from './referenceMailService.js';

const BATCH_SIZE = 10;
const MAX_ATTEMPTS = 5;
const LEASE_SECONDS = 300;
const HOUR_SECONDS = 3600;
const RETRY_DELAYS_SECONDS = Object.freeze([300, 1800, 2 * HOUR_SECONDS, 6 * HOUR_SECONDS]);
// Hesabın gönderim sınırı doldu: iletinin kusuru değildir, deneme hakkından düşülmez.
const LIMIT_ERROR_CODES = new Set(['E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED']);

// Toplu durum değişikliği, başvuru numarası ve hatırlatma e-postalarının hesap payını tüketmesin diye ayrı sınır.
export const MIGRATION_MAIL_DAILY_LIMIT = Object.freeze({
  endpoint: 'migration-mail-daily', identity: 'global', maxRequests: 100, windowSeconds: 86_400
});

/**
 * `undoneFrom`: bu durumlardan gelen geçiş bir geri almadır, haber değildir.
 * `stillTrueIn`: e-posta beklerken başvuru bu durumlardan çıktıysa cümle artık doğru değildir.
 */
const MAIL_STATUSES = Object.freeze({
  sent_to_migration: Object.freeze({
    template: 'migration_mail_sent',
    undoneFrom: Object.freeze(['migration_approved', 'completed', 'rejected']),
    stillTrueIn: Object.freeze(['sent_to_migration']),
    syncStates: Object.freeze(['reviewing', 'missing_documents'])
  }),
  migration_approved: Object.freeze({
    template: 'migration_mail_approved',
    undoneFrom: Object.freeze(['completed']),
    stillTrueIn: Object.freeze(['migration_approved', 'completed']),
    syncStates: Object.freeze(['approved'])
  })
});
const TEMPLATES = Object.freeze(Object.values(MAIL_STATUSES).map(({ template }) => template));
const STATUS_BY_TEMPLATE = new Map(Object.entries(MAIL_STATUSES).map(([status, { template }]) => [template, status]));

const MAIL_TEXT = Object.freeze({
  tr: {
    greeting: 'Merhaba,', reference: 'Başvuru numaranız',
    sent_to_migration: 'Başvurunuz Göç İdaresine iletildi', migration_approved: 'Göç İdaresi başvurunuzu onayladı'
  },
  en: {
    greeting: 'Hello,', reference: 'Your application number',
    sent_to_migration: 'Your application has been forwarded to the Migration Authority',
    migration_approved: 'The Migration Authority has approved your application'
  },
  ru: {
    greeting: 'Здравствуйте!', reference: 'Номер вашей заявки',
    sent_to_migration: 'Ваша заявка передана в Миграционное управление',
    migration_approved: 'Миграционное управление одобрило вашу заявку'
  },
  tk: {
    greeting: 'Salam,', reference: 'Arzaňyzyň belgisi',
    sent_to_migration: 'Arzaňyz Migrasiýa edarasyna iberildi', migration_approved: 'Migrasiýa edarasy arzaňyzy tassyklady'
  },
  ar: {
    greeting: 'مرحبًا،', reference: 'رقم طلبك',
    sent_to_migration: 'تم إرسال طلبك إلى إدارة الهجرة', migration_approved: 'وافقت إدارة الهجرة على طلبك'
  }
});

/** The mail is a separate switch and never leaves an environment without the Cloudflare mail setup. */
export function isMigrationMailEnabled(environment) {
  return environment?.MIGRATION_MAIL_ENABLED === 'true' && isCloudflareMailReady(environment) && Boolean(environment.DB);
}

/**
 * Builds the plain-text mail: one sentence and the application number, nothing else.
 * @param {{language: string, status: 'sent_to_migration'|'migration_approved', referenceNumber: string}} input
 * @returns {{subject: string, text: string}} Mail subject and body.
 * @throws {TypeError} When the language, status or number is not supported.
 */
export function buildMigrationMail({ language, status, referenceNumber }) {
  const labels = Object.hasOwn(MAIL_TEXT, language) ? MAIL_TEXT[language] : null;
  if (!labels || !Object.hasOwn(MAIL_STATUSES, status)) throw new TypeError('Unsupported migration mail.');
  if (!isValidReferenceMailNumber(referenceNumber)) throw new TypeError('Invalid application reference.');
  return {
    subject: labels[status],
    text: [labels.greeting, `${labels[status]}.`, `${labels.reference}: ${referenceNumber}`].join('\n')
  };
}

function addSeconds(now, seconds) {
  return new Date(Date.parse(now) + seconds * 1000).toISOString();
}

function placeholders(values) {
  return values.map(() => '?').join(', ');
}

function readMailKey(status, applicationId) {
  return `migration-mail:${status}:${applicationId}`;
}

/**
 * Queues the mail of one stored transition. The key is unique, so a repeated transition adds nothing; an application
 * that was in this status before (also before this mail existed) gets none.
 */
async function enqueueMail(database, { applicationId, previousStatus, status, requestId, now }) {
  const { template, undoneFrom, syncStates } = MAIL_STATUSES[status];
  if (undoneFrom.includes(previousStatus)) return;
  const application = await database.prepare(`
    SELECT applications.student_email, applications.reference_number, applications.nationality,
           notification_preferences.whatsapp_consent_language AS chosen_language
    FROM applications
    LEFT JOIN notification_preferences ON notification_preferences.application_id = applications.id
    WHERE applications.id = ?
  `).bind(applicationId).first();
  if (!isValidReferenceMailRecipient(application?.student_email) || !isValidReferenceMailNumber(application.reference_number)) return;

  const key = readMailKey(status, applicationId);
  const language = normalizeMailLanguage(application.chosen_language) ?? suggestLanguageForNationality(application.nationality);
  await database.batch([
    database.prepare(`
      INSERT OR IGNORE INTO notifications (id, application_id, channel, template_key, language, is_manual, created_at)
      SELECT ?, applications.id, 'email', ?, ?, 0, ?
      FROM applications
      WHERE applications.id = ?
        AND NOT EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id)
        AND NOT EXISTS (
          SELECT 1 FROM audit_events
          WHERE audit_events.application_id = applications.id AND audit_events.request_id <> ?
            AND ((event_type = 'staff.application_status_changed'
                  AND json_extract(safe_metadata_json, '$.applicationStatus') = ?)
              OR (event_type = 'staff.yoksis_sync_applied'
                  AND json_extract(safe_metadata_json, '$.targetState') IN (${placeholders(syncStates)})))
        )
    `).bind(key, template, language, now, applicationId, requestId, status, ...syncStates),
    database.prepare(`
      INSERT OR IGNORE INTO notification_outbox (id, notification_id, idempotency_key, status, next_attempt_at, created_at, updated_at)
      SELECT ?, id, ?, 'pending', ?, ?, ? FROM notifications WHERE id = ?
    `).bind(key, key, now, now, now, key),
    // The status was undone before the mail left, and is set again now: this is still the first mail.
    database.prepare(`
      UPDATE notification_outbox
      SET status = 'pending', attempt_count = 0, next_attempt_at = ?, last_error_code = NULL, updated_at = ?
      WHERE idempotency_key = ? AND status = 'dead' AND last_error_code = 'status_changed'
    `).bind(now, now, key)
  ]);
}

async function claimNextMail(database, now) {
  const leaseToken = crypto.randomUUID();
  const { results } = await database.prepare(`
    UPDATE notification_outbox
    SET status = 'processing', locked_at = ?, lease_token = ?, dispatch_started_at = NULL, updated_at = ?
    WHERE id = (
      SELECT outbox.id FROM notification_outbox AS outbox
      JOIN notifications ON notifications.id = outbox.notification_id
      WHERE notifications.template_key IN (${placeholders(TEMPLATES)})
        AND ((outbox.status IN ('pending', 'retry') AND outbox.next_attempt_at <= ?)
          OR (outbox.status = 'processing' AND outbox.locked_at <= ? AND outbox.dispatch_started_at IS NULL))
      ORDER BY outbox.next_attempt_at, outbox.created_at LIMIT 1
    )
    RETURNING id, attempt_count
  `).bind(now, leaseToken, now, ...TEMPLATES, now, addSeconds(now, -LEASE_SECONDS)).all();
  return results?.[0] ? { ...results[0], leaseToken } : null;
}

/** A send that was interrupted may have left, so it is never repeated. */
async function closeInterruptedMails(database, now) {
  await database.prepare(`
    UPDATE notification_outbox
    SET status = 'dead', last_error_code = 'outcome_unknown', locked_at = NULL, lease_token = NULL, updated_at = ?
    WHERE status = 'processing' AND dispatch_started_at IS NOT NULL AND locked_at <= ?
      AND notification_id IN (SELECT id FROM notifications WHERE template_key IN (${placeholders(TEMPLATES)}))
  `).bind(now, addSeconds(now, -LEASE_SECONDS), ...TEMPLATES).run();
}

async function finishMail(database, mail, { status, errorCode = null, now, nextAttemptAt = now, attemptCount = mail.attempt_count }) {
  const isSent = status === 'sent';
  const notificationStatus = isSent ? 'sent' : status === 'dead' ? 'failed' : 'queued';
  await database.batch([
    database.prepare(`
      UPDATE notifications
      SET status = ?, provider_status = ?, attempt_count = ?, last_error_code = ?, sent_at = ?, failed_at = ?
      WHERE id = (SELECT notification_id FROM notification_outbox WHERE id = ? AND lease_token = ?)
    `).bind(notificationStatus, isSent ? 'sent' : 'not_sent', attemptCount, errorCode, isSent ? now : null,
      status === 'dead' ? now : null, mail.id, mail.leaseToken),
    database.prepare(`
      UPDATE notification_outbox
      SET status = ?, attempt_count = ?, next_attempt_at = ?, last_error_code = ?, locked_at = NULL, lease_token = NULL, updated_at = ?
      WHERE id = ? AND lease_token = ?
    `).bind(status, attemptCount, nextAttemptAt, errorCode, now, mail.id, mail.leaseToken)
  ]);
}

/** @returns {Promise<'continue'|'stop'>} 'stop' when no further mail can leave for now. */
async function deliverMail(environment, mail, now) {
  const database = environment.DB;
  const row = await database.prepare(`
    SELECT notifications.template_key, notifications.language, applications.status, applications.student_email,
           applications.reference_number,
           EXISTS (SELECT 1 FROM application_deletions WHERE application_id = applications.id) AS is_deleted
    FROM notification_outbox
    JOIN notifications ON notifications.id = notification_outbox.notification_id
    JOIN applications ON applications.id = notifications.application_id
    WHERE notification_outbox.id = ?
  `).bind(mail.id).first();
  const status = STATUS_BY_TEMPLATE.get(row?.template_key);
  const { stillTrueIn } = MAIL_STATUSES[status];
  if (row.is_deleted || !isValidReferenceMailRecipient(row.student_email) || !isValidReferenceMailNumber(row.reference_number)) {
    await finishMail(database, mail, { status: 'dead', errorCode: 'no_recipient', now });
    return 'continue';
  }
  if (!stillTrueIn.includes(row.status)) {
    await finishMail(database, mail, { status: 'dead', errorCode: 'status_changed', now });
    return 'continue';
  }
  const hasQuota = await consumePublicRateLimit(createRateLimitRepository(database), {
    ...MIGRATION_MAIL_DAILY_LIMIT, nowSeconds: Math.floor(Date.parse(now) / 1000)
  });
  if (!hasQuota) {
    await finishMail(database, mail, { status: 'retry', errorCode: 'quota', now, nextAttemptAt: addSeconds(now, HOUR_SECONDS) });
    return 'stop';
  }
  // Checked once more in the same statement that marks the start: a status undone meanwhile sends nothing.
  const started = await database.prepare(`
    UPDATE notification_outbox SET dispatch_started_at = ?, updated_at = ?
    WHERE id = ? AND lease_token = ? AND status = 'processing' AND EXISTS (
      SELECT 1 FROM notifications JOIN applications ON applications.id = notifications.application_id
      WHERE notifications.id = notification_outbox.notification_id AND applications.status IN (${placeholders(stillTrueIn)})
    )
  `).bind(now, now, mail.id, mail.leaseToken, ...stillTrueIn).run();
  if (started?.meta?.changes !== 1) {
    await finishMail(database, mail, { status: 'dead', errorCode: 'status_changed', now });
    return 'continue';
  }

  // No Gmail fallback: it would use up the daily share of the application number mails.
  const outcome = await sendMail(environment, {
    to: row.student_email, ...buildMigrationMail({ language: row.language, status, referenceNumber: row.reference_number })
  });
  const attemptCount = mail.attempt_count + 1;
  if (outcome.status === 'sent') {
    await finishMail(database, mail, { status: 'sent', now, attemptCount });
    return 'continue';
  }
  if (outcome.status === 'rejected' && LIMIT_ERROR_CODES.has(outcome.errorCode)) {
    await finishMail(database, mail, { status: 'retry', errorCode: outcome.errorCode, now, nextAttemptAt: addSeconds(now, HOUR_SECONDS) });
    return 'stop';
  }
  // An uncertain result may have been delivered; repeating it could send a second mail.
  const canRetry = outcome.status === 'rejected' && !isPermanentMailRejection(outcome.errorCode) && attemptCount < MAX_ATTEMPTS;
  await finishMail(database, mail, {
    status: canRetry ? 'retry' : 'dead', errorCode: outcome.errorCode ?? 'unclassified', now, attemptCount,
    nextAttemptAt: canRetry ? addSeconds(now, RETRY_DELAYS_SECONDS[attemptCount - 1]) : now
  });
  return 'continue';
}

/**
 * Sends the mails that are due. Runs after a transition and in the scheduled job. Never throws.
 * @param {object} environment Worker bindings.
 * @param {{now?: string}} [options]
 * @returns {Promise<number>} Number of handled mails.
 */
export async function runMigrationMailBatch(environment, { now = new Date().toISOString() } = {}) {
  let handled = 0;
  try {
    if (!isMigrationMailEnabled(environment)) return handled;
    await closeInterruptedMails(environment.DB, now);
    while (handled < BATCH_SIZE) {
      const mail = await claimNextMail(environment.DB, now);
      if (!mail) break;
      handled += 1;
      if (await deliverMail(environment, mail, now) === 'stop') break;
    }
  } catch (error) {
    console.warn('migration_mail_skipped', { errorName: error?.name || 'UnknownError' });
  }
  return handled;
}

async function queueAndSend(environment, transitions, { requestId, now }) {
  for (const transition of transitions) {
    try {
      await enqueueMail(environment.DB, { ...transition, requestId, now });
    } catch (error) {
      console.warn('migration_mail_skipped', { errorName: error?.name || 'UnknownError' });
    }
  }
  await runMigrationMailBatch(environment, { now });
}

/**
 * Tells students about stored status changes. Call it only after the change was saved. It never throws, and with an
 * execution context the staff response does not wait for it.
 * @param {object} environment Worker bindings.
 * @param {{applicationId: string, previousStatus: string, status: string}[]} transitions Saved online transitions.
 * @param {{requestId: string, executionContext?: object|null, now?: string}} options `requestId` is that of the audit row.
 * @returns {Promise<void>}
 */
export async function notifyMigrationStatuses(environment, transitions, { requestId, executionContext = null, now = new Date().toISOString() }) {
  const relevant = transitions.filter(({ previousStatus, status }) => Object.hasOwn(MAIL_STATUSES, status) && previousStatus !== status);
  if (relevant.length === 0 || !isMigrationMailEnabled(environment)) return;
  const task = queueAndSend(environment, relevant, { requestId, now });
  if (typeof executionContext?.waitUntil === 'function') executionContext.waitUntil(task);
  else await task;
}
