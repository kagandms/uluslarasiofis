import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { createNotificationRepository } from '../src/server/repositories/d1/notificationRepository.js';
import { buildMigrationMail, MIGRATION_MAIL_DAILY_LIMIT, notifyMigrationStatuses, runMigrationMailBatch } from '../src/server/services/migrationMailService.js';
import { createRateLimitRepository } from '../src/server/repositories/d1/rateLimitRepository.js';
import { consumePublicRateLimit } from '../src/server/security/requestRateLimit.js';
import { readMailQuotaStatus } from '../src/server/services/referenceMailService.js';
import { createNotificationFixture, notificationRequest, TEST_STAFF_ID } from './helpers/notification-fixtures.js';

const SENDER = 'bildirim@example.invalid';
const DAY_MS = 86_400_000;
const after = (ms) => new Date(Date.now() + ms).toISOString();
const mailError = (code) => Object.assign(new Error('synthetic'), code ? { code } : {});

/** Sahte Cloudflare gönderimi; hiçbir gerçek ileti çıkmaz. Gmail çağrılırsa test durur. */
async function createFixture({ cloudflare = async () => ({}), status = 'under_review', ...overrides } = {}) {
  const fixture = await createNotificationFixture();
  const { database, applicationId } = fixture;
  await database.prepare("UPDATE applications SET status = ?, nationality = 'Türkiye' WHERE id = ?").bind(status, applicationId).run();
  const mails = [];
  const environment = {
    ...fixture.environment, MIGRATION_MAIL_ENABLED: 'true', MAIL_SENDER_ADDRESS: SENDER,
    EMAIL: { async send(message) { mails.push(message); return cloudflare(message); } },
    REFERENCE_MAIL_TOKEN: 't'.repeat(40), REFERENCE_MAIL_ENDPOINT: 'https://script.google.com/macros/s/AKfycbTest/exec',
    REFERENCE_MAIL_FETCH: async () => { throw new Error('Gmail must not be used.'); }, ...overrides
  };
  const reference = (await database.prepare('SELECT reference_number FROM applications WHERE id = ?').bind(applicationId).first()).reference_number;
  const setStatus = async (target, { context } = {}) => {
    const { updated_at: version, status: current } = await database.prepare('SELECT updated_at, status FROM applications WHERE id = ?').bind(applicationId).first();
    const response = await worker.fetch(notificationRequest(`/api/staff/applications/${applicationId}/status`, {
      method: 'POST', cookie: fixture.staffCookie, body: {
        target_status: target, expected_updated_at: version,
        // The staff screen and the extension send a file without approving each document first.
        ...(target === 'sent_to_migration' && current !== 'migration_approved' ? { direct_transfer: true } : {})
      }
    }), environment, context ?? {});
    // The version is a time in milliseconds: the next change needs another one.
    await new Promise((resolve) => setTimeout(resolve, 3));
    return response;
  };
  const move = async (...targets) => {
    for (const target of targets) {
      const response = await setStatus(target);
      assert.equal(response.status, 200, await response.text());
    }
  };
  const queue = async () => (await database.prepare('SELECT id, status, attempt_count, last_error_code FROM notification_outbox ORDER BY created_at, id').all()).results
    .map((row) => [row.id.split(':')[1], row.status, row.attempt_count, row.last_error_code]);
  return { ...fixture, environment, mails, reference, setStatus, move, queue };
}

test('the mail is one sentence and the application number in the language of the student', () => {
  const seen = new Set();
  for (const language of ['tr', 'en', 'ru', 'tk', 'ar']) {
    const { subject, text } = buildMigrationMail({ language, referenceNumber: 'ITU-26-7K9M4X2' });
    const lines = text.split('\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[1], `${subject}.`);
    assert.match(lines[2], /: ITU-26-7K9M4X2$/u);
    assert.doesNotMatch(text, /https?:|\d{11}|@/u);
    seen.add(subject);
  }
  assert.equal(seen.size, 5);
  assert.equal(buildMigrationMail({ language: 'tr', referenceNumber: 'ITU-26-7K9M4X2' }).text,
    'Merhaba,\nBaşvurunuz Göç İdaresine iletildi.\nBaşvuru numaranız: ITU-26-7K9M4X2');
  assert.throws(() => buildMigrationMail({ language: 'de', referenceNumber: 'ITU-26-7K9M4X2' }), TypeError);
  assert.throws(() => buildMigrationMail({ language: 'tr', referenceNumber: 'X' }), TypeError);
});

test('only forwarding to the Migration Authority sends a mail, once; its approval queues nothing', async () => {
  const fixture = await createFixture();
  await fixture.move('sent_to_migration', 'migration_approved', 'completed');
  assert.deepEqual(fixture.mails.map(({ subject }) => subject), ['Başvurunuz Göç İdaresine iletildi']);
  assert.ok(fixture.mails.every(({ text, to }) => text.includes(fixture.reference) && to === 'student@example.invalid'));
  await fixture.move('migration_approved', 'sent_to_migration', 'under_review', 'sent_to_migration', 'migration_approved');
  assert.equal(fixture.mails.length, 1, 'undoing and repeating a step sends nothing again');
  assert.deepEqual(await fixture.queue(), [['sent_to_migration', 'sent', 1, null]]);
});

test('the direct transfer of the GöçNet extension counts too, a refused transition does not', async () => {
  const fixture = await createFixture({ status: 'submitted' });
  assert.equal((await fixture.setStatus('migration_approved')).status, 409);
  assert.equal(fixture.mails.length, 0);
  assert.equal((await fixture.setStatus('sent_to_migration')).status, 200);
  assert.equal(fixture.mails.length, 1);
});

test('two clicks at once send one mail', async () => {
  const fixture = await createFixture();
  const responses = await Promise.all([fixture.setStatus('sent_to_migration'), fixture.setStatus('sent_to_migration')]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  const transition = [{ applicationId: fixture.applicationId, previousStatus: 'under_review', status: 'sent_to_migration' }];
  await Promise.all([1, 2].map(() => notifyMigrationStatuses(fixture.environment, transition, { requestId: 'again' })));
  assert.equal(fixture.mails.length, 1);
});

test('nothing is sent or queued while the switch or the mail setup is missing, also not later', async () => {
  for (const overrides of [{ MIGRATION_MAIL_ENABLED: undefined }, { MIGRATION_MAIL_ENABLED: 'TRUE' }, { MAIL_SENDER_ADDRESS: '' }]) {
    const fixture = await createFixture(overrides);
    await fixture.move('sent_to_migration');
    assert.deepEqual(await fixture.queue(), []);
    Object.assign(fixture.environment, { MIGRATION_MAIL_ENABLED: 'true', MAIL_SENDER_ADDRESS: SENDER });
    assert.equal(await runMigrationMailBatch(fixture.environment, { now: after(DAY_MS) }), 0);
    assert.equal(fixture.mails.length, 0);
  }
});

test('an application that was in a status before this mail existed gets no mail', async () => {
  const fixture = await createFixture({ MIGRATION_MAIL_ENABLED: 'false' });
  await fixture.move('sent_to_migration', 'under_review');
  fixture.environment.MIGRATION_MAIL_ENABLED = 'true';
  await fixture.move('sent_to_migration');
  assert.equal(fixture.mails.length, 0);

  const synced = await createFixture();
  await synced.database.prepare(`INSERT INTO audit_events (id, event_type, actor_type, actor_staff_id, application_id, request_id, safe_metadata_json)
    VALUES ('old', 'staff.yoksis_sync_applied', 'staff', ?, ?, 'old', '{"recordKind":"online","targetState":"missing_documents"}')`)
    .bind(TEST_STAFF_ID, synced.applicationId).run();
  await synced.move('sent_to_migration');
  assert.equal(synced.mails.length, 0);
});

test('a missing number, an unusable address and a deleted application are skipped', async () => {
  for (const change of ['UPDATE applications SET reference_number = NULL WHERE id = ?', "UPDATE applications SET student_email = 'yok' WHERE id = ?"]) {
    const fixture = await createFixture();
    await fixture.database.prepare(change).bind(fixture.applicationId).run();
    await fixture.move('sent_to_migration');
    assert.deepEqual(await fixture.queue(), [], change);
  }
  const deleted = await createFixture({ cloudflare: async () => { throw mailError('E_DELIVERY_FAILED'); } });
  await deleted.move('sent_to_migration');
  await deleted.database.prepare(`INSERT INTO application_deletions (application_id, previous_status, state, deleted_by_staff_id, deleted_at)
    VALUES (?, 'sent_to_migration', 'soft_deleted', ?, ?)`).bind(deleted.applicationId, TEST_STAFF_ID, after(0)).run();
  await runMigrationMailBatch(deleted.environment, { now: after(DAY_MS) });
  assert.equal(deleted.mails.length, 1);
  assert.deepEqual(await deleted.queue(), [['sent_to_migration', 'dead', 1, 'no_recipient']]);
});

test('a refused mail never breaks the transition and is tried again by the scheduled job, five times at most', async () => {
  const fixture = await createFixture({ cloudflare: async () => { throw mailError('E_DELIVERY_FAILED'); } });
  await fixture.move('sent_to_migration');
  assert.deepEqual(await fixture.queue(), [['sent_to_migration', 'retry', 1, 'E_DELIVERY_FAILED']]);
  await runMigrationMailBatch(fixture.environment);
  assert.equal(fixture.mails.length, 1, 'not before its time');
  for (let day = 1; day <= 6; day += 1) await runMigrationMailBatch(fixture.environment, { now: after(day * DAY_MS) });
  assert.equal(fixture.mails.length, 5);
  assert.deepEqual(await fixture.queue(), [['sent_to_migration', 'dead', 5, 'E_DELIVERY_FAILED']]);

  let isDown = true;
  const recovered = await createFixture({ cloudflare: async () => { if (isDown) throw mailError('E_DELIVERY_FAILED'); } });
  await recovered.move('sent_to_migration');
  isDown = false;
  await recovered.database.prepare('UPDATE notification_outbox SET next_attempt_at = ?').bind(after(-1000)).run();
  await worker.scheduled({ cron: '*/5 * * * *', scheduledTime: Date.parse('2026-12-28T10:05:00.000Z') }, recovered.environment, {});
  assert.deepEqual(await recovered.queue(), [['sent_to_migration', 'sent', 2, null]]);
});

test('an uncertain result and a refused address are final', async () => {
  for (const [code, expected] of [[null, 'unclassified'], ['E_RECIPIENT_SUPPRESSED', 'E_RECIPIENT_SUPPRESSED']]) {
    const fixture = await createFixture({ cloudflare: async () => { throw mailError(code); } });
    await fixture.move('sent_to_migration');
    await runMigrationMailBatch(fixture.environment, { now: after(DAY_MS) });
    assert.equal(fixture.mails.length, 1);
    assert.deepEqual(await fixture.queue(), [['sent_to_migration', 'dead', 1, expected]]);
  }
});

test('an interrupted send is not repeated, an interrupted claim is', async () => {
  for (const [startedAt, count] of [[after(-DAY_MS), 0], [null, 1]]) {
    const fixture = await createFixture({ cloudflare: async () => { throw mailError('E_DELIVERY_FAILED'); } });
    await fixture.move('sent_to_migration');
    fixture.mails.length = 0;
    fixture.environment.EMAIL.send = async (message) => { fixture.mails.push(message); };
    await fixture.database.prepare("UPDATE notification_outbox SET status = 'processing', lease_token = 'x', locked_at = ?, dispatch_started_at = ?")
      .bind(after(-DAY_MS), startedAt).run();
    await runMigrationMailBatch(fixture.environment);
    assert.equal(fixture.mails.length, count);
  }
});

test('its own daily limit leaves the shares of the number and reminder mails alone, and what waits is sent later', async () => {
  const fixture = await createFixture();
  const before = await readMailQuotaStatus(fixture.database);
  const { endpoint, identity, maxRequests, windowSeconds } = MIGRATION_MAIL_DAILY_LIMIT;
  const limits = createRateLimitRepository(fixture.database);
  const nowSeconds = Math.floor(Date.now() / 1000);
  for (let sent = 0; sent < maxRequests; sent += 1) {
    assert.equal(await consumePublicRateLimit(limits, { endpoint, identity, maxRequests, windowSeconds, nowSeconds }), true);
  }
  await fixture.move('sent_to_migration');
  assert.equal(fixture.mails.length, 0);
  assert.deepEqual(await fixture.queue(), [['sent_to_migration', 'retry', 0, 'quota']]);
  assert.deepEqual(await readMailQuotaStatus(fixture.database), before);
  await runMigrationMailBatch(fixture.environment, { now: after(2 * 3_600_000) });
  assert.equal(fixture.mails.length, 0, 'still the same day');
  await runMigrationMailBatch(fixture.environment, { now: after(DAY_MS + 4 * 3_600_000) });
  assert.equal(fixture.mails.length, 1);

  const account = await createFixture({ cloudflare: async () => { throw mailError('E_DAILY_LIMIT_EXCEEDED'); } });
  await account.move('sent_to_migration');
  assert.deepEqual(await account.queue(), [['sent_to_migration', 'retry', 0, 'E_DAILY_LIMIT_EXCEEDED']], 'no attempt is used up');
});

test('a waiting mail is dropped when its sentence is no longer true', async () => {
  let isDown = true;
  const cloudflare = async () => { if (isDown) throw mailError('E_DAILY_LIMIT_EXCEEDED'); };
  const approved = await createFixture({ cloudflare });
  await approved.move('sent_to_migration');
  isDown = false;
  approved.mails.length = 0;
  await approved.move('migration_approved');
  await runMigrationMailBatch(approved.environment, { now: after(DAY_MS) });
  assert.equal(approved.mails.length, 0);
  assert.deepEqual(await approved.queue(), [['sent_to_migration', 'dead', 0, 'status_changed']]);

  isDown = true;
  const undone = await createFixture({ cloudflare });
  await undone.move('sent_to_migration', 'under_review');
  isDown = false;
  undone.mails.length = 0;
  await runMigrationMailBatch(undone.environment, { now: after(DAY_MS) });
  assert.equal(undone.mails.length, 0);
  assert.deepEqual(await undone.queue(), [['sent_to_migration', 'dead', 0, 'status_changed']]);
  await undone.move('sent_to_migration');
  assert.equal(undone.mails.length, 1, 'set again: this is still the first mail');
});

test('the response does not wait for the mail, and neither address nor text is stored or logged', async (context) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error']) context.mock.method(console, method, (...values) => logs.push(JSON.stringify(values)));
  const fixture = await createFixture({ cloudflare: () => new Promise((_, reject) => setTimeout(() => reject(mailError('E_DELIVERY_FAILED')), 50)) });
  const tasks = [];
  assert.equal((await fixture.setStatus('sent_to_migration', { context: { waitUntil: (task) => tasks.push(task) } })).status, 200);
  assert.equal(tasks.length, 1);
  await tasks[0];
  const stored = JSON.stringify([
    (await fixture.database.prepare('SELECT * FROM notifications').all()).results, (await fixture.database.prepare('SELECT * FROM notification_outbox').all()).results
  ]);
  for (const text of [stored, logs.join('\n')]) assert.doesNotMatch(text, /student@example|ITU-|Göç İdaresi/u);
});

test('a broken queue does not break the transition', async () => {
  const fixture = await createFixture();
  await fixture.database.prepare('DROP TABLE notification_outbox').run();
  await fixture.move('sent_to_migration');
  assert.equal(fixture.mails.length, 0);
});

test('the staff notification list and its queue do not see these mails', async () => {
  const fixture = await createFixture({ cloudflare: async () => { throw mailError('E_DELIVERY_FAILED'); } });
  await fixture.move('sent_to_migration');
  const repository = createNotificationRepository(fixture.database);
  assert.deepEqual(await repository.listHistory(fixture.applicationId), []);
  assert.equal(await repository.claimNextOutbox({ now: after(DAY_MS), staleBefore: after(DAY_MS), leaseToken: 'x' }), null);
});
