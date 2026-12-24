import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTimesheet } from '../src/staff/timesheet/timesheetModel.js';
import { TIMESHEET_TEMPLATE_BASE64 } from '../src/staff/timesheet/timesheetTemplate.js';
import { formatTimesheetFileName, writeTimesheet } from '../src/staff/timesheet/timesheetWriter.js';
import { readTimesheetForm } from './helpers/timesheet-form.js';

const person = { key: 'test', name: 'Örnek' };

function build(month, minutesByDay = {}) {
    return buildTimesheet({
        month,
        today: `${month}-28`,
        person,
        records: Object.entries(minutesByDay).map(([day, minutes]) => ({
            staff_key: 'test', work_date: `${month}-${day.padStart(2, '0')}`, minutes
        }))
    });
}

const blankTemplate = () => readTimesheetForm(new Uint8Array(Buffer.from(TIMESHEET_TEMPLATE_BASE64, 'base64')));

test('fills personal details, period, hours and cached total into the university form', async () => {
    const { fileName, bytes } = await writeTimesheet(build('2026-12', { 1: 390, 24: 0, 30: 300 }), {
        info: { fullName: 'Örnek Öğrenci', unit: 'Örnek Birim', department: 'Örnek Bölüm', classYear: '3. Sınıf' },
        signatories: { headName: 'Örnek Başkan', secretaryName: 'Örnek Sekreter' }
    });
    const form = await readTimesheetForm(bytes);

    assert.equal(fileName, 'Puantaj_2026-12_Örnek-Öğrenci.xlsx');
    assert.deepEqual(
        ['E4', 'D17', 'E5', 'E6', 'E7', 'M17', 'AJ17', 'AN4', 'AN5', 'AN6'].map(form.value),
        ['Örnek Öğrenci', 'Örnek Öğrenci', 'Örnek Birim', 'Örnek Bölüm', '3. Sınıf', 'Örnek Başkan', 'Örnek Sekreter', 2026, 'Güz', 'Aralık']
    );
    assert.equal(form.value('E9'), 'S - 1.Ara.');
    assert.equal(form.value('AH9'), 'Ç - 30.Ara.');
    assert.equal(form.value('E11'), 6.5);
    assert.equal(form.value('F11'), null, 'a day without a record stays blank');
    assert.equal(form.value('AB11'), 0, 'a recorded zero stays zero');
    assert.equal(form.value('AH11'), 5);
    assert.equal(form.value('AK11'), 11.5);
    assert.match(form.cells.get('AK11').formula, /SUM\(E11:AJ11\)/);
});

test('keeps every cell style, merge and rule of the form', async () => {
    const [blank, filled] = [await blankTemplate(), await readTimesheetForm((await writeTimesheet(build('2026-12', { 31: 60 }))).bytes)];
    assert.deepEqual([...filled.cells].map(([ref, cell]) => [ref, cell.style]), [...blank.cells].map(([ref, cell]) => [ref, cell.style]));
    const afterData = (xml) => xml.slice(xml.indexOf('</sheetData>'));
    assert.equal(afterData(filled.xml), afterData(blank.xml));
    for (const name of Object.keys(blank.files).filter((file) => !file.endsWith('sheet1.xml'))) {
        assert.equal(filled.files[name], blank.files[name], name);
    }
});

test('labels the 31st only when that day has a record, and counts it', async () => {
    const without = await readTimesheetForm((await writeTimesheet(build('2026-12', { 30: 300 }))).bytes);
    assert.equal(without.value('AI9'), null);

    const withRecord = await readTimesheetForm((await writeTimesheet(build('2026-12', { 30: 300, 31: 240 }))).bytes);
    assert.equal(withRecord.value('AI9'), 'P - 31.Ara.');
    assert.equal(withRecord.cells.get('AI9').formula, "'Ref1'!$R38");
    assert.equal(withRecord.value('AI11'), 4);
    assert.equal(withRecord.value('AK11'), 9);
});

test('February has no March labels; terms follow the month', async () => {
    const february = await readTimesheetForm((await writeTimesheet(build('2026-02'))).bytes);
    assert.equal(february.value('AF9'), 'Ct - 28.Şub.');
    assert.deepEqual([february.value('AG9'), february.value('AH9'), february.value('AN5')], [null, null, 'Bahar']);
    assert.equal(february.value('AK11'), null, 'an empty month keeps the total blank');

    const leap = await readTimesheetForm((await writeTimesheet(build('2028-02'))).bytes);
    assert.equal(leap.value('AG9'), 'S - 29.Şub.');
    assert.equal(leap.value('AH9'), null);

    const terms = {};
    for (const month of ['01', '06', '07', '09']) terms[month] = (await readTimesheetForm((await writeTimesheet(build(`2026-${month}`))).bytes)).value('AN5');
    assert.deepEqual(terms, { '01': 'Güz', '06': 'Bahar', '07': 'Yaz Okulu', '09': 'Güz' });
});

test('writes hostile text as literal inline strings and never as formulas or markup', async () => {
    const value = '=HYPERLINK("https://evil.example") $& <b>&\u0001';
    const form = await readTimesheetForm((await writeTimesheet(build('2026-12'), { info: { fullName: value } })).bytes);
    assert.equal(form.value('E4'), value.replace('\u0001', ''));
    assert.equal(form.cells.get('E4').formula, null);
});

test('the committed template carries no names, author metadata or printer settings', async () => {
    const blank = await blankTemplate();
    for (const cell of ['E4', 'E5', 'E6', 'E7', 'D17', 'M17', 'AJ17']) assert.equal(blank.value(cell), null, cell);
    assert.match(blank.files['docProps/core.xml'], /<dc:creator><\/dc:creator>/);
    assert.match(blank.files['docProps/core.xml'], /<cp:lastModifiedBy><\/cp:lastModifiedBy>/);
    assert.doesNotMatch(Object.values(blank.files).join(''), /absPath|printerSettings|calcChain/);
});

test('rejects invalid data and builds safe file names', async () => {
    await assert.rejects(writeTimesheet(null), /Geçersiz puantaj verisi/);
    assert.equal(formatTimesheetFileName('2026-11', 'Kağan Samet'), 'Puantaj_2026-11_Kağan-Samet.xlsx');
    assert.equal(formatTimesheetFileName('2026-11', '../a:b'), 'Puantaj_2026-11_..ab.xlsx');
});
