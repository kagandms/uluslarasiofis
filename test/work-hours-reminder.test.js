import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { initWorkHours } from '../src/staff/work-hours.js';
import { useWeekday } from './helpers/timesheet-form.js';

const html = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');

test('reminder stays visible until everybody has saved, including zero hours', async (context) => {
    useWeekday(context);
    const dom = new JSDOM(html, { url: 'https://portal.test/yetkili/' });
    const previousDocument = globalThis.document;
    const previousFetch = globalThis.fetch;
    globalThis.document = dom.window.document;
    const people = ['kagan_samet', 'asaf', 'eyup', 'oguz', 'eray'];
    const records = new Map(people.slice(0, 4).map(key => [key, 60]));
    globalThis.fetch = async (url, options) => {
        const today = dom.window.document.querySelector('[data-work-hours-date]').value;
        if (options?.method === 'POST') {
            const body = JSON.parse(options.body);
            records.set(body.person, body.minutes);
            return { ok: true, json: async () => ({}) };
        }
        return { ok: true, json: async () => ({ today, selectedDate: today, people: people.map(key => ({ key })), records: [...records].map(([staff_key, minutes]) => ({ staff_key, minutes, work_date: today })) }) };
    };
    context.after(() => { globalThis.document = previousDocument; globalThis.fetch = previousFetch; dom.window.close(); });
    initWorkHours();
    await new Promise(resolve => setImmediate(resolve));
    const reminder = dom.window.document.querySelector('[data-work-hours-reminder]');
    assert.equal(reminder.hidden, false);
    const select = dom.window.document.querySelector('[data-person="eray"]');
    select.value = '0';
    dom.window.document.querySelector('[data-save="eray"]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(records.get('eray'), 0);
    assert.equal(reminder.hidden, true);
});

test('a planned record for today or a person who left never hides or blocks the reminder', async (context) => {
    useWeekday(context);
    const dom = new JSDOM(html, { url: 'https://portal.test/yetkili/' });
    const previousFetch = globalThis.fetch;
    let source = 'planned';
    globalThis.fetch = async () => {
        const today = dom.window.document.querySelector('[data-work-hours-date]').value;
        return { ok: true, json: async () => ({
            today, selectedDate: today,
            people: [{ key: 'asaf', name: 'Asaf', active: true }, { key: 'eski', name: 'Eski', active: false }],
            records: [{ staff_key: 'asaf', work_date: today, minutes: 540, source }]
        }) };
    };
    context.after(() => { globalThis.fetch = previousFetch; dom.window.close(); });
    const { document } = dom.window;
    initWorkHours(document);
    await new Promise(resolve => setImmediate(resolve));
    const reminder = document.querySelector('[data-work-hours-reminder]');
    assert.equal(reminder.hidden, false);
    assert.equal(document.querySelector('.work-hours-entry-state').textContent, 'Henüz girilmedi');
    assert.equal(document.querySelector('[data-person="asaf"]').value, '540');

    source = 'recorded';
    dom.window.dispatchEvent(new dom.window.CustomEvent('staff-work-hours:changed'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reminder.hidden, true);
    assert.equal(document.querySelector('.work-hours-entry-state').textContent, 'Kaydedildi');
});

test('on a weekend nothing can be entered on the card and the reminder stays hidden, even if loading fails', async (context) => {
    context.mock.method(Date, 'now', () => Date.parse('2026-11-28T09:00:00.000Z'));
    const dom = new JSDOM(html, { url: 'https://portal.test/yetkili/' });
    const previousFetch = globalThis.fetch;
    let isDown = false;
    globalThis.fetch = async () => {
        if (isDown) throw new Error('offline');
        return { ok: true, json: async () => ({
            today: '2026-11-28', selectedDate: '2026-11-28', people: [{ key: 'asaf', name: 'Asaf', active: true }], records: []
        }) };
    };
    context.after(() => { globalThis.fetch = previousFetch; dom.window.close(); });
    const { document } = dom.window;
    const reminder = document.querySelector('[data-work-hours-reminder]');
    initWorkHours(document);
    assert.equal(reminder.hidden, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reminder.hidden, true);
    assert.equal(document.querySelector('[data-person="asaf"]').disabled, true);
    assert.equal(document.querySelector('[data-save="asaf"]').disabled, true);
    assert.match(document.querySelector('.work-hours-person-card').textContent, /Hafta sonu saat girilmez/);
    assert.match(document.querySelector('[data-work-hours-holiday]').textContent, /Bugün hafta sonu/);
    isDown = true;
    document.getElementById('btn-workspace-home').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reminder.hidden, true);
});
