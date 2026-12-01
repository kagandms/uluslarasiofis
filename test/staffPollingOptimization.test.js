import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import worker from '../src/server/worker.js';
import { initializeScannerManager } from '../src/staff/scanner-manager.js';
import { initWorkHours } from '../src/staff/work-hours.js';

const ALL_PEOPLE = [
    { key: 'kagan_samet', name: 'Kağan Samet' },
    { key: 'asaf', name: 'Asaf' },
    { key: 'eyup', name: 'Eyüp' },
    { key: 'oguz', name: 'Oğuz' },
    { key: 'eray', name: 'Eray' }
];

function flushMicrotasks() {
    return new Promise((resolve) => setImmediate(resolve));
}

function setDocumentHidden(doc, hidden) {
    Object.defineProperty(doc, 'hidden', {
        configurable: true,
        get: () => hidden
    });
}

function createFakeClock(t, initialMs) {
    let nowMs = initialMs;
    const originalNow = Date.now;
    Date.now = () => nowMs;
    t.after(() => {
        Date.now = originalNow;
    });
    return {
        get now() {
            return nowMs;
        },
        advance(ms) {
            nowMs += ms;
        },
        set(ms) {
            nowMs = ms;
        }
    };
}

function createScannerDom(t) {
    const dom = new JSDOM('<!doctype html><html><body><div id="scanner-root"></div></body></html>', {
        url: 'https://portal.test/yetkili/'
    });
    const timers = new Map();
    let nextTimerId = 1;
    dom.window.setTimeout = (callback, delay) => {
        const id = nextTimerId++;
        timers.set(id, { id, callback, delay });
        return id;
    };
    dom.window.clearTimeout = (id) => {
        timers.delete(id);
    };
    t.after(() => dom.window.close());
    return {
        dom,
        window: dom.window,
        document: dom.window.document,
        root: dom.window.document.getElementById('scanner-root'),
        timers
    };
}

function makeHealthyStatus(nowMs) {
    const iso = new Date(nowMs).toISOString();
    return {
        jobs: [],
        runners: [{ runner_id: 'mac', health: 'ready', seen_at: iso, signature_updated_at: iso }],
        last_successful_scan: iso,
        failed_jobs: []
    };
}

test('scanner-manager pauses scheduled polling while document is hidden and resumes only when due on visibilitychange', async (t) => {
    const clock = createFakeClock(t, Date.parse('2026-11-27T10:00:00.000Z'));
    const { document, window, root, timers } = createScannerDom(t);
    setDocumentHidden(document, false);

    let readCount = 0;
    const api = {
        readStatus: async () => {
            readCount += 1;
            return makeHealthyStatus(clock.now);
        }
    };

    initializeScannerManager(root, api);
    await flushMicrotasks();

    assert.equal(readCount, 1);
    assert.equal(timers.size, 1);
    const firstTimer = [...timers.values()][0];
    assert.equal(firstTimer.delay, 300_000);

    // Hide the tab: active timer should be cleared so background tab does not poll.
    setDocumentHidden(document, true);
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(timers.size, 0);

    // Return before the poll interval elapses (only 60s passed): no fetch, timer rescheduled for remaining 240s.
    clock.advance(60_000);
    setDocumentHidden(document, false);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();

    assert.equal(readCount, 1);
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].delay, 240_000);

    // Hide again and let time advance past the scheduled poll due time (240s+).
    setDocumentHidden(document, true);
    document.dispatchEvent(new window.Event('visibilitychange'));
    assert.equal(timers.size, 0);

    clock.advance(250_000);
    setDocumentHidden(document, false);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();

    assert.equal(readCount, 2);
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].delay, 300_000);

    // Also verify a timer callback that fires while document.hidden is true (without prior visibilitychange)
    // skips polling and triggers on the next visibilitychange to visible.
    const activeTimer = [...timers.values()][0];
    setDocumentHidden(document, true);
    timers.delete(activeTimer.id);
    activeTimer.callback();
    await flushMicrotasks();
    assert.equal(readCount, 2);

    setDocumentHidden(document, false);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();
    assert.equal(readCount, 3);
});

test('scanner-manager stops polling on 401/403 and resumes when manual refresh succeeds', async (t) => {
    const clock = createFakeClock(t, Date.parse('2026-11-27T10:00:00.000Z'));
    const { document, window, root, timers } = createScannerDom(t);
    setDocumentHidden(document, false);

    let mode = '401';
    let readCount = 0;
    const api = {
        readStatus: async () => {
            readCount += 1;
            if (mode === '401') {
                throw Object.assign(new Error('Oturum süresi doldu.'), { status: 401, code: 'UNAUTHORIZED' });
            }
            if (mode === '403') {
                throw Object.assign(new Error('Yetkiniz yok.'), { status: 403, code: 'FORBIDDEN' });
            }
            return makeHealthyStatus(clock.now);
        }
    };

    initializeScannerManager(root, api);
    await flushMicrotasks();

    assert.equal(readCount, 1);
    assert.equal(timers.size, 0, '401 must not schedule future polls');

    // Visibility and automatic view changes must not resume polling after 401.
    clock.advance(400_000);
    document.dispatchEvent(new window.Event('visibilitychange'));
    document.dispatchEvent(new window.CustomEvent('staff-applications:view-changed', { detail: { view: 'list' } }));
    await flushMicrotasks();
    assert.equal(readCount, 1);
    assert.equal(timers.size, 0);

    // Manual Refresh still retries (test 403 also keeps polling stopped).
    mode = '403';
    root.querySelector('[data-action="refresh-scanner"]').click();
    await flushMicrotasks();
    assert.equal(readCount, 2);
    assert.equal(timers.size, 0, '403 must not schedule future polls');

    // Once authenticated again, manual Refresh succeeds and resumes scheduled polling.
    mode = 'ok';
    root.querySelector('[data-action="refresh-scanner"]').click();
    await flushMicrotasks();
    assert.equal(readCount, 3);
    assert.equal(timers.size, 1);
    assert.equal([...timers.values()][0].delay, 300_000);
});

test('scanner-manager deduplicates concurrent in-flight loads and throttles view-changed while keeping manual and explicit refreshes immediate', async (t) => {
    const clock = createFakeClock(t, Date.parse('2026-11-27T10:00:00.000Z'));
    const { document, window, root } = createScannerDom(t);
    setDocumentHidden(document, false);

    let readCount = 0;
    let pendingResolvers = [];
    const api = {
        readStatus: () => {
            readCount += 1;
            return new Promise((resolve) => {
                pendingResolvers.push(resolve);
            });
        }
    };

    initializeScannerManager(root, api);
    assert.equal(readCount, 1);

    // Overlapping events while initial load is still in flight must NOT start parallel requests.
    document.dispatchEvent(new window.CustomEvent('scanner:refresh'));
    document.dispatchEvent(new window.CustomEvent('staff-applications:view-changed', { detail: { view: 'list' } }));
    assert.equal(readCount, 1);

    pendingResolvers.shift()(makeHealthyStatus(clock.now));
    await flushMicrotasks();
    assert.equal(readCount, 1);

    // Rapid automatic view-changed within 15s is throttled.
    clock.advance(5_000);
    document.dispatchEvent(new window.CustomEvent('staff-applications:view-changed', { detail: { view: 'list' } }));
    assert.equal(readCount, 1);

    // Manual Refresh button is immediate even within the 15s window.
    root.querySelector('[data-action="refresh-scanner"]').click();
    assert.equal(readCount, 2);
    pendingResolvers.shift()(makeHealthyStatus(clock.now));
    await flushMicrotasks();

    // Explicit scanner:refresh event is immediate even within the 15s window.
    clock.advance(2_000);
    document.dispatchEvent(new window.CustomEvent('scanner:refresh'));
    assert.equal(readCount, 3);
    pendingResolvers.shift()(makeHealthyStatus(clock.now));
    await flushMicrotasks();

    // After 15 seconds have passed, staff-applications:view-changed refreshes again.
    clock.advance(15_000);
    document.dispatchEvent(new window.CustomEvent('staff-applications:view-changed', { detail: { view: 'list' } }));
    assert.equal(readCount, 4);
    pendingResolvers.shift()(makeHealthyStatus(clock.now));
    await flushMicrotasks();
});

function setupWorkHoursDom(t, fakeFetch) {
    const html = `<!doctype html>
<html lang="tr">
<body>
    <button id="btn-workspace-home" type="button"></button>
    <div data-work-hours-reminder hidden></div>
    <section id="staff-work-hours">
        <input type="date" data-work-hours-date value="">
        <div data-work-hours-status></div>
        <div data-work-hours-display></div>
        <div data-work-hours-holiday hidden></div>
        <div data-work-hours-table></div>
        <div data-work-hours-history></div>
    </section>
</body>
</html>`;
    const dom = new JSDOM(html, { url: 'https://portal.test/yetkili/' });
    const previousFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch;
    t.after(() => {
        globalThis.fetch = previousFetch;
        dom.window.close();
    });
    return { dom, window: dom.window, document: dom.window.document };
}

test('work-hours throttles visibilitychange refreshes within 60s and deduplicates in-flight reminder fetches', async (t) => {
    const clock = createFakeClock(t, Date.parse('2026-11-27T09:00:00.000Z')); // 12:00 Istanbul (2026-11-27)
    const getCalls = [];
    let pendingReminderResolver = null;

    const fakeFetch = async (url) => {
        getCalls.push(String(url));
        const body = {
            today: '2026-11-27',
            selectedDate: '2026-11-27',
            people: ALL_PEOPLE,
            records: [{ staff_key: 'kagan_samet', work_date: '2026-11-27', minutes: 480 }]
        };
        if (String(url) === '/api/staff/work-hours' && pendingReminderResolver === 'hold') {
            return new Promise((resolve) => {
                pendingReminderResolver = () => resolve({ ok: true, json: async () => body });
            });
        }
        return { ok: true, json: async () => body };
    };

    const { window, document } = setupWorkHoursDom(t, fakeFetch);
    setDocumentHidden(document, false);

    initWorkHours(document);
    await flushMicrotasks();
    assert.equal(getCalls.length, 1);
    assert.equal(document.querySelector('[data-work-hours-reminder]').hidden, false);

    // Visibility changes within 60s of initial loadDate sync must be skipped.
    clock.advance(10_000);
    document.dispatchEvent(new window.Event('visibilitychange'));
    clock.advance(49_000);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();
    assert.equal(getCalls.length, 1);

    // At >= 60s, visibilitychange triggers refreshReminder; concurrent calls deduplicate.
    clock.advance(1_000);
    pendingReminderResolver = 'hold';
    document.dispatchEvent(new window.Event('visibilitychange'));
    document.getElementById('btn-workspace-home').click();
    assert.equal(getCalls.length, 2, 'in-flight refreshReminder calls must be deduplicated');
    pendingReminderResolver();
    await flushMicrotasks();

    // Immediately after that sync completes, another visibilitychange within 60s is skipped again.
    clock.advance(30_000);
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();
    assert.equal(getCalls.length, 2);
});

test('work-hours skips visibilitychange fetch once all people are saved for today, but re-checks on Istanbul date rollover', async (t) => {
    const clock = createFakeClock(t, Date.parse('2026-11-27T20:50:00.000Z')); // 23:50 Istanbul (2026-11-27)
    const getCalls = [];
    let currentDay = '2026-11-27';
    let allSaved = true;

    const fakeFetch = async (url) => {
        getCalls.push(String(url));
        const records = allSaved
            ? ALL_PEOPLE.map(({ key }) => ({ staff_key: key, work_date: currentDay, minutes: 480 }))
            : [];
        return {
            ok: true,
            json: async () => ({
                today: currentDay,
                selectedDate: currentDay,
                people: ALL_PEOPLE,
                records
            })
        };
    };

    const { window, document } = setupWorkHoursDom(t, fakeFetch);
    setDocumentHidden(document, false);

    initWorkHours(document);
    await flushMicrotasks();

    assert.equal(getCalls.length, 1);
    assert.equal(document.querySelector('[data-work-hours-reminder]').hidden, true);

    // Even after 5 minutes (well past 60s cooldown), visibilitychange skips fetch because all 5 people are saved for today.
    clock.advance(5 * 60_000); // 23:55 Istanbul (still 2026-11-27)
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();
    assert.equal(getCalls.length, 1);

    // After Istanbul midnight rollover (00:05 Istanbul -> 2026-11-28), visibilitychange MUST re-check!
    clock.advance(10 * 60_000); // 00:05 Istanbul (2026-11-28)
    currentDay = '2026-11-28';
    allSaved = false;
    document.dispatchEvent(new window.Event('visibilitychange'));
    await flushMicrotasks();

    assert.equal(getCalls.length, 2);
    assert.equal(getCalls[1], '/api/staff/work-hours');
    assert.equal(document.querySelector('[data-work-hours-reminder]').hidden, false);
});

test('GET /api/application-recovery/options returns public Cache-Control headers via worker.fetch', async () => {
    const disabledResponse = await worker.fetch(
        new Request('https://portal.test/api/application-recovery/options', { method: 'GET' }),
        {},
        {}
    );
    assert.equal(disabledResponse.status, 200);
    assert.equal(disabledResponse.headers.get('Cache-Control'), 'public, max-age=300, s-maxage=3600');
    assert.equal(disabledResponse.headers.get('Content-Type'), 'application/json; charset=utf-8');
    assert.ok(disabledResponse.headers.get('X-Request-Id'));
    assert.deepEqual(await disabledResponse.json(), {
        email: true,
        telegram: { enabled: false, url: null }
    });

    const enabledResponse = await worker.fetch(
        new Request('https://portal.test/api/application-recovery/options', { method: 'GET' }),
        { TELEGRAM_BOT_USERNAME: '@TopkapiBot' },
        {}
    );
    assert.equal(enabledResponse.status, 200);
    assert.equal(enabledResponse.headers.get('Cache-Control'), 'public, max-age=300, s-maxage=3600');
    assert.deepEqual(await enabledResponse.json(), {
        email: true,
        telegram: { enabled: true, url: 'https://t.me/TopkapiBot?start=recover' }
    });

    const wrongMethod = await worker.fetch(
        new Request('https://portal.test/api/application-recovery/options', { method: 'POST' }),
        {},
        {}
    );
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('Cache-Control'), 'no-store');
});
