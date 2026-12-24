import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import {
    DAY_HEADER_ROW,
    DAY_HOURS_ROW,
    LABELLED_DAY_COUNT,
    MONTH_NAMES,
    TEMPLATE_CELLS,
    TEMPLATE_SHEET_PATH,
    academicTerm,
    dayColumn,
    dayHeaderFormula,
    dayHeaderLabel
} from './templateMap.js';

const TEMPLATE_ERROR = 'Puantaj şablonu açılamadı. Sayfayı yenileyip tekrar deneyin.';
const SPARE_COLUMN_WIDTH = '<col min="35" max="35" width="3.453125"';
const DAY_COLUMN_WIDTH = '<col min="35" max="35" width="4.54296875"';

/**
 * Formats a person's display name for use in the Turkish timesheet filename.
 *
 * @param {string} month
 * @param {string} name
 * @returns {string}
 */
export function formatTimesheetFileName(month, name) {
    const safeName = String(name ?? '')
        .trim()
        .replace(/[\\/:*?"<>|]+/g, '')
        .replace(/\s+/g, '-') || 'Personel';
    return `Puantaj_${month}_${safeName}.xlsx`;
}

function escapeXml(value) {
    return String(value)
        // Control characters and lone surrogates are not allowed in XML 1.0.
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Replaces one cell while keeping its style index, so borders, colours and merges stay untouched.
function replaceCell(xml, reference, buildCell) {
    const pattern = new RegExp(`<c r="${reference}" s="(\\d+)"(?:/>|[^>/]*>.*?</c>)`, 's');
    if (!pattern.test(xml)) throw new Error(TEMPLATE_ERROR);
    return xml.replace(pattern, (_match, style) => buildCell(`r="${reference}" s="${style}"`));
}

function setText(xml, reference, value) {
    const text = String(value ?? '').trim();
    // An inline string is always literal text: Excel never evaluates it as a formula.
    return replaceCell(xml, reference, (attributes) => (text
        ? `<c ${attributes} t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`
        : `<c ${attributes}/>`));
}

function setNumber(xml, reference, value) {
    return replaceCell(xml, reference, (attributes) => `<c ${attributes}><v>${value}</v></c>`);
}

function fillDays(xml, timesheet) {
    let result = xml;
    for (let day = 1; day <= Math.max(LABELLED_DAY_COUNT, timesheet.days.length); day += 1) {
        const entry = timesheet.days[day - 1];
        const column = dayColumn(day);
        const header = `${column}${DAY_HEADER_ROW}`;
        const hasMinutes = entry && entry.minutes !== null && entry.minutes !== undefined;

        if (!entry) {
            // February: the form would otherwise label the spare columns with March dates.
            result = replaceCell(result, header, (attributes) => `<c ${attributes}/>`);
            continue;
        }
        // The form has no label for the 31st; it is added only when that day has a record.
        if (day > LABELLED_DAY_COUNT && !hasMinutes) continue;
        if (day > LABELLED_DAY_COUNT) result = result.replace(SPARE_COLUMN_WIDTH, DAY_COLUMN_WIDTH);

        result = replaceCell(result, header, (attributes) => (
            `<c ${attributes} t="str"><f>${dayHeaderFormula(day)}</f><v>${dayHeaderLabel(entry.date)}</v></c>`
        ));
        if (hasMinutes) result = setNumber(result, `${column}${DAY_HOURS_ROW}`, entry.minutes / 60);
    }
    return result;
}

function fillTotal(xml, totalMinutes) {
    // Keep the form's own formula and cache its result for previews that do not recalculate.
    return xml.replace(
        new RegExp(`<c r="${TEMPLATE_CELLS.total}" s="(\\d+)" t="str">(<f>.*?</f>)<v/></c>`),
        (match, style, formula) => (totalMinutes > 0
            ? `<c r="${TEMPLATE_CELLS.total}" s="${style}">${formula}<v>${totalMinutes / 60}</v></c>`
            : match)
    );
}

export function fillTemplateSheet(xml, timesheet, { info = {}, signatories = {} } = {}) {
    const [year, monthNumber] = timesheet.month.split('-').map(Number);
    const fullName = info.fullName?.trim() || timesheet.person.name;
    const texts = [
        [TEMPLATE_CELLS.fullName, fullName],
        [TEMPLATE_CELLS.studentSignatureName, fullName],
        [TEMPLATE_CELLS.unit, info.unit],
        [TEMPLATE_CELLS.department, info.department],
        [TEMPLATE_CELLS.classYear, info.classYear],
        [TEMPLATE_CELLS.headName, signatories.headName],
        [TEMPLATE_CELLS.secretaryName, signatories.secretaryName],
        [TEMPLATE_CELLS.term, academicTerm(monthNumber)],
        [TEMPLATE_CELLS.month, MONTH_NAMES[monthNumber - 1]]
    ];
    let result = texts.reduce((sheet, [reference, value]) => setText(sheet, reference, value), xml);
    result = setNumber(result, TEMPLATE_CELLS.year, year);
    return fillTotal(fillDays(result, timesheet), timesheet.totalMinutes);
}

function decodeBase64(value) {
    return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

/**
 * Fills the university timesheet form for one person, keeping its formatting and formulas.
 *
 * @param {ReturnType<import('./timesheetModel.js').buildTimesheet>} timesheet
 * @param {{
 *   info?: { fullName?: string, unit?: string, department?: string, classYear?: string },
 *   signatories?: { headName?: string, secretaryName?: string }
 * }} [details]
 * @returns {Promise<{ fileName: string, bytes: Uint8Array }>}
 */
export async function writeTimesheet(timesheet, details = {}) {
    if (!timesheet || !timesheet.person || !Array.isArray(timesheet.days)) {
        throw new Error('Geçersiz puantaj verisi.');
    }

    let template;
    try {
        template = await import('./timesheetTemplate.js');
    } catch {
        throw new Error(TEMPLATE_ERROR);
    }

    const options = { useWebWorkers: false };
    const reader = new ZipReader(new Uint8ArrayReader(decodeBase64(template.TIMESHEET_TEMPLATE_BASE64)), options);
    const writer = new ZipWriter(new Uint8ArrayWriter(), options);
    try {
        for (const entry of await reader.getEntries()) {
            let content = await entry.getData(new Uint8ArrayWriter());
            if (entry.filename === TEMPLATE_SHEET_PATH) {
                const xml = new TextDecoder().decode(content);
                content = new TextEncoder().encode(fillTemplateSheet(xml, timesheet, details));
            }
            await writer.add(entry.filename, new Uint8ArrayReader(content), { extendedTimestamp: false });
        }
        return {
            fileName: formatTimesheetFileName(timesheet.month, details.info?.fullName?.trim() || timesheet.person.name),
            bytes: await writer.close()
        };
    } finally {
        await reader.close();
    }
}
