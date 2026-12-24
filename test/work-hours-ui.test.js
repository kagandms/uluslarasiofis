import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { initWorkHours } from '../src/staff/work-hours.js';
import { openTimesheetDialog, pressDialog, readTimesheetForm, waitFor } from './helpers/timesheet-form.js';

const WORK_HOURS_HTML = `
<!DOCTYPE html>
<html lang="tr">
<body>
    <aside class="work-hours-reminder" data-work-hours-reminder hidden></aside>
    <div id="staff-work-hours">
        <span data-work-hours-display></span>
        <input type="date" data-work-hours-date>
        <p data-work-hours-holiday hidden></p>
        <span data-work-hours-status></span>
        <div data-work-hours-table></div>
        <div data-work-hours-history></div>
    </div>
</body>
</html>
`;

function flushMicrotasks() {
    return new Promise((resolve) => setImmediate(resolve));
}

function createDom() {
    const dom = new JSDOM(WORK_HOURS_HTML, { url: 'https://portal.test/yetkili/' });
    const downloads = [];

    let lastBlob = null;
    dom.window.URL.createObjectURL = (blob) => {
        lastBlob = blob;
        return 'blob:https://portal.test/mock-timesheet';
    };
    dom.window.URL.revokeObjectURL = () => {};
    dom.window.HTMLAnchorElement.prototype.click = function mockClick() {
        downloads.push({ download: this.download, href: this.href, blob: lastBlob });
    };

    return { dom, downloads };
}

const PEOPLE = [
    { key: 'asaf', name: 'Asaf', fullName: '', unit: 'Uluslararası Ofis', department: '', classYear: '', active: true },
    { key: 'eyup', name: 'Eyüp', fullName: 'Örnek İki', unit: 'Uluslararası Ofis', department: '', classYear: '', active: true }
];

test('renders one enabled Puantaj Oluştur button per person of the payload; the dialog downloads the form', async () => {
    const originalFetch = globalThis.fetch;
    const { dom, downloads } = createDom();
    globalThis.fetch = async () => ({
        ok: true,
        async json() {
            return {
                selectedDate: '2026-10-15', today: '2026-11-27', people: PEOPLE,
                records: [{ staff_key: 'asaf', work_date: '2026-10-15', minutes: 450, source: 'recorded' }]
            };
        }
    });

    try {
        const { document } = dom.window;
        initWorkHours(document);
        await flushMicrotasks();

        const root = document.getElementById('staff-work-hours');
        const exportButtons = [...root.querySelectorAll('[data-export-timesheet]')];
        assert.deepEqual(exportButtons.map((button) => [button.dataset.exportTimesheet, button.textContent, button.disabled]), [
            ['asaf', 'Puantaj Oluştur', false], ['eyup', 'Puantaj Oluştur', false]
        ]);

        const dialog = openTimesheetDialog(document, 'asaf');
        // October 2026 has 22 weekdays; 1 recorded -> 21 missing weekdays.
        assert.match(dialog.textContent, /21 hafta içi günü eksik/);
        assert.match(dialog.textContent, /7\.5 saat/);
        pressDialog(dialog, 'excel');
        await waitFor(() => /indirildi/.test(dialog.textContent));
        assert.equal(downloads.length, 1);
        assert.equal(downloads[0].download, 'Puantaj_2026-10_Asaf.xlsx');
        assert.match(dialog.textContent, /Puantaj_2026-10_Asaf\.xlsx indirildi/);
    } finally {
        globalThis.fetch = originalFetch;
        dom.window.close();
    }
});

test('form details are saved to the site only on Kaydet, survive re-renders and fill the forms', async () => {
    const originalFetch = globalThis.fetch;
    const { dom, downloads } = createDom();
    dom.window.localStorage.setItem('staff-timesheet-info-v1', '{"people":{}}');
    let people = PEOPLE;
    let signatories = { headName: '', secretaryName: '' };
    const saves = [];
    globalThis.fetch = async (url, options = {}) => {
        if (!options.body) {
            return { ok: true, json: async () => ({ selectedDate: '2026-12-24', today: '2026-12-24', people, signatories, records: [] }) };
        }
        const body = JSON.parse(options.body);
        saves.push([options.method, url, body]);
        if (url.endsWith('/signatories')) {
            signatories = body;
            return { ok: true, json: async () => ({ signatories }) };
        }
        const { person: key, ...info } = body;
        people = people.map((person) => (person.key === key ? { ...person, ...info } : person));
        return { ok: true, json: async () => ({ person: people.find((person) => person.key === key) }) };
    };

    try {
        const { document, Event } = dom.window;
        initWorkHours(document);
        await flushMicrotasks();
        assert.equal(dom.window.localStorage.length, 0, 'the old browser copy is deleted');
        const root = document.getElementById('staff-work-hours');
        const field = (person, name) => root.querySelector(`[data-timesheet-person="${person}"][data-timesheet-field="${name}"]`);
        const type = (person, name, value) => {
            field(person, name).value = value;
            field(person, name).dispatchEvent(new Event('input', { bubbles: true }));
        };
        const submit = (person) => field(person, person ? 'fullName' : 'headName').form
            .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

        type('asaf', 'fullName', 'Örnek "Bir" <b>');
        type('asaf', 'department', 'Örnek Bölüm');
        type('', 'headName', 'Örnek Başkan');
        const toggle = (person) => root.querySelector(`[data-info-toggle="${person}"]`);
        const panel = (person) => document.getElementById(toggle(person).getAttribute('aria-controls'));
        assert.equal(toggle('asaf').getAttribute('aria-expanded'), 'false');
        assert.ok(panel('asaf').contains(field('asaf', 'fullName')));
        toggle('asaf').click();
        toggle('asaf').click();
        toggle('asaf').click();
        field('asaf', 'department').focus();
        root.querySelector('[data-save="eyup"]').click();
        await flushMicrotasks();
        await flushMicrotasks();

        assert.equal(field('asaf', 'fullName').value, 'Örnek "Bir" <b>', 'typing survives saving hours');
        assert.equal(toggle('asaf').getAttribute('aria-expanded'), 'true', 'the section stays open');
        assert.ok(toggle('asaf').parentElement.classList.contains('is-open'));
        assert.equal(toggle('eyup').getAttribute('aria-expanded'), 'false');
        assert.match(toggle('asaf').textContent, /Kaydedilmedi/);
        assert.match(toggle('eyup').textContent, /2 eksik/);
        assert.equal(document.activeElement, field('asaf', 'department'));
        assert.equal(saves.filter(([method]) => method === 'PUT').length, 0, 'typing alone sends nothing');
        const unsaved = openTimesheetDialog(document, 'asaf');
        assert.match(unsaved.textContent, /kaydedilmemiş değişiklik/);
        pressDialog(unsaved, 'close');

        submit('asaf');
        submit('asaf');
        submit('');
        await flushMicrotasks();
        await flushMicrotasks();
        assert.deepEqual(saves.filter(([method]) => method === 'PUT'), [
            ['PUT', '/api/staff/work-hours/people/info', { person: 'asaf', fullName: 'Örnek "Bir" <b>', unit: 'Uluslararası Ofis', department: 'Örnek Bölüm', classYear: '' }],
            ['PUT', '/api/staff/work-hours/signatories', { headName: 'Örnek Başkan', secretaryName: '' }]
        ], 'a double submit sends once');
        assert.match(field('asaf', 'fullName').form.textContent, /Kaydedildi/);
        assert.match(toggle('asaf').textContent, /1 eksik/);
        const save = root.querySelector('[data-info-save="asaf"]');
        assert.equal(save.getAttribute('aria-disabled'), 'true');
        type('asaf', 'classYear', '3');
        assert.equal(save.getAttribute('aria-disabled'), 'false');
        type('asaf', 'classYear', '');
        assert.equal(save.getAttribute('aria-disabled'), 'true', 'typing the saved value back leaves nothing to save');
        const sent = saves.length;
        submit('asaf');
        assert.equal(saves.length, sent);

        const dialog = openTimesheetDialog(document, 'asaf');
        assert.match(dialog.textContent, /boş kalan bilgiler: Sınıfı, Genel Sekreter\./);
        pressDialog(dialog, 'excel');
        await waitFor(() => downloads.length === 1);
        const form = await readTimesheetForm(new Uint8Array(await downloads[0].blob.arrayBuffer()));
        assert.deepEqual(['E4', 'E6', 'E7', 'M17'].map(form.value), ['Örnek "Bir" <b>', 'Örnek Bölüm', null, 'Örnek Başkan']);
        assert.equal(dom.window.localStorage.length, 0);
    } finally {
        globalThis.fetch = originalFetch;
        dom.window.close();
    }
});

test('uses the currently displayed month for download even while a date change is still loading', async () => {
    const originalFetch = globalThis.fetch;
    const { dom, downloads } = createDom();

    let resolvePendingFetch;
    let callCount = 0;

    globalThis.fetch = async () => {
        callCount += 1;
        if (callCount === 1) {
            return {
                ok: true,
                async json() {
                    return {
                        selectedDate: '2026-11-27',
                        today: '2026-11-27',
                        people: [{ key: 'kagan_samet', name: 'Kağan Samet', active: true }],
                        records: [
                            { staff_key: 'kagan_samet', work_date: '2026-11-26', minutes: 480 }
                        ]
                    };
                }
            };
        }

        return new Promise((resolve) => {
            resolvePendingFetch = resolve;
        });
    };

    try {
        initWorkHours(dom.window.document);
        await flushMicrotasks();

        const root = dom.window.document.getElementById('staff-work-hours');
        const dateInput = root.querySelector('[data-work-hours-date]');
        dateInput.value = '2026-10-15';
        dateInput.dispatchEvent(new dom.window.Event('change'));

        // While 2026-10-15 is still loading, click export on the currently displayed November month.
        const dialog = openTimesheetDialog(dom.window.document, 'kagan_samet');
        resolvePendingFetch({
            ok: true,
            async json() {
                return {
                    selectedDate: '2026-10-15',
                    today: '2026-11-27',
                    people: [],
                    records: []
                };
            }
        });
        await flushMicrotasks();

        // The late October response replaced the screen, but the open dialog still acts on November.
        assert.match(root.querySelector('[data-work-hours-display]').textContent, /15\.10\.2026/);
        pressDialog(dialog, 'excel');
        await waitFor(() => downloads.length === 1);

        assert.equal(downloads.length, 1);
        assert.equal(downloads[0].download, 'Puantaj_2026-11_Kağan-Samet.xlsx');
        const form = await readTimesheetForm(new Uint8Array(await downloads[0].blob.arrayBuffer()));
        assert.equal(form.value('AN6'), 'Kasım');
        assert.equal(form.value('AD11'), 8);
    } finally {
        globalThis.fetch = originalFetch;
        dom.window.close();
    }
});
