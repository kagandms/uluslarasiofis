// Personal form details stay in this browser only: the repository is public and they are not sent to the server.
const STORAGE_KEY = 'staff-timesheet-info-v1';
export const TIMESHEET_FIELD_MAX_LENGTH = 120;
const DEFAULT_UNIT = 'Uluslararası Ofis';

export const PERSON_FIELDS = Object.freeze([
    ['fullName', 'Adı Soyadı'],
    ['unit', 'Çalıştığı Birim'],
    ['department', 'Bölümü'],
    ['classYear', 'Sınıfı']
]);

export const SIGNATORY_FIELDS = Object.freeze([
    ['headName', 'Daire Başkanı'],
    ['secretaryName', 'Genel Sekreter']
]);

function readStore(view) {
    try {
        const parsed = JSON.parse(view.localStorage.getItem(STORAGE_KEY) || '{}');
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function pickFields(source, fields) {
    return Object.fromEntries(fields.map(([key]) => [key, typeof source?.[key] === 'string' ? source[key] : '']));
}

export function readPersonInfo(view, personKey) {
    const stored = readStore(view).people?.[personKey];
    const info = pickFields(stored, PERSON_FIELDS);
    if (typeof stored?.unit !== 'string') info.unit = DEFAULT_UNIT;
    return info;
}

export function readSignatories(view) {
    return pickFields(readStore(view).signatories, SIGNATORY_FIELDS);
}

/** Saves one field; an empty personKey addresses the shared signatories. Returns false if storage is unavailable. */
export function saveTimesheetField(view, personKey, field, value) {
    const allowed = personKey ? PERSON_FIELDS : SIGNATORY_FIELDS;
    if (!allowed.some(([key]) => key === field)) return false;
    const store = readStore(view);
    const text = String(value ?? '').slice(0, TIMESHEET_FIELD_MAX_LENGTH);
    if (personKey) {
        store.people = { ...store.people, [personKey]: { ...store.people?.[personKey], [field]: text } };
    } else {
        store.signatories = { ...store.signatories, [field]: text };
    }
    try {
        view.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
        return true;
    } catch {
        return false;
    }
}

export function missingInfoLabels(info, signatories) {
    return [
        ...PERSON_FIELDS.filter(([key]) => !info[key].trim()),
        ...SIGNATORY_FIELDS.filter(([key]) => !signatories[key].trim())
    ].map(([, label]) => label);
}
