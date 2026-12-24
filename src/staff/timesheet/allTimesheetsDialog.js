import { openDialog } from './dialogShell.js';
import { ZIP_TYPE, downloadFile } from './downloadFile.js';
import { escapeHtml } from './html.js';
import { buildSheet, formatMonth, formatMonthlyHours, isActivePerson, monthlyHours, payloadMonth, personName } from './monthSummary.js';
import { zipTimesheets } from './timesheetArchive.js';
import { printTimesheets } from './timesheetPrint.js';
import { writeTimesheet } from './timesheetWriter.js';

function peopleInMonth(payload) {
    const withRecords = new Set(payload.records.map((record) => record.staff_key));
    return payload.people.filter((person) => isActivePerson(person) || withRecords.has(person.key));
}

function renderPerson(payload, person) {
    const { timesheet, missingInfo } = buildSheet(payload, person);
    const notes = [
        isActivePerson(person) ? '' : 'Ayrıldı',
        timesheet.missingDays > 0 ? `${timesheet.missingDays} hafta içi günü eksik` : '',
        missingInfo.length > 0 ? 'form bilgisi eksik' : ''
    ].filter(Boolean);
    return `<li><strong>${escapeHtml(personName(person))}</strong><span>${formatMonthlyHours(monthlyHours(payload, person.key))}</span>${notes.length > 0 ? `<small>${notes.join(' · ')}</small>` : ''}</li>`;
}

/** Dialog that prints or downloads everybody's form of the month it was opened for. */
export function openAllTimesheetsDialog(doc, { payload, hasUnsavedInfo, returnFocus }) {
    const month = payloadMonth(payload);
    const people = peopleInMonth(payload);
    const shell = openDialog(doc, { title: `Tüm puantajlar — ${formatMonth(month)}`, returnFocus });
    const disabled = people.length === 0 ? ' disabled' : '';
    shell.show(`${hasUnsavedInfo ? '<p class="work-hours-dialog-note">Kaydedilmemiş form bilgisi var; formlara son kaydedilen bilgiler yazılır.</p>' : ''}<ul class="work-hours-dialog-people">${people.map((person) => renderPerson(payload, person)).join('') || '<li>Bu ay için kişi yok.</li>'}</ul><div class="work-hours-dialog-actions"><button class="btn btn-primary" type="button" data-dialog-action="print"${disabled}>Tümünü yazdır</button><button class="btn btn-outline" type="button" data-dialog-action="zip"${disabled}>Tümünü indir (ZIP)</button></div>`);

    const sheets = () => people.map((person) => buildSheet(payload, person));
    const actions = {
        print: () => shell.run(async () => {
            shell.setStatus('Yazdırma penceresi hazırlanıyor…');
            await printTimesheets(doc, sheets(), `Puantajlar_${month}`);
            shell.setStatus(`Yazdırma penceresi açıldı (${people.length} sayfa)`, 'success');
        }),
        zip: () => shell.run(async () => {
            shell.setStatus('Puantajlar hazırlanıyor…');
            const files = [];
            for (const { timesheet, info, signatories } of sheets()) {
                files.push(await writeTimesheet(timesheet, { info, signatories }));
            }
            const archive = await zipTimesheets(month, files);
            downloadFile(doc, archive, ZIP_TYPE);
            shell.setStatus(`${archive.fileName} indirildi (${files.length} puantaj)`, 'success');
        })
    };
    shell.content.addEventListener('click', (event) => {
        const action = event.target.closest('[data-dialog-action]')?.dataset.dialogAction;
        if (action) void actions[action]();
    });
    shell.content.querySelector('button:not([disabled])')?.focus();
}
