import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { listApplicationDocumentPolicies } from '../src/server/domain/documentPolicy.js';
import { MAIL_SENDER_NAME, sendMail } from '../src/server/services/mailSender.js';
import { DAILY_DRAFT_MAIL_QUOTA, DAILY_RECOVERY_MAIL_QUOTA, GMAIL_FALLBACK_SHARED_LIMIT, readMailQuotaStatus, reserveGmailFallbackSlot, sendDraftReferenceMail } from '../src/server/services/referenceMailService.js';
import { buildResubmissionMail, sendResubmissionRequestMail } from '../src/server/services/resubmissionMailService.js';
import { createNotificationFixture, notificationRequest } from './helpers/notification-fixtures.js';

const PORTAL_URL = 'https://portal.test/basvurum/';
const SENDER = 'bildirim@example.invalid';
const RECIPIENT = 'student@example.invalid';
const NOW = '2026-12-22T09:00:00.000Z';
const REASON = 'Sentetik personel notu';

function hoursAfter(hours) {
  return new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
}

function cloudflareError(code) {
  return Object.assign(new Error('synthetic'), code ? { code } : {});
}

/** Cloudflare ve Gmail çağrılarını kaydeden sahte ortam; hiçbir gerçek ileti çıkmaz. */
async function createMailFixture({ cloudflare = async () => ({ messageId: 'synthetic' }), gmail = { ok: true }, ...overrides } = {}) {
  const fixture = await createNotificationFixture();
  await fixture.database.prepare("UPDATE applications SET status = 'resubmission_required' WHERE id = ?").bind(fixture.applicationId).run();
  const cloudflareCalls = [];
  const gmailCalls = [];
  const environment = {
    ...fixture.environment,
    RESUBMISSION_MAIL_ENABLED: 'true',
    MAIL_SENDER_ADDRESS: SENDER,
    EMAIL: { async send(message) { cloudflareCalls.push(message); return cloudflare(message); } },
    REFERENCE_MAIL_TOKEN: 't'.repeat(40),
    REFERENCE_MAIL_ENDPOINT: 'https://script.google.com/macros/s/AKfycbTestDeployment/exec',
    REFERENCE_MAIL_FETCH: async (_url, init) => {
      gmailCalls.push(JSON.parse(init.body));
      if (gmail instanceof Error) throw gmail;
      return Response.json(gmail);
    },
    ...overrides
  };
  const send = (now = NOW) => sendResubmissionRequestMail(environment, { applicationId: fixture.applicationId, portalUrl: PORTAL_URL, now });
  return { ...fixture, environment, cloudflareCalls, gmailCalls, send };
}

async function setNationality({ database, applicationId }, nationality) {
  await database.prepare('UPDATE applications SET nationality = ? WHERE id = ?')
    .bind(nationality, applicationId).run();
}

async function seedSentDraftMails({ database, applicationId }, count, sentAt) {
  const { student_id: studentId } = await database.prepare('SELECT student_id FROM applications WHERE id = ?').bind(applicationId).first();
  const columns = (await database.prepare('PRAGMA table_info(applications)').all()).results.map(({ name }) => name);
  for (let index = 0; index < count; index += 1) {
    const id = `synthetic-draft-${index}`;
    const values = columns.map((name) => ({ id: '?', reference_number: '?', status: "'cancelled'" })[name] ?? name);
    await database.prepare(`INSERT INTO applications (${columns.join(', ')}) SELECT ${values.join(', ')} FROM applications WHERE id = ? AND student_id = ?`)
      .bind(id, `ITU-SYN2-${String(index).padStart(4, '0').replaceAll('0', 'A').replaceAll('1', 'B')}`, applicationId, studentId).run();
    await database.prepare(`INSERT INTO application_reference_mails (application_id, status, attempts, created_at, updated_at, sent_at)
      VALUES (?, 'sent', 1, ?, ?, ?)`).bind(id, sentAt, sentAt, sentAt).run();
  }
}

test('the notice contains only the request and the tracking link in each of the five languages', () => {
  const subjects = new Set();
  for (const language of ['tr', 'en', 'ru', 'tk', 'ar']) {
    const mail = buildResubmissionMail({ language, portalUrl: PORTAL_URL });
    assert.ok(mail.text.split('\n').includes(PORTAL_URL));
    assert.equal(mail.text.match(/https?:/g).length, 1);
    assert.doesNotMatch(mail.text, /<|ITU-|pasaport|passport|паспорт|pasport|جواز/i);
    subjects.add(mail.subject);
  }
  assert.equal(subjects.size, 5);
  assert.throws(() => buildResubmissionMail({ language: 'de', portalUrl: PORTAL_URL }), TypeError);
});

test('the mail stays off until the owner enables it', async () => {
  for (const value of [undefined, 'false', 'TRUE', true, '1']) {
    const fixture = await createMailFixture({ RESUBMISSION_MAIL_ENABLED: value });
    assert.deepEqual(await fixture.send(), { status: 'skipped', channel: null, errorCode: 'disabled' });
    assert.equal(fixture.cloudflareCalls.length + fixture.gmailCalls.length, 0);
  }
});

test('Cloudflare is the main channel and Gmail stays unused after a successful send', async () => {
  const fixture = await createMailFixture({ MAIL_REPLY_TO: 'ofis@example.invalid' });
  await setNationality(fixture, 'Türkmenistan');
  assert.deepEqual(await fixture.send(), { status: 'sent', channel: 'cloudflare', errorCode: null });
  assert.deepEqual(fixture.cloudflareCalls, [{
    to: RECIPIENT, from: { email: SENDER, name: MAIL_SENDER_NAME }, replyTo: 'ofis@example.invalid',
    ...buildResubmissionMail({ language: 'tk', portalUrl: PORTAL_URL })
  }]);
  assert.equal(fixture.gmailCalls.length, 0);
});

test('a language the student chose wins over the one suggested by nationality', async () => {
  const fixture = await createMailFixture();
  await setNationality(fixture, 'Türkmenistan');
  await fixture.database.prepare(`INSERT INTO notification_preferences (application_id, whatsapp_consent_language) VALUES (?, 'ar')`)
    .bind(fixture.applicationId).run();
  await fixture.send();
  assert.equal(fixture.cloudflareCalls[0].subject, buildResubmissionMail({ language: 'ar', portalUrl: PORTAL_URL }).subject);
});

test('an application gets one mail in 24 hours, also for parallel requests', async () => {
  const fixture = await createMailFixture();
  const results = await Promise.all([fixture.send(), fixture.send(), fixture.send()]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['sent', 'skipped', 'skipped']);
  assert.equal((await fixture.send(hoursAfter(23.9))).errorCode, 'already_sent');
  assert.equal(fixture.cloudflareCalls.length, 1);
  assert.equal((await fixture.send(hoursAfter(24))).status, 'sent');
  assert.equal(fixture.cloudflareCalls.length, 2);
});

test('limit, plan and setup refusals fall back to Gmail once', async () => {
  for (const code of ['E_DAILY_LIMIT_EXCEEDED', 'E_RATE_LIMIT_EXCEEDED', 'E_SENDER_DOMAIN_NOT_AVAILABLE',
    'E_SENDER_DOMAIN_NOT_CONFIGURED', 'E_EMAIL_SENDING_NOT_READY', 'E_RECIPIENT_PLAN_RESTRICTED', 'E_ACCOUNT_SUSPENDED']) {
    const fixture = await createMailFixture({ cloudflare: async () => { throw cloudflareError(code); } });
    assert.deepEqual(await fixture.send(), { status: 'sent', channel: 'fallback', errorCode: null }, code);
    assert.equal(fixture.gmailCalls.length, 1);
    assert.equal(fixture.gmailCalls[0].to, RECIPIENT);
    assert.equal((await fixture.send()).errorCode, 'already_sent');
  }
});

test('a missing Cloudflare binding or sender address uses Gmail', async () => {
  for (const overrides of [{ EMAIL: undefined }, { MAIL_SENDER_ADDRESS: undefined }]) {
    const fixture = await createMailFixture(overrides);
    assert.equal((await fixture.send()).channel, 'fallback');
    assert.equal(fixture.cloudflareCalls.length, 0);
  }
});

test('an uncertain Cloudflare result never causes a second send', async () => {
  for (const code of ['E_INTERNAL_SERVER_ERROR', 'E_SOMETHING_NEW', null]) {
    const fixture = await createMailFixture({ cloudflare: async () => { throw cloudflareError(code); } });
    assert.equal((await fixture.send()).status, 'unknown');
    assert.equal(fixture.gmailCalls.length, 0);
    assert.equal((await fixture.send(hoursAfter(1))).errorCode, 'already_sent');
  }
});

test('a Cloudflare timeout is uncertain and does not call the fallback', async () => {
  let fallbackCalls = 0;
  const outcome = await sendMail(
    { EMAIL: { send: () => new Promise(() => {}) }, MAIL_SENDER_ADDRESS: SENDER },
    { to: RECIPIENT, subject: 's', text: 't' },
    { timeoutMs: 5, sendFallback: async () => { fallbackCalls += 1; return { status: 'sent', errorCode: null }; } }
  );
  assert.deepEqual(outcome, { status: 'unknown', channel: 'cloudflare', errorCode: 'timeout' });
  assert.equal(fallbackCalls, 0);
});

test('a refused recipient is not retried through Gmail', async () => {
  const fixture = await createMailFixture({ cloudflare: async () => { throw cloudflareError('E_RECIPIENT_SUPPRESSED'); } });
  assert.deepEqual(await fixture.send(), { status: 'rejected', channel: 'cloudflare', errorCode: 'E_RECIPIENT_SUPPRESSED' });
  assert.equal(fixture.gmailCalls.length, 0);
});

test('when nothing left either channel, the next request may try again', async () => {
  const fixture = await createMailFixture({
    cloudflare: async () => { throw cloudflareError('E_DAILY_LIMIT_EXCEEDED'); }, gmail: { ok: false, error: 'quota' }
  });
  assert.deepEqual(await fixture.send(), { status: 'rejected', channel: 'fallback', errorCode: 'quota' });
  assert.equal((await readMailQuotaStatus(fixture.database, NOW)).fallbackSentCount, 0);
  await fixture.send();
  assert.equal(fixture.cloudflareCalls.length, 2);
});

test('an uncertain Gmail result keeps both the daily mail and the Gmail slot', async () => {
  const fixture = await createMailFixture({
    cloudflare: async () => { throw cloudflareError('E_DAILY_LIMIT_EXCEEDED'); }, gmail: new Error('network down')
  });
  assert.equal((await fixture.send()).status, 'unknown');
  assert.equal((await readMailQuotaStatus(fixture.database, NOW)).fallbackSentCount, 1);
  assert.equal((await fixture.send()).errorCode, 'already_sent');
});

test('Gmail fallback shares the 70 draft sends and leaves the 30 reminder sends untouched', async () => {
  const fixture = await createMailFixture({ cloudflare: async () => { throw cloudflareError('E_DAILY_LIMIT_EXCEEDED'); } });
  await seedSentDraftMails(fixture, GMAIL_FALLBACK_SHARED_LIMIT - 1, NOW);
  assert.equal((await fixture.send()).status, 'sent');
  const full = await readMailQuotaStatus(fixture.database, NOW);
  assert.equal(full.fallbackSentCount, 1);
  assert.equal(full.draftRemaining, DAILY_DRAFT_MAIL_QUOTA - GMAIL_FALLBACK_SHARED_LIMIT);
  assert.equal(full.recoveryRemaining, DAILY_RECOVERY_MAIL_QUOTA);

  await fixture.database.prepare("DELETE FROM public_rate_limits WHERE endpoint = 'resubmission-mail'").run();
  assert.deepEqual(await fixture.send(hoursAfter(1)), { status: 'rejected', channel: 'fallback', errorCode: 'quota' });
  assert.equal(fixture.gmailCalls.length, 1);
  assert.equal((await fixture.send(hoursAfter(25))).status, 'sent');
});

test('fallback mails that arrive while the draft queue is being sent also count against the shared 70', async () => {
  const fixture = await createMailFixture();
  await seedSentDraftMails(fixture, 75, hoursAfter(-30));
  // 55 taslak son 24 saatte gönderilmiş, 20 taslak kuyrukta.
  await fixture.database.prepare(`UPDATE application_reference_mails SET sent_at = ? WHERE application_id IN (
    SELECT application_id FROM application_reference_mails ORDER BY application_id LIMIT 55)`).bind(NOW).run();
  await fixture.database.prepare("UPDATE application_reference_mails SET status = 'failed', sent_at = NULL WHERE sent_at <> ?").bind(NOW).run();
  const before = await readMailQuotaStatus(fixture.database, NOW);
  let gmailSends = 0;
  let fallbackSends = 0;
  const fetchImplementation = async () => {
    gmailSends += 1;
    const slot = await reserveGmailFallbackSlot(fixture.environment, { requestKeyHash: `synthetic-${gmailSends}`, now: NOW });
    if (slot.isReserved) fallbackSends += 1;
    return Response.json({ ok: true });
  };
  // Cloudflare kapalıyken taslak kuyruğu Gmail'den gider.
  await sendDraftReferenceMail({ ...fixture.environment, EMAIL: undefined }, { applicationId: fixture.applicationId, portalUrl: PORTAL_URL, now: NOW, fetchImplementation });

  const after = await readMailQuotaStatus(fixture.database, NOW);
  assert.equal(before.draftSentCount, 55);
  assert.ok(gmailSends > 1 && fallbackSends > 1);
  assert.ok(55 + gmailSends + fallbackSends <= DAILY_DRAFT_MAIL_QUOTA, `55 + ${gmailSends} + ${fallbackSends}`);
  assert.equal(after.recoveryRemaining, DAILY_RECOVERY_MAIL_QUOTA);
});

test('neither the address nor the body is stored or logged', async () => {
  const lines = [];
  const realWarn = console.warn;
  console.warn = (...args) => lines.push(JSON.stringify(args));
  try {
    const fixture = await createMailFixture({ cloudflare: async () => { throw cloudflareError('E_DAILY_LIMIT_EXCEEDED'); } });
    await fixture.send();
    const stored = JSON.stringify((await fixture.database.prepare('SELECT * FROM public_rate_limits').all()).results);
    for (const text of [stored, lines.join('\n')]) {
      assert.ok(!text.includes(RECIPIENT) && !text.includes(fixture.applicationId) && !text.includes(PORTAL_URL));
    }
    assert.match(lines.join('\n'), /E_DAILY_LIMIT_EXCEEDED/);
  } finally {
    console.warn = realWarn;
  }
});

async function requestResubmission(fixture, code, executionContext = {}) {
  return worker.fetch(notificationRequest(`/api/staff/applications/${fixture.applicationId}/documents/${code}/request-resubmission`, {
    method: 'POST', cookie: fixture.staffCookie, body: { expected_revision_number: null, reason: REASON }
  }), fixture.environment, executionContext);
}

async function readRequirementCodes({ database, applicationId }) {
  const application = await database.prepare('SELECT * FROM applications WHERE id = ?').bind(applicationId).first();
  return listApplicationDocumentPolicies(application).filter(({ required }) => required).slice(0, 2).map(({ code }) => code);
}

test('two staff requests for one application send one mail without document or note details', async () => {
  const fixture = await createMailFixture();
  await fixture.database.prepare("UPDATE applications SET status = 'under_review' WHERE id = ?").bind(fixture.applicationId).run();
  const codes = await readRequirementCodes(fixture);
  assert.equal(codes.length, 2);
  for (const code of codes) {
    const response = await requestResubmission(fixture, code);
    assert.equal(response.status, 200, await response.clone().text());
  }
  assert.equal(fixture.cloudflareCalls.length, 1);
  assert.ok(!fixture.cloudflareCalls[0].text.includes(REASON));
  assert.ok(codes.every((code) => !fixture.cloudflareCalls[0].text.includes(code)));
});

test('a mail problem never breaks the staff request, and the response does not wait for the mail', async () => {
  const broken = await createMailFixture({ cloudflare: async () => { throw new Error('synthetic'); }, gmail: new Error('down') });
  await broken.database.prepare("UPDATE applications SET status = 'under_review' WHERE id = ?").bind(broken.applicationId).run();
  const [code] = await readRequirementCodes(broken);
  assert.equal((await requestResubmission(broken, code)).status, 200);

  const slow = await createMailFixture({ cloudflare: () => new Promise((resolve) => setTimeout(resolve, 50)) });
  await slow.database.prepare("UPDATE applications SET status = 'under_review' WHERE id = ?").bind(slow.applicationId).run();
  const tasks = [];
  assert.equal((await requestResubmission(slow, code, { waitUntil: (task) => tasks.push(task) })).status, 200);
  assert.equal(tasks.length, 1);
  assert.equal((await tasks[0]).status, 'sent');
});
