import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { createD1Repositories } from '../src/server/repositories/d1/index.js';
import { consumeCloudflareReminderQuota, consumeReferenceReminderMailQuota } from '../src/server/services/accessRecoveryService.js';
import {
  DAILY_DRAFT_MAIL_QUOTA, REFERENCE_REMINDER_CLOUDFLARE_DAILY_LIMIT, REFERENCE_REMINDER_MAIL_DAILY_LIMIT,
  readMailQuotaStatus, reserveGmailFallbackSlot, sendDraftReferenceMail, sendReferenceReminderMail
} from '../src/server/services/referenceMailService.js';
import { createNotificationFixture } from './helpers/notification-fixtures.js';

const SENDER = 'bildirim@example.invalid';
const RECIPIENT = 'student@example.invalid';
const PORTAL_URL = 'https://portal.test/basvurum/';
const REMINDER = { recipient: RECIPIENT, referenceNumber: 'ITU-7K9M-4X2P', studentNumber: 'SYN-001', portalUrl: PORTAL_URL, language: 'tr' };

/** Her iki kanalı kaydeden sahte ortam. `codes` sırayla Cloudflare hata kodudur; boşsa ileti kabul edilir. */
async function createFixture({ codes = [], gmail = { ok: true }, ...overrides } = {}) {
  const fixture = await createNotificationFixture();
  const cloudflareCalls = [];
  const gmailCalls = [];
  const environment = {
    ...fixture.environment,
    MAIL_SENDER_ADDRESS: SENDER,
    EMAIL: {
      async send(message) {
        cloudflareCalls.push(message);
        const code = codes.shift();
        if (code) throw Object.assign(new Error('synthetic'), { code });
      }
    },
    REFERENCE_MAIL_TOKEN: 't'.repeat(40),
    REFERENCE_MAIL_ENDPOINT: 'https://script.google.com/macros/s/AKfycbTestDeployment/exec',
    REFERENCE_MAIL_FETCH: async (_url, init) => { gmailCalls.push(JSON.parse(init.body)); return Response.json(gmail); },
    ...overrides
  };
  const sendDraft = (now) => sendDraftReferenceMail(environment, { applicationId: fixture.applicationId, portalUrl: PORTAL_URL, language: 'tr', now });
  const readRow = (id = fixture.applicationId) => fixture.database.prepare(
    'SELECT status, attempts, last_error_code, sent_at FROM application_reference_mails WHERE application_id = ?').bind(id).first();
  return { ...fixture, environment, cloudflareCalls, gmailCalls, sendDraft, readRow };
}

function seedMails(database, count, { status = 'sent', code = null, attempts = 1, at = new Date().toISOString(), prefix = 'seed' } = {}) {
  for (let index = 0; index < count; index += 1) {
    const id = `${prefix}-${index}`;
    const suffix = String(index).padStart(2, '0').replaceAll('0', 'A').replaceAll('1', 'B');
    database.prepare('INSERT INTO students (id, student_number, normalized_student_number) VALUES (?, ?, ?)').bind(id, id, id).run();
    database.prepare(`INSERT INTO applications (id, student_id, application_type, status, student_email, reference_number)
      VALUES (?, ?, 'initial', 'draft', ?, ?)`).bind(id, id, RECIPIENT, `ITU-SEED-ZZ${suffix}`).run();
    database.prepare(`INSERT INTO application_reference_mails (application_id, status, attempts, last_error_code, created_at, updated_at, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(id, status, attempts, code, at, at, status === 'sent' ? at : null).run();
  }
}

test('the application number goes through Cloudflare once and does not use the Gmail quota', async () => {
  const fixture = await createFixture();
  await fixture.sendDraft();
  await fixture.sendDraft();
  assert.equal(fixture.cloudflareCalls.length, 1);
  assert.equal(fixture.gmailCalls.length, 0);
  const [message] = fixture.cloudflareCalls;
  assert.equal(message.to, RECIPIENT);
  assert.equal(message.from.email, SENDER);
  assert.equal(message.subject, 'Başvuru taslağınız kaydedildi');
  assert.match(message.text, /ITU-/);
  assert.equal((await fixture.readRow()).status, 'sent');
  assert.equal((await readMailQuotaStatus(fixture.database)).draftSentCount, 0);
});

test('a full Gmail quota no longer stops the application number', async () => {
  const fixture = await createFixture();
  seedMails(fixture.database, DAILY_DRAFT_MAIL_QUOTA);
  await fixture.sendDraft();
  assert.equal(fixture.cloudflareCalls.length, 1);
  assert.equal((await fixture.readRow()).status, 'sent');
});

test('mails sent by Cloudflare do not use up the shared Gmail fallback slots', async () => {
  const fixture = await createFixture();
  seedMails(fixture.database, DAILY_DRAFT_MAIL_QUOTA, { code: 'via_cloudflare' });
  const slot = await reserveGmailFallbackSlot(fixture.environment, { requestKeyHash: 'a'.repeat(64), now: new Date().toISOString() });
  assert.equal(slot.isReserved, true);
});

test('a limit refusal uses Gmail and counts against its quota', async () => {
  const fixture = await createFixture({ codes: ['E_DAILY_LIMIT_EXCEEDED'] });
  await fixture.sendDraft();
  assert.equal(fixture.gmailCalls.length, 1);
  const row = await fixture.readRow();
  assert.equal(row.status, 'sent');
  assert.equal(row.last_error_code, null);
  assert.equal((await readMailQuotaStatus(fixture.database)).draftSentCount, 1);
});

test('when both channels are full the mail waits and the next draft event sends it', async () => {
  const fixture = await createFixture({ codes: ['E_DAILY_LIMIT_EXCEEDED'] });
  seedMails(fixture.database, DAILY_DRAFT_MAIL_QUOTA);
  await fixture.sendDraft();
  assert.equal(fixture.gmailCalls.length, 0);
  assert.equal((await fixture.readRow()).status, 'quota_deferred');
  await fixture.sendDraft();
  assert.equal((await fixture.readRow()).status, 'sent');
});

test('without a Gmail setup a Cloudflare limit refusal stays in the retry queue', async () => {
  const fixture = await createFixture({ codes: ['E_DAILY_LIMIT_EXCEEDED'], REFERENCE_MAIL_TOKEN: undefined });
  await fixture.sendDraft();
  const row = await fixture.readRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 1);
});

test('a refused recipient is neither sent through Gmail nor retried by later drafts', async () => {
  const fixture = await createFixture({ codes: ['E_RECIPIENT_SUPPRESSED'] });
  await fixture.sendDraft();
  assert.equal(fixture.gmailCalls.length, 0);
  const row = await fixture.readRow();
  assert.equal(row.status, 'failed');
  assert.equal(row.attempts, 5);
});

test('an uncertain Cloudflare result does not send a second mail through Gmail at once', async () => {
  const fixture = await createFixture({ codes: ['E_INTERNAL_SERVER_ERROR'] });
  await fixture.sendDraft();
  assert.equal(fixture.gmailCalls.length, 0);
  assert.equal((await fixture.readRow()).status, 'failed');
});

test('a new draft retries at most 20 waiting mails through Cloudflare', async () => {
  const fixture = await createFixture();
  seedMails(fixture.database, 25, { status: 'failed', code: 'network' });
  await fixture.sendDraft();
  assert.equal(fixture.cloudflareCalls.length, 21);
  assert.equal(fixture.gmailCalls.length, 0);
});

test('the reminder uses Gmail only after a Cloudflare refusal and only with a reserved slot', async () => {
  const sent = await createFixture();
  let reservations = 0;
  const reserveGmailQuota = async () => { reservations += 1; return true; };
  assert.deepEqual(await sendReferenceReminderMail(sent.environment, { ...REMINDER, reserveGmailQuota }), { status: 'sent', errorCode: null });
  assert.equal(sent.cloudflareCalls.length, 1);
  assert.equal(reservations, 0);

  const refused = await createFixture({ codes: ['E_DAILY_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED'] });
  assert.equal((await sendReferenceReminderMail(refused.environment, { ...REMINDER, reserveGmailQuota })).status, 'sent');
  assert.equal(refused.gmailCalls.length, 1);
  assert.equal(reservations, 1);
  assert.equal((await sendReferenceReminderMail(refused.environment, { ...REMINDER, reserveGmailQuota: async () => false })).status, 'quota_deferred');
  assert.equal(refused.gmailCalls.length, 1);
});

test('the reminder endpoint works with the Gmail quota used up and keeps its own daily limit', async () => {
  const fixture = await createFixture();
  const { rateLimits } = createD1Repositories(fixture.database);
  const nowSeconds = Math.floor(Date.now() / 1000);
  for (let index = 0; index < REFERENCE_REMINDER_MAIL_DAILY_LIMIT.maxRequests; index += 1) {
    await consumeReferenceReminderMailQuota(rateLimits, { nowSeconds });
  }
  const request = (ip) => worker.fetch(new Request('https://portal.test/api/application-recovery/email', {
    method: 'POST', headers: { Origin: 'https://portal.test', 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ student_number: 'NOTIF-001', language: 'tr' })
  }), fixture.environment, {});
  assert.equal((await request('198.51.100.1')).status, 202);
  assert.equal(fixture.cloudflareCalls.length, 1);

  for (let index = 1; index < REFERENCE_REMINDER_CLOUDFLARE_DAILY_LIMIT.maxRequests; index += 1) {
    await consumeCloudflareReminderQuota(rateLimits, { nowSeconds });
  }
  assert.equal((await request('198.51.100.2')).status, 202);
  assert.equal(fixture.cloudflareCalls.length, 1);
  assert.equal(fixture.gmailCalls.length, 0);
});
