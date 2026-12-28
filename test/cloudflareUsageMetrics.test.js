import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS_VERIFIED_ON, USAGE_METRICS } from '../src/server/services/cloudflare-usage-limits.js';
import { readBillingPeriod } from '../src/server/services/cloudflare-billing-period.js';
import { readCloudflareUsage } from '../src/server/services/cloudflare-usage-metrics.js';
import { readMailQueueStatus } from '../src/server/services/mailQueueStatus.js';
import { createNotificationFixture, notificationRequest } from './helpers/notification-fixtures.js';
import worker from '../src/server/worker.js';

const environment = (options = {}) => ({ D1_ANALYTICS_ACCOUNT_ID: 'account-id', D1_ANALYTICS_API_TOKEN: 'analytics-token', ...options });

function memoryCache() {
    const cached = new Map();
    return {
        async match(key) { return cached.get(key.url)?.clone() || null; },
        async put(key, response) { cached.set(key.url, response.clone()); },
        cached
    };
}

const emailGroup = (count, status, { isLastEvent = 1, isVerifiedRecipient = 0 } = {}) => ({ count, dimensions: { status, isLastEvent, isVerifiedRecipient } });

function fakeFetcher({ failing = [], emails = [emailGroup(412, 'delivered')] } = {}) {
    const calls = [];
    const fetcher = async (_url, request) => {
        calls.push(request);
        const { query } = JSON.parse(request.body);
        const wrap = (field, groups) => failing.includes(field)
            ? Response.json({ errors: [{ message: 'denied' }] })
            : Response.json({ data: { viewer: { accounts: [{ [field]: groups }] } } });
        if (query.includes('workersInvocationsAdaptive')) return wrap('workersInvocationsAdaptive', [{ sum: { requests: 1234 } }]);
        if (query.includes('d1AnalyticsAdaptiveGroups')) return wrap('d1AnalyticsAdaptiveGroups', [
            { dimensions: { databaseId: 'database-production' }, sum: { rowsRead: 2400, rowsWritten: 300 } },
            { dimensions: { databaseId: 'database-secondary' }, sum: { rowsRead: 3600, rowsWritten: 200 } }
        ]);
        if (query.includes('d1StorageAdaptiveGroups')) return wrap('d1StorageAdaptiveGroups', [
            { dimensions: { databaseId: 'database-production' }, max: { databaseSizeBytes: 1000 } },
            { dimensions: { databaseId: 'database-secondary' }, max: { databaseSizeBytes: 500 } }
        ]);
        if (query.includes('r2OperationsAdaptiveGroups')) return wrap('r2OperationsAdaptiveGroups', [
            { dimensions: { actionType: 'PutObject' }, sum: { requests: 4 } },
            { dimensions: { actionType: 'ListObjects' }, sum: { requests: 6 } },
            { dimensions: { actionType: 'GetObject' }, sum: { requests: 40 } },
            { dimensions: { actionType: 'DeleteObject' }, sum: { requests: 99 } }
        ]);
        if (query.includes('emailSendingAdaptiveGroups')) return wrap('emailSendingAdaptiveGroups', emails);
        return wrap('r2StorageAdaptiveGroups', [
            { dimensions: { bucketName: 'docs', datetime: '2026-11-08T10:00:00Z' }, max: { payloadSize: 900, metadataSize: 100 } },
            { dimensions: { bucketName: 'docs', datetime: '2026-11-07T10:00:00Z' }, max: { payloadSize: 1, metadataSize: 1 } }
        ]);
    };
    return { fetcher, calls };
}

test('catalog keeps the reviewed free-tier limits and order', () => {
    assert.deepEqual(USAGE_METRICS.map((m) => m.key), [
        'workers_requests', 'd1_rows_read', 'd1_rows_written', 'd1_largest_db_bytes',
        'd1_total_bytes', 'r2_class_a', 'r2_class_b', 'r2_storage_bytes', 'emails_sent'
    ]);
    assert.equal(USAGE_METRICS.find((m) => m.key === 'd1_rows_written').limit, 50_000_000);
    for (const metric of USAGE_METRICS) {
        assert.ok(Number.isSafeInteger(metric.limit) && metric.limit > 0);
        assert.ok(['day', 'month', 'now', 'billing'].includes(metric.period));
    }
    assert.match(LIMITS_VERIFIED_ON, /^\d{4}-\d{2}-\d{2}$/);
});

test('returns every catalog metric in catalog order with values from separate datasets', async () => {
    const { fetcher, calls } = fakeFetcher();
    const usage = await readCloudflareUsage({ environment: environment(), fetcher });
    const byKey = Object.fromEntries(usage.metrics.map((m) => [m.key, m]));
    assert.deepEqual(usage.metrics.map((m) => m.key), USAGE_METRICS.map((m) => m.key));
    assert.equal(byKey.workers_requests.value, 1234);
    assert.equal(byKey.d1_rows_read.value, 6000);
    assert.equal(byKey.d1_rows_written.value, 500);
    assert.equal(byKey.d1_largest_db_bytes.value, 1000);
    assert.equal(byKey.d1_total_bytes.value, 1500);
    assert.equal(byKey.r2_class_a.value, 10);
    assert.equal(byKey.r2_class_b.value, 40);
    assert.equal(byKey.r2_storage_bytes.value, 1000);
    assert.equal(byKey.emails_sent.value, 412);
    assert.ok(usage.metrics.every((m) => m.status === 'ok'));
    assert.equal(calls.length, 6);
    for (const call of calls) {
        assert.equal(call.headers.Authorization, 'Bearer analytics-token');
        assert.equal(JSON.parse(call.body).variables.accountTag, 'account-id');
    }
});

test('one failing dataset marks only its metrics unavailable', async () => {
    const { fetcher } = fakeFetcher({ failing: ['workersInvocationsAdaptive'] });
    const usage = await readCloudflareUsage({ environment: environment(), fetcher });
    const workers = usage.metrics.find((m) => m.key === 'workers_requests');
    assert.equal(workers.status, 'unavailable');
    assert.equal(workers.value, null);
    assert.equal(usage.metrics.filter((m) => m.status === 'ok').length, 8);
});

test('missing token throws USAGE_METRICS_UNAVAILABLE without calling fetch', async () => {
    await assert.rejects(
        readCloudflareUsage({ environment: environment({ D1_ANALYTICS_API_TOKEN: '' }), fetcher: () => assert.fail('fetch called') }),
        (error) => error.status === 503 && error.code === 'USAGE_METRICS_UNAVAILABLE'
    );
});

test('caches per UTC date and never touches a database', async () => {
    const { fetcher, calls } = fakeFetcher();
    const cache = memoryCache();
    const env = environment();
    Object.defineProperty(env, 'DB', { get() { assert.fail('DB accessed'); } });
    await readCloudflareUsage({ environment: env, cache, fetcher });
    await readCloudflareUsage({ environment: env, cache, fetcher });
    assert.equal(calls.length, 6);
    assert.match([...cache.cached.keys()][0], /^https:\/\/portal-cache\.invalid\/cloudflare-usage\/\d{4}-\d{2}-\d{2}$/);
});

test('usage endpoint requires a staff session and rejects non-GET', async () => {
    const post = await worker.fetch(new Request('https://portal.test/api/staff/admin/usage', { method: 'POST' }), {});
    assert.equal(post.status, 405);
    const get = await worker.fetch(new Request('https://portal.test/api/staff/admin/usage'), { DB: {}, ...environment() });
    assert.equal(get.status, 401);
    assert.equal((await get.json()).error.code, 'UNAUTHORIZED');
});

const readEmails = async (options, env) => {
    const { fetcher, calls } = fakeFetcher(options);
    const { metrics } = await readCloudflareUsage({ environment: environment(env), fetcher });
    const call = calls.map((entry) => JSON.parse(entry.body)).find(({ query }) => query.includes('emailSendingAdaptiveGroups'));
    return { entry: metrics.find(({ key }) => key === 'emails_sent'), call };
};

test('mails count as on the bill: accepted ones and bounces once, refused and verified ones never', async () => {
    const { entry, call } = await readEmails({ emails: [
        emailGroup(300, 'delivered'), emailGroup(12, 'deliveryFailed'), emailGroup(3, 'spamRejection'), emailGroup(2, 'sent'),
        emailGroup(500, 'delivered', { isLastEvent: 0 }), emailGroup(40, 'delivered', { isVerifiedRecipient: 1 }),
        emailGroup(7, 'rejected'), emailGroup(8, 'Failed'), emailGroup(9, 'suppressed')
    ] });
    assert.equal(entry.value, 317);
    assert.equal(entry.estimated_extra_usd, 0);
    assert.match(call.query, /accounts\(filter: \{ accountTag: \$accountTag \}\)/);
    assert.doesNotMatch(call.query, /envelopeTo|subject|from|\bto\b|messageId/, 'no address and no subject');
});

test('mails: an empty period is zero, an unreadable answer is not', async () => {
    assert.deepEqual([(await readEmails({ emails: [] })).entry.value, (await readEmails({ emails: [] })).entry.status], [0, 'ok']);
    for (const options of [{ failing: ['emailSendingAdaptiveGroups'] }, { emails: [{ count: 5, dimensions: {} }] }, { emails: [{ dimensions: emailGroup(1, 'x').dimensions }] }]) {
        const { entry } = await readEmails(options);
        assert.deepEqual([entry.value, entry.status, entry.estimated_extra_usd], [null, 'unavailable', undefined]);
        assert.ok(entry.period_start, 'the period is still shown');
    }
});

test('mails over the included amount have an estimated price per started thousand', async () => {
    for (const [count, usd] of [[3000, 0], [3001, 0.35], [4000, 0.35], [4001, 0.7], [6000, 1.05]]) {
        assert.equal((await readEmails({ emails: [emailGroup(count, 'delivered')] })).entry.estimated_extra_usd, usd, String(count));
    }
});

test('the billing period starts on the renewal day in UTC, on the last day of a shorter month', () => {
    const period = (day, now) => {
        const { start, end, isBillingDaySet } = readBillingPeriod(day, new Date(now));
        return [start, end, isBillingDaySet];
    };
    assert.deepEqual(period('10', '2026-12-28T12:00:00Z'), ['2026-12-10', '2027-01-09', true]);
    assert.deepEqual(period('10', '2027-01-09T23:59:59Z'), ['2026-12-10', '2027-01-09', true]);
    assert.deepEqual(period('10', '2027-01-10T00:00:00Z'), ['2027-01-10', '2027-02-09', true]);
    assert.deepEqual(period('31', '2027-02-27T12:00:00Z'), ['2027-01-31', '2027-02-27', true]);
    assert.deepEqual(period('31', '2027-02-28T00:00:00Z'), ['2027-02-28', '2027-03-30', true]);
    assert.deepEqual(period('30', '2028-02-29T05:00:00Z'), ['2028-02-29', '2028-03-29', true]);
    assert.deepEqual(period('31', '2027-04-30T00:00:00Z'), ['2027-04-30', '2027-05-30', true]);
    for (const unset of [undefined, '', '0', '32', '1.5', 'x']) {
        assert.deepEqual(period(unset, '2026-12-28T12:00:00Z'), ['2026-12-01', '2026-12-31', false]);
    }
    for (let day = 1; day <= 31; day += 1) {
        for (let time = Date.UTC(2027, 0, 1); time < Date.UTC(2028, 3, 1); time += 86_400_000) {
            const { start, end } = readBillingPeriod(String(day), new Date(time));
            const today = new Date(time).toISOString().slice(0, 10);
            assert.ok(start <= today && today <= end);
            assert.ok(time - Date.parse(start) < 31 * 86_400_000, 'Cloudflare keeps 31 days');
        }
    }
});

test('the query covers the billing period up to today', async () => {
    const today = new Date();
    const { call, entry } = await readEmails({}, { CLOUDFLARE_BILLING_DAY: '15' });
    const expected = readBillingPeriod('15', today);
    assert.deepEqual(call.variables, { accountTag: 'account-id', start: expected.start, end: today.toISOString().slice(0, 10) });
    assert.deepEqual([entry.period_start, entry.period_end, entry.is_billing_day_set], [expected.start, expected.end, true]);
});

test('the portal adds what waits and what left through Gmail; a broken table is not zero', async () => {
    const { database, applicationId, environment: base, staffCookie } = await createNotificationFixture();
    const now = new Date().toISOString();
    for (const [id, isManual, status] of [['a', 0, 'pending'], ['b', 0, 'retry'], ['c', 0, 'sent'], ['d', 1, 'pending']]) {
        await database.prepare(`INSERT INTO notifications (id, application_id, channel, template_key, language, is_manual)
            VALUES (?, ?, 'email', 'migration_mail_sent', 'tr', ?)`).bind(id, applicationId, isManual).run();
        await database.prepare('INSERT INTO notification_outbox (id, notification_id, idempotency_key, status) VALUES (?, ?, ?, ?)').bind(id, id, id, status).run();
    }
    await database.prepare(`INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count) VALUES ('gmail-fallback-mail', 'x', ?, 1)`)
        .bind(Math.floor(Date.parse(now) / 1000)).run();
    assert.deepEqual(await readMailQueueStatus(database), { waiting: 2, gmail_sent: 1, gmail_limit: 100 });
    assert.equal(await readMailQueueStatus({ prepare() { throw new Error('down'); } }), null);

    const original = globalThis.fetch;
    globalThis.fetch = fakeFetcher().fetcher;
    try {
        const response = await worker.fetch(notificationRequest('/api/staff/admin/usage', { cookie: staffCookie }), environment(base), {});
        assert.equal(response.status, 200);
        const { metrics, mail } = await response.json();
        assert.equal(metrics.at(-1).value, 412);
        assert.equal(mail.waiting, 2);
    } finally {
        globalThis.fetch = original;
    }
});
