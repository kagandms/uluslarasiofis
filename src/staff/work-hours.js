import { NO_AUTOFILL } from './timesheet/dialogShell.js';
import { openAllTimesheetsDialog } from './timesheet/allTimesheetsDialog.js';
import { escapeHtml } from './timesheet/html.js';
import { isActivePerson, isWeekend, monthlyHours, personName } from './timesheet/monthSummary.js';
import { openPeopleDialog } from './timesheet/peopleDialog.js';
import { openPersonTimesheetDialog } from './timesheet/personTimesheetDialog.js';
import {
    PERSON_FIELDS,
    SIGNATORY_FIELDS,
    TIMESHEET_FIELD_MAX_LENGTH,
    pickFields,
    removeLegacyTimesheetStorage
} from './timesheet/timesheetInfo.js';
import { fetchWorkHours, savePersonInfo, saveSignatories, saveTodayHours } from './timesheet/workHoursApi.js';

// Owner key of the shared signatory names among the per-person form details.
const SIGNATORIES = '';

const REMINDER_VISIBILITY_COOLDOWN_MS = 60_000;

const renderedPayloads = new WeakMap();
const latestRequestIds = new WeakMap();
const reminderSyncStates = new WeakMap();
const inFlightReminderRefreshes = new WeakMap();
const entryStates = new WeakMap();

function getIstanbulToday() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Istanbul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date(Date.now()));
}

function getReminderState(doc) {
    let state = reminderSyncStates.get(doc);
    if (!state) {
        state = {
            lastSyncedAt: 0,
            syncedToday: null,
            allSavedForToday: false
        };
        reminderSyncStates.set(doc, state);
    }
    return state;
}

function resetReminderState(doc) {
    const state = getReminderState(doc);
    state.lastSyncedAt = 0;
    state.syncedToday = null;
    state.allSavedForToday = false;
}

function shouldSkipVisibilityRefresh(doc) {
    const state = getReminderState(doc);
    const currentToday = getIstanbulToday();
    if (state.syncedToday && state.syncedToday !== currentToday) {
        resetReminderState(doc);
        return false;
    }
    if (state.allSavedForToday && state.syncedToday === currentToday) {
        return true;
    }
    if (state.lastSyncedAt > 0 && Date.now() - state.lastSyncedAt < REMINDER_VISIBILITY_COOLDOWN_MS) {
        return true;
    }
    return false;
}

function formatDisplayDate(date) {
    const [year, month, day] = date.split('-');
    return `${day}.${month}.${year}`;
}

/** Last day staff may open: the server accepts planned hours up to one month ahead. */
function lastSelectableDate(today) {
    const [year, month] = today.split('-').map(Number);
    return new Date(Date.UTC(year, month + 1, 0)).toISOString().slice(0, 10);
}

/** What staff typed or chose but has not saved yet; it has to survive every re-render. */
function getEntryState(root) {
    let state = entryStates.get(root);
    if (!state) {
        state = { openInfo: new Set(), infoDrafts: new Map(), infoNotes: new Map(), savingInfo: new Set(), hourDrafts: new Map(), savingHours: new Set() };
        entryStates.set(root, state);
    }
    return state;
}

function setStatus(root, text, tone = '') {
    const status = root.querySelector('[data-work-hours-status]');
    status.dataset.tone = tone;
    status.textContent = text;
}

/** Loads and shows one date. Returns the payload even if a newer request already replaced the screen. */
async function loadDate(root, date) {
    const requestId = (latestRequestIds.get(root) || 0) + 1;
    latestRequestIds.set(root, requestId);
    setStatus(root, 'Kayıtlar yükleniyor…');
    try {
        const payload = await fetchWorkHours(date);
        if (latestRequestIds.get(root) !== requestId) return payload;
        renderMonth(root, payload);
        if (payload.selectedDate === payload.today) updateReminder(root.ownerDocument, payload);
        setStatus(root, formatDisplayDate(payload.selectedDate));
        root.querySelector('[data-work-hours-display]').textContent = `Seçili gün: ${formatDisplayDate(payload.selectedDate)}`;
        return payload;
    } catch (error) {
        if (latestRequestIds.get(root) === requestId) {
            setStatus(root, error.message || 'Kayıtlar yüklenemedi. Sayfayı yenileyip tekrar deneyin.', 'error');
        }
        return null;
    }
}

function updateReminder(document, payload) {
    const saved = new Set(payload.records
        .filter(record => record.work_date === payload.today && record.source !== 'planned').map(record => record.staff_key));
    const people = (payload.people || []).filter(isActivePerson);
    // Nothing can be entered on a weekend, so there is nothing to remind of either.
    const allSavedForToday = isWeekend(payload.today) || people.length > 0 && people.every(({ key }) => saved.has(key));
    const state = getReminderState(document);
    state.lastSyncedAt = Date.now();
    state.syncedToday = typeof payload.today === 'string' && payload.today ? payload.today : getIstanbulToday();
    state.allSavedForToday = allSavedForToday;
    const reminder = document.querySelector('[data-work-hours-reminder]');
    if (!reminder) return;
    reminder.hidden = allSavedForToday;
}

const infoFieldsOf = (owner) => (owner === SIGNATORIES ? SIGNATORY_FIELDS : PERSON_FIELDS);

function savedInfo(payload, owner) {
    const source = owner === SIGNATORIES ? payload.signatories : payload.people.find(({ key }) => key === owner);
    return pickFields(source, infoFieldsOf(owner));
}

/** Short state shown on the closed row and next to the save button. */
function describeInfo(root, payload, owner) {
    const { infoDrafts, infoNotes, savingInfo } = getEntryState(root);
    const isDirty = infoDrafts.has(owner);
    const missing = Object.values(savedInfo(payload, owner)).filter((value) => !value.trim()).length;
    let badge = missing > 0 ? ['is-empty', `${missing} eksik`] : ['is-saved', 'Tamam'];
    if (isDirty) badge = ['is-planned', 'Kaydedilmedi'];
    return {
        badge,
        canSave: isDirty && !savingInfo.has(owner),
        saveLabel: savingInfo.has(owner) ? 'Kaydediliyor…' : 'Kaydet',
        note: infoNotes.get(owner) || (isDirty ? { tone: 'unsaved', text: 'Kaydedilmemiş değişiklik var' } : { tone: '', text: '' })
    };
}

/**
 * Collapsible form details of one person, or the shared signatory names. The panel stays in the page
 * and is hidden by CSS (height and visibility), so opening and closing can both be animated.
 */
function renderInfoSection(root, payload, owner, title) {
    const { openInfo, infoDrafts } = getEntryState(root);
    const { badge, canSave, saveLabel, note } = describeInfo(root, payload, owner);
    const values = { ...savedInfo(payload, owner), ...infoDrafts.get(owner) };
    const id = escapeHtml(owner);
    // Person keys never contain a hyphen, so the shared section cannot collide with one of them.
    const panelId = `work-hours-info-${id || 'shared-signatories'}`;
    const isOpen = openInfo.has(owner);
    const inputs = infoFieldsOf(owner).map(([field, label]) => `<label class="work-hours-info-field is-${field}"><span>${label}</span><input type="text" ${NO_AUTOFILL} maxlength="${TIMESHEET_FIELD_MAX_LENGTH}" data-timesheet-person="${id}" data-timesheet-field="${field}" value="${escapeHtml(values[field])}"></label>`).join('');
    return `<div class="work-hours-info${isOpen ? ' is-open' : ''}" data-timesheet-info="${id}"><button class="work-hours-info-toggle" type="button" data-info-toggle="${id}" aria-expanded="${isOpen}" aria-controls="${panelId}"><span class="work-hours-info-title">${title}</span><span class="work-hours-entry-state ${badge[0]}" data-info-badge>${badge[1]}</span><svg class="work-hours-info-chevron" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"></path></svg></button><div class="work-hours-info-panel" id="${panelId}"><div class="work-hours-info-clip"><form data-timesheet-info-form="${id}"><div class="work-hours-info-fields">${inputs}</div><div class="work-hours-info-actions"><button class="btn btn-primary" type="submit" data-info-save="${id}" aria-disabled="${!canSave}">${saveLabel}</button><span data-timesheet-info-note data-tone="${note.tone}" role="status">${escapeHtml(note.text)}</span></div></form></div></div></div>`;
}

function findInfoSection(root, owner) {
    return findByData(root, 'data-timesheet-info', owner);
}

/** Shows the current state without rendering the fields again. */
function refreshInfoState(root, owner) {
    const section = findInfoSection(root, owner);
    if (!section) return;
    const { badge, canSave, saveLabel, note } = describeInfo(root, renderedPayloads.get(root), owner);
    const badgeElement = section.querySelector('[data-info-badge]');
    badgeElement.className = `work-hours-entry-state ${badge[0]}`;
    badgeElement.textContent = badge[1];
    const save = section.querySelector('[data-info-save]');
    save.setAttribute('aria-disabled', String(!canSave));
    save.textContent = saveLabel;
    const noteElement = section.querySelector('[data-timesheet-info-note]');
    noteElement.dataset.tone = note.tone;
    if (noteElement.textContent !== note.text) noteElement.textContent = note.text;
}

function toggleInfo(root, owner) {
    const { openInfo } = getEntryState(root);
    const isOpen = !openInfo.has(owner);
    if (isOpen) openInfo.add(owner);
    else openInfo.delete(owner);
    const section = findInfoSection(root, owner);
    section.classList.toggle('is-open', isOpen);
    section.querySelector('[data-info-toggle]').setAttribute('aria-expanded', String(isOpen));
}

const RECORD_TAGS = { planned: 'Planlı', corrected: 'Düzenlendi' };

function renderSummaryRow(label, value, tag, tone = 'planned') {
    return `<div class="work-hours-summary-row"><span>${label}</span> <span class="work-hours-summary-value"><strong>${value}</strong>${tag ? ` <small class="work-hours-record-tag is-${tone}">${tag}</small>` : ''}</span></div>`;
}

function renderMonthlyRow(payload, personKey) {
    const { recorded, planned } = monthlyHours(payload, personKey);
    return renderSummaryRow('Aylık', `${recorded} saat`, planned > 0 ? `+ ${planned} planlı` : '');
}

function renderActiveCard(root, payload, person) {
    const { hourDrafts, savingHours } = getEntryState(root);
    const { selectedDate, today } = payload;
    const isDayOff = isWeekend(selectedDate);
    const canEdit = selectedDate === today && !isDayOff;
    const id = escapeHtml(person.key);
    const record = payload.records.find((entry) => entry.staff_key === person.key && entry.work_date === selectedDate);
    const isPlanned = record?.source === 'planned';
    // A plan for today is not an entry yet: the reminder and the badge keep asking for the real hours.
    const isSaved = Boolean(record) && !(isPlanned && selectedDate === today);
    let badge = ['is-empty', 'Henüz girilmedi'];
    if (isSaved) badge = isPlanned ? ['is-planned', 'Planlı'] : ['is-saved', 'Kaydedildi'];
    else if (isDayOff) badge = ['is-left', 'Hafta sonu'];
    let hoursLabel = canEdit ? 'Bugünkü çalışma süresi' : 'Çalışma süresi';
    if (isDayOff) hoursLabel = 'Hafta sonu saat girilmez';
    const selected = (canEdit ? hourDrafts.get(`${selectedDate}:${person.key}`) : undefined) ?? record?.minutes;
    const options = Array.from({ length: 49 }, (_, index) => index * 30)
        .map((minutes) => `<option value="${minutes}" ${selected === minutes ? 'selected' : ''}>${minutes / 60} saat</option>`).join('');
    const daySummary = renderSummaryRow(formatDisplayDate(selectedDate), record ? `${record.minutes / 60} saat` : '—', RECORD_TAGS[record?.source], record?.source);
    return `<article class="work-hours-person-card"><div class="work-hours-person-heading"><h4 title="${escapeHtml(personName(person))}">${escapeHtml(personName(person))}</h4><span class="work-hours-entry-state ${badge[0]}">${badge[1]}</span></div><label for="work-hours-${id}">${hoursLabel}</label><div class="work-hours-entry-controls"><select id="work-hours-${id}" data-person="${id}" ${canEdit ? '' : 'disabled'}>${options}</select><button class="btn btn-primary" type="button" data-save="${id}" ${canEdit && !savingHours.has(person.key) ? '' : 'disabled'}>Kaydet</button></div><div class="work-hours-person-footer">${daySummary}${renderMonthlyRow(payload, person.key)}</div><div class="work-hours-person-actions"><button class="btn btn-outline work-hours-export-btn" type="button" data-export-timesheet="${id}">Puantaj Oluştur</button></div>${renderInfoSection(root, payload, person.key, 'Form bilgileri')}</article>`;
}

function renderInactiveCard(payload, person) {
    return `<article class="work-hours-person-card is-inactive"><div class="work-hours-person-heading"><h4 title="${escapeHtml(personName(person))}">${escapeHtml(personName(person))}</h4><span class="work-hours-entry-state is-left">Ayrıldı</span></div><div class="work-hours-person-footer">${renderMonthlyRow(payload, person.key)}</div><div class="work-hours-person-actions"><button class="btn btn-outline work-hours-export-btn" type="button" data-export-timesheet="${escapeHtml(person.key)}">Puantaj Oluştur</button></div></article>`;
}

function dateNotice({ selectedDate, today }) {
    if (isWeekend(selectedDate)) return `${selectedDate === today ? 'Bugün' : 'Seçilen gün'} hafta sonu. Cumartesi ve pazar için saat girilmez.`;
    if (selectedDate === today) return '';
    const day = selectedDate < today ? 'Geçmiş günler şifreyle düzenlenir' : 'Gelecek günler planlı saat olarak girilir';
    return `${day}: kişinin kartında "Puantaj Oluştur", ardından "Düzenle" düğmesine basın.`;
}

/** Remembers which form control has the focus and returns a function that restores it after a re-render. */
function keepFocus(root) {
    const active = root.ownerDocument.activeElement;
    if (!active || !root.contains(active)) return () => {};
    const attribute = ['data-timesheet-field', 'data-person', 'data-save', 'data-export-timesheet', 'data-info-toggle', 'data-info-save'].find((name) => active.hasAttribute(name));
    if (!attribute) return () => {};
    const [value, owner] = [active.getAttribute(attribute), active.dataset.timesheetPerson];
    const [start, end] = [active.selectionStart, active.selectionEnd];
    return () => {
        const next = [...root.querySelectorAll(`[${attribute}]`)]
            .find((item) => item.getAttribute(attribute) === value && item.dataset.timesheetPerson === owner);
        next?.focus();
        if (attribute === 'data-timesheet-field') next?.setSelectionRange(start, end);
    };
}

function renderMonth(root, payload) {
    const restoreFocus = keepFocus(root);
    renderedPayloads.set(root, payload);
    const active = payload.people.filter(isActivePerson);
    const inactive = payload.people.filter((person) => !isActivePerson(person));
    const activeCards = active.map((person) => renderActiveCard(root, payload, person)).join('')
        || '<p class="work-hours-empty-history">Listede kimse yok. "Kişileri yönet" ile kişi ekleyin.</p>';
    const inactiveGrid = inactive.length > 0
        ? `<div class="work-hours-people-grid is-inactive">${inactive.map((person) => renderInactiveCard(payload, person)).join('')}</div>`
        : '';
    root.querySelector('[data-work-hours-table]').innerHTML = `<div class="work-hours-people-grid">${activeCards}</div>${inactiveGrid}<div class="work-hours-info-shared">${renderInfoSection(root, payload, SIGNATORIES, 'İmza alanındaki adlar <small>(herkesin formu için)</small>')}</div><p class="work-hours-template-note">Puantaj okulun şablonuyla hazırlanır. Form bilgileri sitede saklanır ve yalnız personel görür; bir kez kaydetmek bütün bilgisayarlar için yeterlidir.</p>`;
    const notice = root.querySelector('[data-work-hours-holiday]');
    notice.textContent = dateNotice(payload);
    notice.hidden = !notice.textContent;
    const names = new Map(payload.people.map((person) => [person.key, personName(person)]));
    root.querySelector('[data-work-hours-history]').innerHTML = payload.records.map((record) => {
        const tag = RECORD_TAGS[record.source];
        return `<article class="work-hours-history-item"><time datetime="${escapeHtml(record.work_date)}">${escapeHtml(record.work_date)}</time><strong>${escapeHtml(names.get(record.staff_key) || record.staff_key)}</strong><span>${tag ? `<small class="work-hours-record-tag is-${record.source}">${tag}</small> ` : ''}${record.minutes / 60} saat</span></article>`;
    }).join('') || '<p class="work-hours-empty-history">Bu ay için kayıt yok.</p>';
    restoreFocus();
}

function mergeSavedDays(payload, personKey, days) {
    const saved = new Set(days.map(({ date }) => date));
    const sourceOf = (date) => {
        if (date === payload.today) return 'recorded';
        return date < payload.today ? 'corrected' : 'planned';
    };
    return {
        ...payload,
        records: [
            ...payload.records.filter((record) => record.staff_key !== personKey || !saved.has(record.work_date)),
            ...days.filter(({ minutes }) => minutes !== null)
                .map(({ date, minutes }) => ({ staff_key: personKey, work_date: date, minutes, source: sourceOf(date) }))
        ]
    };
}

/** Reloads the dialog's own month, and the screen too when it meanwhile shows another date. */
async function reloadAfterMonthEdit(root, payload, personKey, days) {
    resetReminderState(root.ownerDocument);
    const editsToday = days.some(({ date }) => date === payload.today);
    if (editsToday) getEntryState(root).hourDrafts.delete(`${payload.today}:${personKey}`);
    const shownDate = root.querySelector('[data-work-hours-date]').value;
    let fresh;
    if (shownDate === payload.selectedDate) {
        fresh = await loadDate(root, shownDate);
    } else {
        void loadDate(root, shownDate);
        fresh = await fetchWorkHours(payload.selectedDate).catch(() => null);
    }
    // Only a screen that shows today updates the reminder by itself.
    if (editsToday && shownDate !== payload.today) void refreshReminder(root.ownerDocument);
    // The hours are saved even if reading them back failed, so the dialog must not show the old ones.
    return fresh?.people.some(({ key }) => key === personKey) ? fresh : mergeSavedDays(payload, personKey, days);
}

function findByData(root, attribute, value) {
    return [...root.querySelectorAll(`[${attribute}]`)].find((item) => item.getAttribute(attribute) === value) || null;
}

function openDialogFor(root, button) {
    const payload = renderedPayloads.get(root);
    if (!payload) {
        setStatus(root, 'Puantaj oluşturmak için önce kayıtların yüklenmesini bekleyin.');
        return;
    }
    const doc = root.ownerDocument;
    const { infoDrafts } = getEntryState(root);
    const personKey = button.dataset.exportTimesheet;
    if (personKey !== undefined) {
        openPersonTimesheetDialog(doc, {
            payload,
            personKey,
            hasUnsavedInfo: infoDrafts.has(personKey) || infoDrafts.has(SIGNATORIES),
            reload: (current, person, days) => reloadAfterMonthEdit(root, current, person, days),
            returnFocus: () => findByData(root, 'data-export-timesheet', personKey)
        });
        return;
    }
    const returnFocus = () => button;
    if (button.hasAttribute('data-all-timesheets')) {
        openAllTimesheetsDialog(doc, { payload, hasUnsavedInfo: infoDrafts.size > 0, returnFocus });
        return;
    }
    openPeopleDialog(doc, {
        payload,
        returnFocus,
        reload: (current, person, days) => reloadAfterMonthEdit(root, current, person, days),
        onChanged: async () => {
            resetReminderState(doc);
            const fresh = await loadDate(root, root.querySelector('[data-work-hours-date]').value);
            if (fresh && fresh.selectedDate !== fresh.today) await refreshReminder(doc);
            return fresh;
        }
    });
}

function rememberInfoDraft(root, input) {
    const { infoDrafts, infoNotes } = getEntryState(root);
    const { timesheetPerson: owner, timesheetField: field } = input.dataset;
    const draft = { ...infoDrafts.get(owner), [field]: input.value };
    // Typing the saved value back is not a change any more.
    if (savedInfo(renderedPayloads.get(root), owner)[field] === input.value) delete draft[field];
    if (Object.keys(draft).length > 0) infoDrafts.set(owner, draft);
    else infoDrafts.delete(owner);
    infoNotes.delete(owner);
    refreshInfoState(root, owner);
}

/** Forgets the drafts that were just saved, but keeps anything typed while the request was running. */
function dropSavedDrafts(root, owner, sent) {
    const { infoDrafts } = getEntryState(root);
    const rest = Object.entries(infoDrafts.get(owner) || {}).filter(([field, value]) => value !== sent[field]);
    if (rest.length > 0) infoDrafts.set(owner, Object.fromEntries(rest));
    else infoDrafts.delete(owner);
}

async function saveInfo(root, form) {
    const owner = form.dataset.timesheetInfoForm;
    const { infoDrafts, infoNotes, savingInfo } = getEntryState(root);
    if (savingInfo.has(owner) || !infoDrafts.has(owner)) return;
    const values = Object.fromEntries([...form.querySelectorAll('[data-timesheet-field]')].map((input) => [input.dataset.timesheetField, input.value]));
    savingInfo.add(owner);
    infoNotes.delete(owner);
    refreshInfoState(root, owner);
    try {
        const saved = owner === SIGNATORIES ? await saveSignatories(values) : await savePersonInfo(owner, values);
        // Update the shown data at once; the reload below also replaces any older response still on its way.
        const payload = renderedPayloads.get(root);
        renderedPayloads.set(root, owner === SIGNATORIES
            ? { ...payload, signatories: saved.signatories }
            : { ...payload, people: payload.people.map((person) => (person.key === owner ? { ...person, ...saved.person } : person)) });
        dropSavedDrafts(root, owner, values);
        if (!infoDrafts.has(owner)) infoNotes.set(owner, { tone: 'saved', text: 'Kaydedildi' });
        void loadDate(root, root.querySelector('[data-work-hours-date]').value);
    } catch (error) {
        infoNotes.set(owner, { tone: 'error', text: error.message });
    } finally {
        savingInfo.delete(owner);
        refreshInfoState(root, owner);
    }
}

async function saveHours(root, personKey) {
    const { hourDrafts, savingHours } = getEntryState(root);
    if (savingHours.has(personKey)) return;
    const minutes = Number(findByData(root, 'data-person', personKey).value);
    const draftKey = `${renderedPayloads.get(root).selectedDate}:${personKey}`;
    // Keeps the choice on screen if another response renders the cards before this one is saved.
    hourDrafts.set(draftKey, minutes);
    savingHours.add(personKey);
    findByData(root, 'data-save', personKey).disabled = true;
    try {
        await saveTodayHours(personKey, minutes);
        if (hourDrafts.get(draftKey) === minutes) hourDrafts.delete(draftKey);
        savingHours.delete(personKey);
        resetReminderState(root.ownerDocument);
        const fresh = await loadDate(root, root.querySelector('[data-work-hours-date]').value);
        if (fresh && renderedPayloads.get(root) === fresh) setStatus(root, 'Kayıt kaydedildi', 'success');
    } catch (error) {
        setStatus(root, error.message || 'Kayıt yapılamadı. Seçiminiz korundu; tekrar deneyebilirsiniz.', 'error');
    } finally {
        savingHours.delete(personKey);
        const button = findByData(root, 'data-save', personKey);
        const payload = renderedPayloads.get(root);
        if (button) button.disabled = payload.selectedDate !== payload.today || isWeekend(payload.today);
    }
}

function refreshReminder(document) {
    const existing = inFlightReminderRefreshes.get(document);
    if (existing) return existing;
    const request = (async () => {
        try {
            const response = await fetch('/api/staff/work-hours', { credentials: 'same-origin' });
            if (!response.ok) throw new Error('Çalışma saati kayıtları alınamadı.');
            updateReminder(document, await response.json());
        } catch {
            const reminder = document.querySelector('[data-work-hours-reminder]');
            if (reminder) reminder.hidden = isWeekend(getIstanbulToday());
        } finally {
            inFlightReminderRefreshes.delete(document);
        }
    })();
    inFlightReminderRefreshes.set(document, request);
    return request;
}

export function initWorkHours(doc = document) {
    const root = doc.getElementById('staff-work-hours');
    if (!root) return;
    resetReminderState(doc);
    removeLegacyTimesheetStorage(doc.defaultView || globalThis);
    const reminder = doc.querySelector('[data-work-hours-reminder]');
    if (reminder && isWeekend(getIstanbulToday())) reminder.hidden = true;
    const dateInput = root.querySelector('[data-work-hours-date]');
    dateInput.value = getIstanbulToday();
    dateInput.max = lastSelectableDate(dateInput.value);
    dateInput.addEventListener('change', () => {
        // Clearing the field would otherwise ask the server for an empty date.
        if (!dateInput.value) dateInput.value = getIstanbulToday();
        void loadDate(root, dateInput.value);
    });
    (doc.defaultView || globalThis).addEventListener?.('staff-work-hours:changed', () => {
        resetReminderState(doc);
        void loadDate(root, dateInput.value);
    });
    doc.addEventListener('visibilitychange', () => {
        if (!doc.hidden && !shouldSkipVisibilityRefresh(doc)) {
            void refreshReminder(doc);
        }
    });
    for (const id of ['btn-workspace-home', 'btn-go-home-global', 'staff-home-link']) {
        doc.getElementById(id)?.addEventListener('click', () => void refreshReminder(doc));
    }
    root.addEventListener('input', (event) => {
        const field = event.target.closest('[data-timesheet-field]');
        if (field) rememberInfoDraft(root, field);
    });
    root.addEventListener('change', (event) => {
        const select = event.target.closest('[data-person]');
        if (select) getEntryState(root).hourDrafts.set(`${renderedPayloads.get(root).selectedDate}:${select.dataset.person}`, Number(select.value));
    });
    root.addEventListener('submit', (event) => {
        const form = event.target.closest('[data-timesheet-info-form]');
        if (!form) return;
        event.preventDefault();
        void saveInfo(root, form);
    });
    root.addEventListener('click', (event) => {
        const opener = event.target.closest('[data-export-timesheet], [data-all-timesheets], [data-manage-people]');
        if (opener) {
            openDialogFor(root, opener);
            return;
        }
        const toggle = event.target.closest('[data-info-toggle]');
        if (toggle) {
            toggleInfo(root, toggle.dataset.infoToggle);
            return;
        }
        const button = event.target.closest('[data-save]');
        if (button) void saveHours(root, button.dataset.save);
    });
    void loadDate(root, dateInput.value);
}
