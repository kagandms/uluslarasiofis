import { openDialog } from './dialogShell.js';
import { XLSX_TYPE, downloadFile } from './downloadFile.js';
import { escapeHtml } from './html.js';
import { showMonthEditor } from './monthEditor.js';
import { buildSheet, formatMonth, formatMonthlyHours, isActivePerson, monthlyHours, payloadMonth, personName } from './monthSummary.js';
import { printTimesheets } from './timesheetPrint.js';
import { writeTimesheet } from './timesheetWriter.js';

/**
 * Dialog of one person and one month. It works on the payload it was opened with, so a month change
 * or a late response behind the dialog never changes what is printed, exported or edited.
 *
 * @param {Document} doc
 * @param {{
 *   payload: object, personKey: string, hasUnsavedInfo: boolean,
 *   reload: (payload: object, person: string, days: object[]) => Promise<object>,
 *   returnFocus: () => HTMLElement | null
 * }} options
 */
export function openPersonTimesheetDialog(doc, { payload: initialPayload, personKey, hasUnsavedInfo, reload, returnFocus }) {
    let payload = initialPayload;
    const month = payloadMonth(payload);
    const currentPerson = () => payload.people.find(({ key }) => key === personKey);
    const name = personName(currentPerson());
    const shell = openDialog(doc, { title: `${name} — ${formatMonth(month)} puantajı`, returnFocus });

    function showSummary() {
        const person = currentPerson();
        const { timesheet, missingInfo } = buildSheet(payload, person);
        const warnings = [
            timesheet.missingDays > 0 ? `Bu ayda ${timesheet.missingDays} hafta içi günü eksik.` : '',
            missingInfo.length > 0 ? `Formda boş kalan bilgiler: ${missingInfo.join(', ')}.` : '',
            hasUnsavedInfo ? 'Form bilgilerinde kaydedilmemiş değişiklik var; forma son kaydedilen bilgiler yazılır.' : ''
        ].filter(Boolean);
        shell.show(`<p class="work-hours-dialog-total">Aylık toplam <strong>${formatMonthlyHours(monthlyHours(payload, personKey))}</strong></p>${warnings.length > 0 ? `<ul class="work-hours-dialog-warnings">${warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join('')}</ul>` : ''}<div class="work-hours-dialog-actions"><button class="btn btn-primary" type="button" data-dialog-action="print">Yazdır</button>${isActivePerson(person) ? '<button class="btn btn-outline" type="button" data-dialog-action="edit">Düzenle</button>' : ''}<button class="btn btn-outline" type="button" data-dialog-action="excel">Excel indir</button></div>`);
        shell.content.querySelector('[data-dialog-action="print"]').focus();
    }

    function showEditor() {
        showMonthEditor(shell, {
            payload,
            person: currentPerson(),
            onCancel() {
                showSummary();
                shell.setStatus('');
            },
            async onSaved(days) {
                payload = await reload(payload, personKey, days);
                showSummary();
                shell.setStatus(`${days.length} gün kaydedildi`, 'success');
            }
        });
    }

    const actions = {
        edit: showEditor,
        print: () => shell.run(async () => {
            shell.setStatus('Yazdırma penceresi hazırlanıyor…');
            await printTimesheets(doc, [buildSheet(payload, currentPerson())], `Puantaj_${month}_${name}`);
            shell.setStatus('Yazdırma penceresi açıldı', 'success');
        }),
        excel: () => shell.run(async () => {
            shell.setStatus('Puantaj hazırlanıyor…');
            const { timesheet, info, signatories } = buildSheet(payload, currentPerson());
            const file = await writeTimesheet(timesheet, { info, signatories });
            downloadFile(doc, file, XLSX_TYPE);
            shell.setStatus(`${file.fileName} indirildi`, 'success');
        })
    };
    shell.content.addEventListener('click', (event) => {
        const action = event.target.closest('[data-dialog-action]')?.dataset.dialogAction;
        if (action) void actions[action]();
    });
    showSummary();
}
