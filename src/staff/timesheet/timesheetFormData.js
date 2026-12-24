import { LABELLED_DAY_COUNT, MONTH_NAMES, academicTerm, dayHeaderLabel } from './templateMap.js';

/**
 * Resolves what the university form shows. The Excel file and the printed page both use this result,
 * so the two can never differ.
 *
 * Day rules: `label` is null for a day the month does not have (February) and for a 31st without a
 * record, because the form itself has only 30 labelled columns.
 *
 * @param {ReturnType<import('./timesheetModel.js').buildTimesheet>} timesheet
 * @param {{ info?: object, signatories?: object }} [details]
 */
export function buildFormData(timesheet, { info = {}, signatories = {} } = {}) {
    const [year, monthNumber] = timesheet.month.split('-').map(Number);
    const text = (value) => String(value ?? '').trim();
    const fullName = text(info.fullName) || timesheet.person.name;
    const days = [];
    for (let day = 1; day <= Math.max(LABELLED_DAY_COUNT, timesheet.days.length); day += 1) {
        const entry = timesheet.days[day - 1];
        const hours = Number.isFinite(entry?.minutes) ? entry.minutes / 60 : null;
        const isLabelled = Boolean(entry) && (day <= LABELLED_DAY_COUNT || hours !== null);
        days.push({
            day,
            exists: Boolean(entry),
            label: isLabelled ? dayHeaderLabel(entry.date) : null,
            isWeekend: isLabelled && entry.isWeekend,
            hours
        });
    }
    return {
        texts: {
            fullName,
            studentSignatureName: fullName,
            unit: text(info.unit),
            department: text(info.department),
            classYear: text(info.classYear),
            headName: text(signatories.headName),
            secretaryName: text(signatories.secretaryName),
            term: academicTerm(monthNumber),
            month: MONTH_NAMES[monthNumber - 1]
        },
        year,
        days,
        // The form's own formula leaves an empty or all-zero month blank.
        totalHours: timesheet.totalMinutes > 0 ? timesheet.totalMinutes / 60 : null
    };
}
