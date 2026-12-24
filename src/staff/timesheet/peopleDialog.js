import { NO_AUTOFILL, openDialog, renderPinField, takePin } from './dialogShell.js';
import { escapeHtml } from './html.js';
import { showMonthEditor } from './monthEditor.js';
import { formatMonth, isActivePerson, payloadMonth, personName } from './monthSummary.js';
import { DEFAULT_UNIT, PERSON_FIELDS, TIMESHEET_FIELD_MAX_LENGTH } from './timesheetInfo.js';
import { addPerson, removePerson } from './workHoursApi.js';

const TITLE = 'Kişileri yönet';
const NAME_MAX_LENGTH = 40;

function renderNewPersonFields() {
    const field = (name, label, maxLength, value = '') => `<label class="work-hours-dialog-field"><span>${label}</span><input type="text" name="${name}" ${NO_AUTOFILL} maxlength="${maxLength}" value="${escapeHtml(value)}"${name === 'name' ? ' required' : ''}></label>`;
    return field('name', 'Karttaki ad', NAME_MAX_LENGTH)
        + PERSON_FIELDS.map(([key, label]) => field(key, label, TIMESHEET_FIELD_MAX_LENGTH, key === 'unit' ? DEFAULT_UNIT : '')).join('');
}

function renderPersonRow(person, highlight) {
    const [key, name] = [escapeHtml(person.key), escapeHtml(personName(person))];
    return `<li${person.key === highlight ? ' class="is-new"' : ''}><strong>${name}</strong><span class="work-hours-person-tools"><button class="btn btn-outline" type="button" data-edit-hours="${key}" aria-label="Saatleri düzenle: ${name}">Saatleri düzenle</button><button class="work-hours-quiet-button" type="button" data-remove-person="${key}" aria-label="Çıkar: ${name}">Çıkar</button></span></li>`;
}

/**
 * Dialog that adds a person to the list, takes one off it or edits somebody's month.
 *
 * @param {Document} doc
 * @param {{
 *   payload: object, onChanged: () => Promise<object | null>,
 *   reload: (payload: object, person: string, days: object[]) => Promise<object>,
 *   returnFocus: () => HTMLElement | null
 * }} options
 */
export function openPeopleDialog(doc, { payload: initialPayload, onChanged, reload, returnFocus }) {
    let payload = initialPayload;
    let people = payload.people.filter(isActivePerson);
    // Entries of the add form while another step is shown. Never contains the PIN.
    let draft = {};
    const shell = openDialog(doc, {
        title: TITLE,
        guard: () => (Object.keys(draft).length > 0 ? 'Eklenmemiş kişi bilgisi var.' : ''),
        returnFocus
    });

    const newPersonFields = () => [...shell.content.querySelectorAll('[data-add-person] input:not([data-pin])')];
    const keepDraft = () => {
        draft = Object.fromEntries(newPersonFields()
            .filter((input) => input.value !== input.defaultValue).map((input) => [input.name, input.value]));
    };
    const focusEditButton = (key) => [...shell.content.querySelectorAll('[data-edit-hours]')]
        .find((button) => button.dataset.editHours === key)?.focus();

    /** Refreshes the page behind the dialog, but stays on the month the dialog was opened for. */
    async function refreshPeople(nextPeople) {
        people = nextPeople;
        const fresh = await onChanged();
        payload = fresh?.selectedDate === payload.selectedDate ? fresh : { ...payload, people };
    }

    /** Validates the PIN field, then runs one request with the PIN already cleared from the page. */
    function submitWithPin(form, send) {
        const pinInput = form.querySelector('[data-pin]');
        if (!pinInput.value) {
            shell.setStatus('Şifreyi yazın.', 'error');
            pinInput.focus();
            return;
        }
        void shell.run(async () => {
            const pin = takePin(pinInput);
            shell.setStatus('Kaydediliyor…');
            await send(pin);
        });
    }

    function showList({ highlight } = {}) {
        const rows = people.map((person) => renderPersonRow(person, highlight)).join('');
        shell.setTitle(TITLE);
        shell.show(`<section><h4>Listedeki kişiler</h4><ul class="work-hours-dialog-people">${rows || '<li>Listede kimse yok.</li>'}</ul></section><form data-add-person autocomplete="off"><h4>Kişi ekle</h4><div class="work-hours-dialog-fields">${renderNewPersonFields()}${renderPinField(doc, 'work-hours-add-code')}</div><div class="work-hours-dialog-actions"><button class="btn btn-primary" type="submit">Ekle</button></div></form>`, {
            guard: () => {
                const form = shell.content.querySelector('[data-add-person]');
                const hasEntry = [...form.elements].some((field) => field.matches('input') && field.value !== field.defaultValue);
                return hasEntry ? 'Eklenmemiş kişi bilgisi var.' : '';
            }
        });
        for (const input of newPersonFields()) input.value = draft[input.name] ?? input.value;
        draft = {};
        shell.content.querySelector('[data-add-person]').addEventListener('submit', (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const details = Object.fromEntries(['name', ...PERSON_FIELDS.map(([key]) => key)]
                .map((key) => [key, form.elements.namedItem(key).value.trim()]));
            if (!details.name) {
                shell.setStatus('Karttaki adı yazın.', 'error');
                form.elements.namedItem('name').focus();
                return;
            }
            submitWithPin(form, async (pin) => {
                const { person } = await addPerson({ pin, ...details });
                await refreshPeople([...people.filter(({ key }) => key !== person.key), person]);
                showList({ highlight: person.key });
                shell.setStatus(`${personName(person)} listeye eklendi`, 'success');
                shell.content.querySelector('.is-new')?.scrollIntoView?.({ block: 'nearest' });
                shell.content.querySelector('[name="name"]').focus({ preventScroll: true });
            });
        });
    }

    function showHours(person) {
        const name = personName(person);
        keepDraft();
        shell.setTitle(`${name} — ${formatMonth(payloadMonth(payload))} saatleri`);
        showMonthEditor(shell, {
            payload,
            person,
            onCancel() {
                showList();
                shell.setStatus('');
                focusEditButton(person.key);
            },
            async onSaved(days) {
                payload = await reload(payload, person.key, days);
                showList();
                shell.setStatus(`${name}: ${days.length} gün kaydedildi`, 'success');
                focusEditButton(person.key);
            }
        });
    }

    function showRemoval(person) {
        keepDraft();
        const name = personName(person);
        shell.show(`<form data-confirm-removal autocomplete="off"><p>${escapeHtml(name)} listeden çıkarılsın mı? Geçmiş çalışma kayıtları silinmez; kaydı olan aylarda "Ayrıldı" olarak görünür.</p>${renderPinField(doc, 'work-hours-remove-code')}<div class="work-hours-dialog-actions"><button class="btn btn-danger" type="submit">Evet, çıkar</button><button class="btn btn-outline" type="button" data-cancel-removal>Vazgeç</button></div></form>`);
        shell.setStatus('');
        shell.content.querySelector('[data-cancel-removal]').addEventListener('click', () => {
            showList();
            shell.setStatus('');
            shell.content.querySelector('button').focus();
        });
        shell.content.querySelector('[data-confirm-removal]').addEventListener('submit', (event) => {
            event.preventDefault();
            submitWithPin(event.currentTarget, async (pin) => {
                await removePerson(person.key, pin);
                await refreshPeople(people.filter(({ key }) => key !== person.key));
                showList();
                shell.setStatus(`${name} listeden çıkarıldı. Geçmiş kayıtları duruyor.`, 'success');
            });
        });
        shell.content.querySelector('[data-pin]').focus();
    }

    shell.content.addEventListener('click', (event) => {
        const button = event.target.closest('[data-remove-person], [data-edit-hours]');
        if (!button) return;
        const { removePerson: removeKey, editHours: editKey } = button.dataset;
        const person = people.find(({ key }) => key === (editKey ?? removeKey));
        if (person) (editKey === undefined ? showRemoval : showHours)(person);
    });
    showList();
    shell.content.querySelector('button').focus();
}
