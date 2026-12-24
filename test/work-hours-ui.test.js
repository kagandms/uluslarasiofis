import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { initWorkHours } from '../src/staff/work-hours.js';
import { readTimesheetForm, waitFor } from './helpers/timesheet-form.js';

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

test('renders one enabled Puantaj Oluştur button per person, template note, and no bulk export button', async () => {
    const originalFetch = globalThis.fetch;
    const { dom, downloads } = createDom();

    globalThis.fetch = async () => ({
        ok: true,
        async json() {
            return {
                selectedDate: '2026-10-15',
                today: '2026-11-27',
                people: [],
                records: [
                    { staff_key: 'asaf', work_date: '2026-10-15', minutes: 450 }
                ]
            };
        }
    });

    try {
        initWorkHours(dom.window.document);
        await flushMicrotasks();

        const root = dom.window.document.getElementById('staff-work-hours');
        const exportButtons = root.querySelectorAll('[data-export-timesheet]');
        assert.equal(exportButtons.length, 5);
        for (const button of exportButtons) {
            assert.equal(button.textContent, 'Puantaj Oluştur');
            assert.equal(button.disabled, false);
        }

        assert.doesNotMatch(root.textContent, /Tümünü aktar/i);
        assert.match(root.textContent, /okulun şablonuyla iner/i);

        const asafButton = root.querySelector('[data-export-timesheet="asaf"]');
        asafButton.click();
        await waitFor(() => downloads.length === 1);

        assert.equal(downloads.length, 1);
        assert.equal(downloads[0].download, 'Puantaj_2026-10_Asaf.xlsx');

        const status = root.querySelector('[data-work-hours-status]').textContent;
        // October 2026 has 22 weekdays; 1 recorded -> 21 missing weekdays.
        assert.match(status, /21 hafta içi günü eksik/);
        assert.match(status, /Puantaj_2026-10_Asaf\.xlsx indirildi/);
    } finally {
        globalThis.fetch = originalFetch;
        dom.window.close();
    }
});

test('stores form details per person in this browser and fills each person\'s own form', async () => {
    const originalFetch = globalThis.fetch;
    const { dom, downloads } = createDom();
    const requests = [];
    globalThis.fetch = async (url, options) => {
        requests.push({ url, options });
        return {
            ok: true,
            async json() {
                return { selectedDate: '2026-12-24', today: '2026-12-24', people: [], records: [] };
            }
        };
    };

    try {
        const { document } = dom.window;
        initWorkHours(document);
        await flushMicrotasks();
        const root = document.getElementById('staff-work-hours');
        const status = root.querySelector('[data-work-hours-status]');
        const field = (person, name) => root.querySelector(`[data-timesheet-person="${person}"][data-timesheet-field="${name}"]`);
        const type = (person, name, value) => {
            field(person, name).value = value;
            field(person, name).dispatchEvent(new dom.window.Event('input', { bubbles: true }));
        };

        assert.equal(field('asaf', 'unit').value, 'Uluslararası Ofis');
        root.querySelector('[data-export-timesheet="asaf"]').click();
        await waitFor(() => downloads.length === 1);
        assert.match(status.textContent, /eksik kalan bilgiler: Adı Soyadı, Bölümü, Sınıfı, Daire Başkanı, Genel Sekreter/);

        type('asaf', 'fullName', 'Örnek "Bir" <b>');
        type('asaf', 'department', 'Örnek Bölüm');
        type('asaf', 'classYear', '3. Sınıf');
        type('eyup', 'fullName', 'Örnek İki');
        type('', 'headName', 'Örnek Başkan');
        type('', 'secretaryName', 'Örnek Sekreter');
        root.querySelector('details[data-timesheet-info="asaf"]').open = true;

        const dateInput = root.querySelector('[data-work-hours-date]');
        dateInput.dispatchEvent(new dom.window.Event('change'));
        await flushMicrotasks();
        assert.equal(field('asaf', 'fullName').value, 'Örnek "Bir" <b>', 'values survive a re-render, escaped');
        assert.equal(root.querySelector('details[data-timesheet-info="asaf"]').open, true);
        assert.equal(root.querySelector('details[data-timesheet-info="eyup"]').open, false);

        root.querySelector('[data-export-timesheet="asaf"]').click();
        await waitFor(() => downloads.length === 2);
        assert.doesNotMatch(status.textContent, /eksik kalan bilgiler/);
        root.querySelector('[data-export-timesheet="eyup"]').click();
        await waitFor(() => downloads.length === 3);

        const read = async (index) => readTimesheetForm(new Uint8Array(await downloads[index].blob.arrayBuffer()));
        const [asaf, eyup] = [await read(1), await read(2)];
        assert.deepEqual(['E4', 'E6', 'E7', 'M17'].map(asaf.value), ['Örnek "Bir" <b>', 'Örnek Bölüm', '3. Sınıf', 'Örnek Başkan']);
        assert.deepEqual(['E4', 'E6', 'M17'].map(eyup.value), ['Örnek İki', null, 'Örnek Başkan']);
        assert.ok(requests.every(({ options }) => !options?.body), 'form details are never sent to the server');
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
                        people: [],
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
        root.querySelector('[data-export-timesheet="kagan_samet"]').click();
        await waitFor(() => downloads.length === 1);

        assert.equal(downloads.length, 1);
        assert.equal(downloads[0].download, 'Puantaj_2026-11_Kağan-Samet.xlsx');
        const form = await readTimesheetForm(new Uint8Array(await downloads[0].blob.arrayBuffer()));
        assert.equal(form.value('AN6'), 'Kasım');
        assert.equal(form.value('AD11'), 8);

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
    } finally {
        globalThis.fetch = originalFetch;
        dom.window.close();
    }
});
