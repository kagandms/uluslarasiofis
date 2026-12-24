import { MONTH_NAMES } from './templateMap.js';
import { PERSON_FIELDS, SIGNATORY_FIELDS, missingInfoLabels, pickFields } from './timesheetInfo.js';
import { buildTimesheet } from './timesheetModel.js';

export const payloadMonth = (payload) => payload.selectedDate.slice(0, 7);
export const isActivePerson = (person) => person.active !== false;
export const personName = (person) => person.name || person.key;

/** Nobody works on Saturday or Sunday, so no hours can be entered for those days. */
export function isWeekend(date) {
    return [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

export function formatMonth(month) {
    const [year, monthNumber] = month.split('-').map(Number);
    return `${MONTH_NAMES[monthNumber - 1]} ${year}`;
}

/** Splits a person's month into hours that were worked and hours that are only planned. */
export function monthlyHours(payload, personKey) {
    const hours = { recorded: 0, planned: 0 };
    for (const record of payload.records) {
        if (record.staff_key !== personKey) continue;
        hours[record.source === 'planned' ? 'planned' : 'recorded'] += record.minutes / 60;
    }
    return hours;
}

export function formatMonthlyHours({ recorded, planned }) {
    return planned > 0 ? `${recorded} saat + ${planned} planlı` : `${recorded} saat`;
}

/** Everything one person's form needs, for the Excel file and for printing. */
export function buildSheet(payload, person) {
    const info = pickFields(person, PERSON_FIELDS);
    const signatories = pickFields(payload.signatories, SIGNATORY_FIELDS);
    const timesheet = buildTimesheet({
        month: payloadMonth(payload),
        today: payload.today,
        person: { key: person.key, name: personName(person) },
        records: payload.records
    });
    return { timesheet, info, signatories, missingInfo: missingInfoLabels(info, signatories) };
}
