import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { JSDOM } from 'jsdom';
import { initWorkHours } from '../src/staff/work-hours.js';
import { openTimesheetDialog, pressDialog, readTimesheetForm, waitFor } from './helpers/timesheet-form.js';

const html = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');
const PIN = '2468';
const TODAY = '2026-12-24';

function person(key, name, active = true) {
    return { key, name, fullName: '', unit: 'Uluslararası Ofis', department: '', classYear: '', active };
}

/** Small in-memory stand-in for the API of the contract. */
async function setup(context, { people, records = [], respond } = {}) {
    const dom = new JSDOM(html, { url: 'https://portal.test/yetkili/' });
    const { window } = dom;
    const state = {
        people: people || [person('asaf', 'Asaf'), person('eray', 'Eray'), person('eski', 'Eski', false)],
        records
    };
    const calls = [];
    const previousFetch = globalThis.fetch;
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });
    globalThis.fetch = async (url, options = {}) => {
        const body = options.body ? JSON.parse(options.body) : null;
        if (body) calls.push({ method: options.method, url, body });
        const custom = await respond?.({ url, options, body, state, reply });
        if (custom) return custom;
        if (!body) {
            const selectedDate = new URL(url, 'https://portal.test').searchParams.get('date') || TODAY;
            const month = selectedDate.slice(0, 7);
            const monthRecords = state.records.filter((record) => record.work_date.startsWith(month));
            return reply(200, {
                selectedDate, today: TODAY, month, records: monthRecords, signatories: { headName: '', secretaryName: '' },
                people: state.people.filter(({ active, key }) => active || monthRecords.some((record) => record.staff_key === key))
            });
        }
        if (url.endsWith('/month')) {
            for (const { date, minutes } of body.days) {
                if (date < TODAY && body.pin !== PIN) return reply(403, { error: { code: 'PIN_INVALID', message: 'Şifre yanlış.' } });
                state.records = state.records.filter((record) => record.staff_key !== body.person || record.work_date !== date);
                const source = date < TODAY ? 'corrected' : date === TODAY ? 'recorded' : 'planned';
                if (minutes !== null) state.records.push({ staff_key: body.person, work_date: date, minutes, source });
            }
            return reply(200, { person: body.person, month: body.month, changed: body.days.length });
        }
        if (url.endsWith('/people')) {
            const { pin, ...details } = body;
            if (pin !== PIN) return reply(403, { error: { code: 'PIN_INVALID', message: 'Şifre yanlış.' } });
            const added = { ...details, key: 'yeni', active: true };
            state.people.push(added);
            return reply(201, { person: added });
        }
        if (url.endsWith('/people/remove')) {
            state.people = state.people.map((entry) => (entry.key === body.person ? { ...entry, active: false } : entry));
            return reply(200, { person: body.person, active: false });
        }
        return reply(200, {});
    };
    const downloads = [];
    let blob;
    window.URL.createObjectURL = (value) => { blob = value; return 'blob:https://portal.test/1'; };
    window.URL.revokeObjectURL = () => {};
    window.HTMLAnchorElement.prototype.click = function click() { downloads.push({ name: this.download, blob }); };
    context.after(() => { globalThis.fetch = previousFetch; window.close(); });

    const { document } = window;
    initWorkHours(document);
    const load = async (date) => {
        const input = document.querySelector('[data-work-hours-date]');
        input.value = date;
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
        await settle();
    };
    await load(TODAY);
    return { window, document, state, calls, downloads, load };
}

const settle = async () => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

function setDay(window, dialog, date, value) {
    const select = dialog.querySelector(`[data-day="${date}"]`);
    select.value = value;
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
}

function submit(window, form) {
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
}

const status = (dialog) => dialog.querySelector('[data-dialog-status]').textContent;

test('cards separate planned hours, mark sources in the list and show a person who left read-only', async (context) => {
    const { document } = await setup(context, {
        people: [person('asaf', 'Asaf <b>'), person('eski', 'Eski', false)],
        records: [
            { staff_key: 'asaf', work_date: '2026-12-01', minutes: 450, source: 'recorded' },
            { staff_key: 'asaf', work_date: '2026-12-02', minutes: 540, source: 'corrected' },
            { staff_key: 'asaf', work_date: '2026-12-28', minutes: 570, source: 'planned' },
            { staff_key: 'eski', work_date: '2026-12-01', minutes: 60, source: 'recorded' }
        ]
    });
    const [active, inactive] = document.querySelectorAll('.work-hours-person-card');
    assert.match(active.textContent, /Aylık 16\.5 saat \+ 9\.5 planlı/);
    assert.equal(active.querySelector('h4').textContent, 'Asaf <b>');
    assert.match(inactive.textContent, /Ayrıldı/);
    assert.equal(inactive.querySelectorAll('select, input, [data-save]').length, 0);
    assert.ok(inactive.querySelector('[data-export-timesheet="eski"]'));
    const tags = [...document.querySelectorAll('.work-hours-history-item')].map((item) => item.querySelector('small')?.textContent ?? null);
    assert.deepEqual(tags, [null, 'Düzenlendi', 'Planlı', null]);
    const dialog = openTimesheetDialog(document, 'eski');
    assert.equal(dialog.querySelector('[data-dialog-action="edit"]'), null);
});

test('future days are planned without a PIN and only the changed days are sent', async (context) => {
    const { window, document, calls } = await setup(context, {
        records: [{ staff_key: 'asaf', work_date: '2026-12-29', minutes: 60, source: 'planned' }]
    });
    const dialog = openTimesheetDialog(document, 'asaf');
    pressDialog(dialog, 'edit');
    assert.equal(dialog.querySelectorAll('.work-hours-day').length, 31);
    assert.equal(dialog.querySelectorAll('[data-day]').length, 23, 'weekends offer no choice');
    assert.equal(dialog.querySelectorAll('.is-past').length, 17);
    assert.equal(dialog.querySelectorAll('.is-future').length, 5);
    setDay(window, dialog, '2026-12-28', '570');
    setDay(window, dialog, '2026-12-29', '');
    setDay(window, dialog, '2026-12-30', '60');
    setDay(window, dialog, '2026-12-30', '');
    assert.equal(dialog.querySelector('[data-pin-row]').hidden, true);
    assert.equal(dialog.querySelector('[data-edit-total]').textContent, '9.5 saat');

    const form = dialog.querySelector('[data-month-form]');
    submit(window, form);
    submit(window, form);
    await settle();
    assert.deepEqual(calls, [{
        method: 'PUT', url: '/api/staff/work-hours/month',
        body: { person: 'asaf', month: '2026-12', days: [{ date: '2026-12-28', minutes: 570 }, { date: '2026-12-29', minutes: null }] }
    }]);
    assert.equal(status(dialog), '2 gün kaydedildi');
    assert.match(dialog.textContent, /0 saat \+ 9\.5 planlı/);
    assert.match(document.querySelector('.work-hours-person-card').textContent, /9\.5 planlı/, 'the card is refreshed too');
});

test('past days need the PIN; a wrong one keeps the entries, clears the field and shows the server message', async (context) => {
    const { window, document, calls } = await setup(context);
    const dialog = openTimesheetDialog(document, 'asaf');
    pressDialog(dialog, 'edit');
    setDay(window, dialog, '2026-12-09', '540');
    const pin = dialog.querySelector('[data-pin]');
    assert.equal(dialog.querySelector('[data-pin-row]').hidden, false);
    assert.deepEqual([pin.type, pin.getAttribute('inputmode'), pin.autocomplete], ['password', 'numeric', 'off'], 'masked even without text masking');

    const form = dialog.querySelector('[data-month-form]');
    submit(window, form);
    assert.equal(calls.length, 0, 'nothing is sent without a PIN');

    pin.value = '0000';
    submit(window, form);
    assert.equal(pin.value, '');
    await settle();
    assert.equal(status(dialog), 'Şifre yanlış.');
    assert.equal(dialog.querySelector('[data-day="2026-12-09"]').value, '540');
    assert.equal(document.activeElement, pin);

    dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.ok(dialog.isConnected, 'Escape does not throw entries away');
    const leave = dialog.querySelector('[data-dialog-leave]');
    assert.equal(leave.hidden, false);
    leave.querySelector('[data-leave-cancel]').click();
    assert.equal(leave.hidden, true);
    assert.equal(document.activeElement, pin);

    pin.value = PIN;
    submit(window, form);
    await settle();
    assert.equal(calls.at(-1).body.pin, PIN);
    assert.match(dialog.textContent, /Aylık toplam 9 saat/);
    assert.equal(dialog.querySelector('[data-dialog-status]').dataset.tone, 'success');
    assert.doesNotMatch(document.documentElement.outerHTML, new RegExp(PIN));
    assert.equal(window.localStorage.length + window.sessionStorage.length, 0);

    pressDialog(dialog, 'close');
    assert.equal(document.querySelector('dialog.work-hours-dialog'), null);
    assert.equal(document.activeElement, document.querySelector('[data-export-timesheet="asaf"]'), 'focus returns to the re-rendered button');
});

test('an edit saves to the month the dialog was opened for, and shows the saved hours if reloading fails', async (context) => {
    let failReads = false;
    const { window, document, calls, load } = await setup(context, {
        respond: ({ body, reply }) => (failReads && !body ? reply(500, { error: { message: 'Okunamadı.' } }) : null)
    });
    await load('2026-11-10');
    const dialog = openTimesheetDialog(document, 'asaf');
    await load(TODAY);
    pressDialog(dialog, 'edit');
    setDay(window, dialog, '2026-11-03', '90');
    dialog.querySelector('[data-pin]').value = PIN;
    failReads = true;
    submit(window, dialog.querySelector('[data-month-form]'));
    await settle();
    assert.equal(calls[0].body.month, '2026-11');
    assert.match(dialog.textContent, /Kasım 2026/);
    assert.match(dialog.textContent, /Aylık toplam 1\.5 saat/);
});

test('the bulk dialog zips one form per active person and per person who left with records', async (context) => {
    const { document, downloads } = await setup(context, {
        people: [person('ali', 'Ali'), person('ali_2', 'ali'), person('eski', 'Eski', false)],
        records: [{ staff_key: 'eski', work_date: '2026-12-01', minutes: 60, source: 'recorded' }]
    });
    document.querySelector('[data-all-timesheets]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    assert.equal(dialog.querySelectorAll('.work-hours-dialog-people li').length, 3);
    pressDialog(dialog, 'zip');
    pressDialog(dialog, 'zip');
    await waitFor(() => /indirildi/.test(status(dialog)));
    assert.deepEqual(downloads.map(({ name }) => name), ['Puantajlar_2026-12.zip']);
    const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(await downloads[0].blob.arrayBuffer())));
    const entries = await reader.getEntries();
    assert.equal(new Set(entries.map(({ filename }) => filename.toLowerCase())).size, 3);
    const form = await readTimesheetForm(await entries[2].getData(new Uint8ArrayWriter()));
    assert.deepEqual([form.value('E4'), form.value('E11')], ['Eski', 1]);
    await reader.close();
});

test('people are added and removed with the PIN; removal is confirmed first', async (context) => {
    const { window, document, calls } = await setup(context);
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    let form = dialog.querySelector('[data-add-person]');
    assert.equal(form.elements.namedItem('unit').value, 'Uluslararası Ofis');
    form.elements.namedItem('name').value = 'Yeni';
    form.querySelector('[data-pin]').value = '1111';
    submit(window, form);
    await settle();
    assert.equal(status(dialog), 'Şifre yanlış.');
    assert.equal(form.elements.namedItem('name').value, 'Yeni', 'entries stay after an error');
    form.querySelector('[data-pin]').value = PIN;
    submit(window, form);
    await settle();
    assert.deepEqual(calls.at(-1).body, { pin: PIN, name: 'Yeni', fullName: '', unit: 'Uluslararası Ofis', department: '', classYear: '' });
    assert.ok(document.querySelector('[data-export-timesheet="yeni"]'), 'the new card appears');
    assert.equal(status(dialog), 'Yeni listeye eklendi');
    assert.equal(dialog.querySelector('[data-dialog-status]').dataset.tone, 'success');
    assert.match(dialog.querySelector('li.is-new').textContent, /Yeni/);
    const emptyForm = [...dialog.querySelectorAll('[data-add-person] input')].map((input) => input.value);
    assert.deepEqual(emptyForm, ['', '', 'Uluslararası Ofis', '', '', '']);

    const before = calls.length;
    dialog.querySelector('[data-remove-person="eray"]').click();
    assert.match(dialog.textContent, /Geçmiş çalışma kayıtları silinmez/);
    assert.equal(calls.length, before);
    form = dialog.querySelector('[data-confirm-removal]');
    form.querySelector('[data-pin]').value = PIN;
    submit(window, form);
    await settle();
    assert.deepEqual([calls.at(-1).url, calls.at(-1).body], ['/api/staff/work-hours/people/remove', { pin: PIN, person: 'eray' }]);
    assert.equal(document.querySelector('[data-export-timesheet="eray"]'), null);
    assert.equal(dialog.querySelector('[data-remove-person="eray"]'), null);
});

test('an old weekend record can only be removed, and corrected days are tagged', async (context) => {
    const { window, document, calls } = await setup(context, {
        records: [
            { staff_key: 'asaf', work_date: '2026-12-05', minutes: 300, source: 'recorded' },
            { staff_key: 'asaf', work_date: '2026-12-09', minutes: 540, source: 'corrected' }
        ]
    });
    const dialog = openTimesheetDialog(document, 'asaf');
    pressDialog(dialog, 'edit');
    const weekend = dialog.querySelector('[data-day="2026-12-05"]');
    assert.deepEqual([...weekend.options].map((option) => [option.value, option.textContent]), [['300', '5 saat'], ['', 'Kaydı kaldır']]);
    const tagged = [...dialog.querySelectorAll('.work-hours-day')].filter((day) => /Düzenlendi/.test(day.textContent));
    assert.deepEqual(tagged.map((day) => day.querySelector('select').dataset.day), ['2026-12-09']);
    setDay(window, dialog, '2026-12-05', '');
    dialog.querySelector('[data-pin]').value = PIN;
    submit(window, dialog.querySelector('[data-month-form]'));
    await settle();
    assert.deepEqual(calls.at(-1).body.days, [{ date: '2026-12-05', minutes: null }]);
});

test('the card of a corrected day says Düzenlendi', async (context) => {
    const { document, load } = await setup(context, {
        records: [{ staff_key: 'asaf', work_date: '2026-12-09', minutes: 540, source: 'corrected' }]
    });
    await load('2026-12-09');
    assert.match(document.querySelector('.work-hours-person-card').textContent, /09\.12\.2026 9 saat Düzenlendi/);
});

test('backdrop closes, a drag out of the dialog does not, and the X offers a way out of unsaved entries', async (context) => {
    const { window, document } = await setup(context);
    const press = (target, type) => target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: 5, clientY: 5 }));
    const open = () => {
        document.querySelector('[data-manage-people]').click();
        return document.querySelector('dialog.work-hours-dialog');
    };
    let dialog = open();
    press(dialog.querySelector('[name="name"]'), 'pointerdown');
    press(dialog, 'click');
    assert.ok(dialog.isConnected, 'text selection that ends outside keeps it open');
    press(dialog, 'pointerdown');
    press(dialog, 'click');
    assert.equal(dialog.isConnected, false);
    assert.equal(document.activeElement, document.querySelector('[data-manage-people]'));

    dialog = open();
    dialog.querySelector('[name="name"]').value = 'Yarım';
    press(dialog, 'pointerdown');
    press(dialog, 'click');
    assert.ok(dialog.isConnected);
    pressDialog(dialog, 'close');
    assert.match(dialog.querySelector('[data-leave-text]').textContent, /Eklenmemiş kişi bilgisi/);
    dialog.querySelector('[data-leave-confirm]').click();
    assert.equal(dialog.isConnected, false);
});

test('closing waits for the animation but never hangs, and repeated clicks close once', async (context) => {
    const { window, document } = await setup(context);
    window.matchMedia = () => ({ matches: true });
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    pressDialog(dialog, 'close');
    pressDialog(dialog, 'close');
    assert.ok(dialog.isConnected);
    assert.ok(dialog.classList.contains('is-closing'));
    await waitFor(() => !dialog.isConnected);
});

test('nothing closes the dialog while a request runs', async (context) => {
    let release;
    const { window, document } = await setup(context, {
        respond: ({ url, reply }) => (url.endsWith('/people/remove')
            ? new Promise((resolve) => { release = () => resolve(reply(200, {})); }) : null)
    });
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    dialog.querySelector('[data-remove-person="eray"]').click();
    dialog.querySelector('[data-pin]').value = PIN;
    submit(window, dialog.querySelector('[data-confirm-removal]'));
    dialog.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    pressDialog(dialog, 'close');
    assert.ok(dialog.isConnected);
    release();
    await settle();
    pressDialog(dialog, 'close');
    assert.equal(dialog.isConnected, false);
});

test('where the browser can mask text, no PIN field is a password field', async (context) => {
    const { window, document } = await setup(context);
    window.CSS = { supports: (property) => property === '-webkit-text-security' };
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    const check = () => {
        assert.equal(dialog.querySelectorAll('[type="password"]').length, 0);
        const pin = dialog.querySelector('[data-pin]');
        assert.match(pin.getAttribute('style'), /-webkit-text-security:\s*disc/);
        assert.deepEqual(['spellcheck', 'autocapitalize', 'data-lpignore', 'autocomplete'].map((name) => pin.getAttribute(name)), ['false', 'off', 'true', 'off']);
        assert.doesNotMatch(pin.name, /pin|pass|sifre/i);
        const copy = new window.Event('copy', { bubbles: true, cancelable: true });
        pin.dispatchEvent(copy);
        assert.equal(copy.defaultPrevented, true);
    };
    check();
    dialog.querySelector('[data-remove-person="asaf"]').click();
    check();
    pressDialog(dialog, 'close');
    const person = openTimesheetDialog(document, 'asaf');
    pressDialog(person, 'edit');
    assert.equal(person.querySelectorAll('[type="password"]').length, 0);
});

test('Kişileri yönet edits the hours of a person, keeps the unsaved new person and returns to the list', async (context) => {
    const { window, document, calls } = await setup(context);
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    const title = () => dialog.querySelector('h3').textContent;
    const field = (name) => dialog.querySelector(`[data-add-person] [name="${name}"]`);
    const editButton = (key) => dialog.querySelector(`[data-edit-hours="${key}"]`);
    assert.deepEqual([...dialog.querySelectorAll('[data-edit-hours]')].map((button) => button.getAttribute('aria-label')), ['Saatleri düzenle: Asaf', 'Saatleri düzenle: Eray']);
    field('name').value = 'Yarım';
    field('unit').value = '';
    dialog.querySelector('[data-add-person] [data-pin]').value = PIN;

    editButton('eray').click();
    assert.equal(title(), 'Eray — Aralık 2026 saatleri');
    pressDialog(dialog, 'close');
    assert.ok(dialog.isConnected, 'the kept entries are not lost by closing from the editor');
    assert.match(dialog.querySelector('[data-leave-text]').textContent, /Eklenmemiş kişi/);
    dialog.querySelector('[data-leave-cancel]').click();
    dialog.querySelector('[data-cancel-edit]').click();
    assert.equal(title(), 'Kişileri yönet');
    assert.deepEqual([field('name').value, field('unit').value, dialog.querySelector('[data-pin]').value], ['Yarım', '', '']);
    assert.equal(document.activeElement, editButton('eray'));
    assert.equal(calls.length, 0);

    editButton('eray').click();
    setDay(window, dialog, '2026-12-28', '570');
    setDay(window, dialog, '2026-12-09', '60');
    dialog.querySelector('[data-pin]').value = PIN;
    submit(window, dialog.querySelector('[data-month-form]'));
    await settle();
    assert.deepEqual(calls.map(({ body }) => [body.person, body.month, body.days.length]), [['eray', '2026-12', 2]]);
    assert.equal(status(dialog), 'Eray: 2 gün kaydedildi');
    assert.equal(dialog.querySelector('[data-dialog-status]').dataset.tone, 'success');
    assert.equal(title(), 'Kişileri yönet');
    assert.equal(field('name').value, 'Yarım');
    assert.equal(document.activeElement, editButton('eray'));
    const card = document.querySelector('[data-export-timesheet="eray"]').closest('article');
    assert.match(card.textContent, /Aylık 1 saat \+ 9\.5 planlı/, 'the card behind is refreshed');

    editButton('eray').click();
    assert.equal(dialog.querySelector('[data-day="2026-12-28"]').value, '570', 'a second edit starts from the saved hours');
});

test('a person added in the dialog can be edited at once, even if the page could not be reloaded', async (context) => {
    let failReads = false;
    const { window, document, calls } = await setup(context, {
        respond: ({ body, reply }) => (failReads && !body ? reply(500, { error: { message: 'Okunamadı.' } }) : null)
    });
    document.querySelector('[data-manage-people]').click();
    const dialog = document.querySelector('dialog.work-hours-dialog');
    const form = dialog.querySelector('[data-add-person]');
    form.elements.namedItem('name').value = 'Yeni';
    form.querySelector('[data-pin]').value = PIN;
    failReads = true;
    submit(window, form);
    await settle();
    dialog.querySelector('[data-edit-hours="yeni"]').click();
    setDay(window, dialog, '2026-12-28', '60');
    submit(window, dialog.querySelector('[data-month-form]'));
    await settle();
    assert.equal(calls.at(-1).body.person, 'yeni');
    dialog.querySelector('[data-edit-hours="yeni"]').click();
    assert.equal(dialog.querySelector('[data-day="2026-12-28"]').value, '60');
});
