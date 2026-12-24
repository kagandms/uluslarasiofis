// Form details live in the staff database. Earlier versions kept them in this browser under this key.
const LEGACY_STORAGE_KEY = 'staff-timesheet-info-v1';
export const TIMESHEET_FIELD_MAX_LENGTH = 120;
export const DEFAULT_UNIT = 'Uluslararası Ofis';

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

/** Returns only the known fields, always as strings. */
export function pickFields(source, fields) {
    return Object.fromEntries(fields.map(([key]) => [key, typeof source?.[key] === 'string' ? source[key] : '']));
}

/** Deletes the personal details that earlier versions left in this browser. */
export function removeLegacyTimesheetStorage(view) {
    try {
        view.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
        // Storage is blocked in this browser, so nothing was kept there either.
    }
}

export function missingInfoLabels(info, signatories) {
    return [
        ...PERSON_FIELDS.filter(([key]) => !info[key].trim()),
        ...SIGNATORY_FIELDS.filter(([key]) => !signatories[key].trim())
    ].map(([, label]) => label);
}
