import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { buildTimesheet } from '../src/staff/timesheet/timesheetModel.js';
import { buildPrintHtml, printTimesheets } from '../src/staff/timesheet/timesheetPrint.js';
import { writeTimesheet } from '../src/staff/timesheet/timesheetWriter.js';
import { dayColumn } from '../src/staff/timesheet/templateMap.js';
import { readTimesheetForm, waitFor } from './helpers/timesheet-form.js';

const info = { fullName: 'Örnek <script>x</script> & "Bir"', unit: 'Örnek Birim', department: 'Örnek Bölüm', classYear: '3' };
const signatories = { headName: 'Örnek Başkan', secretaryName: 'Örnek Sekreter' };

function sheet(month, minutesByDay = {}) {
    const records = Object.entries(minutesByDay).map(([day, minutes]) => ({
        staff_key: 'test', work_date: `${month}-${day.padStart(2, '0')}`, minutes, source: 'recorded'
    }));
    return { timesheet: buildTimesheet({ month, today: `${month}-28`, person: { key: 'test', name: 'Örnek' }, records }), info, signatories };
}

function parse(sheets) {
    return new JSDOM(buildPrintHtml(sheets, 'Puantaj')).window.document;
}

const spanOf = (row) => [...row.cells].reduce((sum, cell) => sum + cell.colSpan, 0);
const cellText = (cell) => cell.textContent || null;

for (const [title, month, minutes] of [
    ['31 days with a record on the 31st', '2026-12', { 1: 390, 24: 0, 30: 300, 31: 60 }],
    ['31 days without a record on the 31st', '2026-12', { 1: 390 }],
    ['February', '2026-02', { 2: 450 }],
    ['leap February', '2028-02', { 29: 450 }],
    ['empty 30-day month', '2026-11', {}]
]) {
    test(`print and Excel show the same form: ${title}`, async () => {
        const current = sheet(month, minutes);
        const excel = await readTimesheetForm((await writeTimesheet(current.timesheet, current)).bytes);
        const document = parse([current]);
        const headers = [...document.querySelectorAll('.days .day')];
        const hours = [...document.querySelector('.hours').cells].slice(1, 32);
        for (let day = 1; day <= 31; day += 1) {
            const column = dayColumn(day);
            assert.equal(cellText(headers[day - 1]), excel.value(`${column}9`), `${column}9`);
            const value = excel.value(`${column}11`);
            assert.equal(cellText(hours[day - 1]), value === null ? null : String(value).replace('.', ','), `${column}11`);
            // The Excel form shades a column when its label starts with Ct or Pz.
            assert.equal(hours[day - 1].classList.contains('weekend'), /^(Ct|Pz)/.test(excel.value(`${column}9`) || ''), `${column} shading`);
        }
        const total = excel.value('AK11');
        assert.equal(cellText(document.querySelector('.hours .total')), total === null ? null : String(total).replace('.', ','));
        assert.deepEqual([...document.querySelectorAll('.info .value')].map((cell) => cell.textContent), ['E4', 'E5', 'E6', 'E7'].map(excel.value));
        assert.deepEqual([...document.querySelectorAll('.info .period')].filter((_, index) => index % 2).map((cell) => cell.textContent), ['AN4', 'AN5', 'AN6'].map((ref) => String(excel.value(ref))));
        const names = [...document.querySelectorAll('.sign .name')].map((cell) => cell.textContent).filter((text) => text !== 'ADI SOYADI');
        assert.deepEqual(names, ['D17', 'M17', 'AJ17'].map(excel.value));
        const columnCount = document.querySelectorAll('col').length;
        for (const row of document.querySelectorAll('tr')) assert.equal(spanOf(row), columnCount);
    });
}

test('only values too long for their column get the smaller size', () => {
    const wide = (document) => [...document.querySelectorAll('.hours .wide')].map((cell) => cell.textContent);
    assert.deepEqual(wide(parse([sheet('2026-12', { 1: 450, 2: 1440, 3: 810, 4: 1410 })])), ['13,5', '23,5']);
    const everyDay = Object.fromEntries(Array.from({ length: 31 }, (_, index) => [index + 1, 1410]));
    assert.equal(wide(parse([sheet('2026-12', everyDay)])).at(-1), '728,5');
});

test('one sheet per person and every value is escaped', () => {
    const document = parse([sheet('2026-12'), sheet('2026-12')]);
    assert.equal(document.querySelectorAll('.sheet').length, 2);
    assert.equal(document.querySelectorAll('script').length, 0);
});

test('prints once from a hidden frame without a pop-up and cleans up after printing', async (context) => {
    const dom = new JSDOM('<body></body>', { url: 'https://portal.test/yetkili/' });
    context.after(() => dom.window.close());
    const { document } = dom.window;
    dom.window.open = () => assert.fail('must not open a pop-up');
    let printed = 0;
    let frame;
    new dom.window.MutationObserver(() => {
        const added = document.querySelector('iframe');
        if (!added || added === frame) return;
        frame = added;
        frame.contentWindow.print = () => { printed += 1; };
        frame.addEventListener('load', () => { frame.contentWindow.print = () => { printed += 1; }; });
    }).observe(document.body, { childList: true });
    await printTimesheets(document, [sheet('2026-12')], 'Puantaj');
    assert.equal(printed, 1);
    assert.match(frame.srcdoc, /class="sheet"/);
    assert.ok(frame.isConnected);
    frame.contentWindow.dispatchEvent(new dom.window.Event('afterprint'));
    await waitFor(() => !frame.isConnected);
});
