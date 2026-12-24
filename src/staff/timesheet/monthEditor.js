import { NO_AUTOFILL, renderPinField, takePin } from './dialogShell.js';
import { escapeHtml } from './html.js';
import { payloadMonth, personName } from './monthSummary.js';
import { buildTimesheet } from './timesheetModel.js';
import { saveMonth } from './workHoursApi.js';

const HALF_HOURS = Array.from({ length: 49 }, (_, index) => index * 30);
const PIN_ERRORS = new Set(['PIN_REQUIRED', 'PIN_INVALID']);

function dayKind(date, today) {
    if (date < today) return ['is-past', 'Geçmiş'];
    return date === today ? ['is-today', 'Bugün'] : ['is-future', 'Gelecek · planlı'];
}

function renderOptions(minutes, isWeekend) {
    const option = (value, label, isSelected) => `<option value="${value}"${isSelected ? ' selected' : ''}>${label}</option>`;
    // An old weekend record can only be removed.
    if (isWeekend) return option(minutes, `${minutes / 60} saat`, true) + option('', 'Kaydı kaldır', false);
    const choices = minutes === null || HALF_HOURS.includes(minutes) ? HALF_HOURS : [...HALF_HOURS, minutes];
    return option('', 'Kayıt yok', minutes === null)
        + choices.map((choice) => option(choice, `${choice / 60} saat`, choice === minutes)).join('');
}

function renderDay({ date, weekday, isWeekend, minutes }, today, isCorrected) {
    const [kindClass, kindLabel] = dayKind(date, today);
    const [year, month, day] = date.split('-');
    const tag = isCorrected ? '<span class="work-hours-record-tag is-corrected">Düzenlendi</span>' : '';
    const heading = `<span class="work-hours-day-name">${weekday}</span><strong>${day}.${month}.${year}</strong>`;
    if (isWeekend && minutes === null) {
        return `<div class="work-hours-day is-weekend">${heading}<span class="work-hours-day-off">Hafta sonu</span></div>`;
    }
    return `<label class="work-hours-day ${kindClass}${isWeekend ? ' is-weekend' : ''}">${heading}<select data-day="${date}" data-initial="${minutes ?? ''}" ${NO_AUTOFILL}>${renderOptions(minutes, isWeekend)}</select><small>${tag || (isWeekend ? 'Hafta sonu' : kindLabel)}</small></label>`;
}

/**
 * Shows the whole month of one person as editable days inside an open dialog.
 *
 * @param {ReturnType<import('./dialogShell.js').openDialog>} shell
 * @param {{ payload: object, person: object, onSaved: (days: object[]) => Promise<void>, onCancel: () => void }} options
 */
export function showMonthEditor(shell, { payload, person, onSaved, onCancel }) {
    const { today } = payload;
    const month = payloadMonth(payload);
    const { days } = buildTimesheet({ month, today, person: { key: person.key, name: personName(person) }, records: payload.records });
    const correctedDates = new Set(payload.records
        .filter((record) => record.staff_key === person.key && record.source === 'corrected').map((record) => record.work_date));
    const selects = () => [...shell.content.querySelectorAll('[data-day]')];
    const changedDays = () => selects()
        .filter((select) => select.value !== select.dataset.initial)
        .map((select) => ({ date: select.dataset.day, minutes: select.value === '' ? null : Number(select.value) }));

    shell.show(`<form data-month-form autocomplete="off"><p class="work-hours-dialog-note">Geçmiş günü değiştirmek şifre ister ve gün "Düzenlendi" olarak işaretlenir. Gelecek günler planlı saat olarak kaydedilir.</p><div class="work-hours-month-grid" role="group" aria-label="${escapeHtml(personName(person))} ay günleri">${days.map((day) => renderDay(day, today, correctedDates.has(day.date))).join('')}</div><p class="work-hours-dialog-total">Toplam <strong data-edit-total></strong></p><div data-pin-row hidden>${renderPinField(shell.element.ownerDocument, 'work-hours-month-code')}</div><div class="work-hours-dialog-actions"><button class="btn btn-primary" type="submit">Kaydet</button><button class="btn btn-outline" type="button" data-cancel-edit>Vazgeç</button></div></form>`, {
        guard: () => (changedDays().length > 0 ? 'Kaydedilmemiş gün değişikliği var.' : '')
    });

    const pinRow = shell.content.querySelector('[data-pin-row]');
    const pinInput = pinRow.querySelector('[data-pin]');
    const refresh = () => {
        const changed = changedDays();
        const minutes = selects().reduce((sum, select) => sum + Number(select.value), 0);
        shell.content.querySelector('[data-edit-total]').textContent = `${minutes / 60} saat`;
        pinRow.hidden = !changed.some(({ date }) => date < today);
        if (pinRow.hidden) pinInput.value = '';
        const changedDates = new Set(changed.map(({ date }) => date));
        for (const select of selects()) select.parentElement.classList.toggle('is-changed', changedDates.has(select.dataset.day));
    };
    refresh();
    shell.setStatus('');

    shell.content.querySelector('.work-hours-month-grid').addEventListener('change', refresh);
    shell.content.querySelector('[data-cancel-edit]').addEventListener('click', onCancel);
    shell.content.querySelector('[data-month-form]').addEventListener('submit', (event) => {
        event.preventDefault();
        const changed = changedDays();
        if (changed.length === 0) {
            shell.setStatus('Değişiklik yapılmadı.');
            return;
        }
        if (!pinRow.hidden && !pinInput.value) {
            shell.setStatus('Geçmiş günleri değiştirmek için şifreyi yazın.', 'error');
            pinInput.focus();
            return;
        }
        let needsPin = false;
        void shell.run(async () => {
            const pin = takePin(pinInput);
            shell.setStatus('Kaydediliyor…');
            try {
                await saveMonth({ person: person.key, month, days: changed, ...(pin ? { pin } : {}) });
            } catch (error) {
                // The day may have changed on the server since the month was loaded.
                needsPin = PIN_ERRORS.has(error.code);
                if (needsPin) pinRow.hidden = false;
                throw error;
            }
            await onSaved(changed);
        }).then(() => {
            if (needsPin) pinInput.focus();
        });
    });
    selects()[0].focus();
}
