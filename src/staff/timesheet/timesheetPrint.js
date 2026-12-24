import { buildFormData } from './timesheetFormData.js';
import { escapeHtml } from './html.js';

// Column widths of the university form (Excel character units, columns B..AT).
const LABEL_COLUMNS = [5.18, 14.82, 33.73];
const DAY_WIDTH = 4.54;
const WIDE_DAY = 8; // Column L also carries the "DAİRE BAŞKANI" block below, so the form makes it wide.
const WIDE_DAY_WIDTH = 22.73;
const DAY_COLUMN_COUNT = 31;
const TAIL_COLUMNS = [10.45, 5.82, 3.45, 3.45, 3.45, 3.45, 3.45, 3.45, 3.45, 7, 7.18];

const LOAD_TIMEOUT_MS = 10_000;
const CLEANUP_DELAY_MS = 1_000;
const MAX_LIFETIME_MS = 10 * 60_000;
const LONG_TEXT_LENGTH = 60;

const PRINT_STYLES = `
@page { size: A4 landscape; margin: 5mm 10mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #000; }
body { font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.sheet { display: flex; align-items: center; width: 277mm; height: 196mm; overflow: hidden; break-after: page; break-inside: avoid; }
.sheet:last-child { break-after: auto; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 7pt; }
td { padding: 0 0.6mm; overflow: hidden; vertical-align: middle; line-height: 1.1; }
.title td { height: 6mm; background: #A20000; color: #fff; font-size: 11.5pt; font-weight: 700; text-align: center; }
.gap td { height: 3mm; }
.gap-large td { height: 7mm; }
.info td { height: 4.6mm; }
.info .label, .info .value { border: 0.25mm solid #000; font-weight: 700; }
.info .value { padding-left: 1.6mm; }
.info .period { padding-left: 1.6mm; border: 0.25mm solid #000; background: #D9D9D9; font-weight: 700; }
.days td { height: 17mm; border: 0.25mm solid #000; background: #A20000; color: #fff; font-weight: 700; }
.days .day { padding: 0; text-align: center; vertical-align: bottom; }
.days .day span { display: inline-block; padding-block: 0.8mm; writing-mode: vertical-rl; transform: rotate(180deg); white-space: nowrap; }
.days .total { padding: 0; text-align: center; font-size: 6pt; }
.hours td { height: 5.6mm; padding: 0; border: 0.25mm solid #000; text-align: center; white-space: nowrap; }
.hours .label { background: #D9D9D9; }
.hours .weekend { background: #A6A6A6; }
.hours .total { font-weight: 700; }
/* Sized for Arial, which is wider than Calibri and replaces it where Calibri is not installed. */
.hours .wide { font-size: 5.5pt; }
.days .none, .hours .none { height: auto; border: 0; background: none; }
.sign td { text-align: center; }
.sign .box { border: 0.25mm solid #000; background: #F2F2F2; overflow-wrap: anywhere; }
.sign .head { height: 8mm; font-weight: 700; }
.sign .name { height: 11mm; }
.sign .signature { height: 21mm; }
.long { font-size: 5pt; }
`;

function formatHours(hours) {
    return hours === null ? '' : String(hours).replace('.', ',');
}

function hoursCell(className, hours, fullSizeLength) {
    const text = formatHours(hours);
    return `<td class="${className}${text.length > fullSizeLength ? ' wide' : ''}">${text}</td>`;
}

function cell(className, columns, content = '') {
    const text = String(content);
    const size = text.length > LONG_TEXT_LENGTH ? ' long' : '';
    return `<td class="${className}${size}" colspan="${columns}">${escapeHtml(text)}</td>`;
}

function columnGroup() {
    const days = Array.from({ length: DAY_COLUMN_COUNT }, (_, index) => (index + 1 === WIDE_DAY ? WIDE_DAY_WIDTH : DAY_WIDTH));
    const widths = [...LABEL_COLUMNS, ...days, ...TAIL_COLUMNS];
    const sum = widths.reduce((total, width) => total + width, 0);
    return `<colgroup>${widths.map((width) => `<col style="width:${((width / sum) * 100).toFixed(4)}%">`).join('')}</colgroup>`;
}

function infoRow(label, value, periodLabel, periodValue) {
    const period = periodLabel === undefined
        ? cell('', 23)
        : `${cell('', 9)}${cell('period', 7, periodLabel)}${cell('period', 7, periodValue)}`;
    return `<tr class="info">${cell('label', 3, label)}${cell('value', 19, value)}${period}</tr>`;
}

function dayRows({ days, totalHours }) {
    const columns = Array.from({ length: DAY_COLUMN_COUNT }, (_, index) => days[index] || { label: null, hours: null });
    const headers = columns.map(({ label }) => `<td class="day">${label === null ? '' : `<span>${escapeHtml(label)}</span>`}</td>`).join('');
    // Longest text that fits at full size: "7,5" in a day column, "58,5" in the total column.
    const hours = columns.map((day) => hoursCell(day.isWeekend ? 'day-hours weekend' : 'day-hours', day.hours, 3)).join('');
    return `<tr class="days">${cell('label', 3, 'GÜNLER')}${headers}<td></td><td class="total">Aylık<br>Topl.</td>${cell('none', 9)}</tr>`
        + `<tr class="hours">${cell('label', 3)}${hours}<td></td>${hoursCell('total', totalHours, 4)}${cell('none', 9)}</tr>`;
}

// Columns: B gap | student C..E | gap F..K | head L..X | gap Y..AI | secretary AJ..AT.
function signatureRows({ studentSignatureName, headName, secretaryName }) {
    const row = (student, head, secretary) => `<tr class="sign">${cell('', 1)}${student}${cell('', 6)}${head}${cell('', 11)}${secretary}</tr>`;
    return row(cell('box head', 3, 'ÖĞRENCİ'), cell('box head', 13, 'DAİRE BAŞKANI'), cell('box head', 11, 'GENEL SEKRETER'))
        + row(
            cell('box name', 1, 'ADI SOYADI') + cell('box name', 2, studentSignatureName),
            cell('box name', 1, 'ADI SOYADI') + cell('box name', 12, headName),
            cell('box name', 11, secretaryName)
        )
        + row(
            cell('box signature', 1, 'İMZA') + cell('box signature', 2),
            cell('box signature', 1, 'İMZA') + cell('box signature', 12),
            cell('box signature', 1, 'İMZA') + cell('box signature', 10)
        );
}

function renderSheet({ timesheet, info, signatories }) {
    const form = buildFormData(timesheet, { info, signatories });
    const { texts } = form;
    const columnCount = LABEL_COLUMNS.length + DAY_COLUMN_COUNT + TAIL_COLUMNS.length;
    const spacer = (className) => `<tr class="${className}">${cell('', columnCount)}</tr>`;
    return `<section class="sheet"><table>${columnGroup()}<tbody>`
        + `<tr class="title">${cell('', columnCount, 'İSTANBUL TOPKAPI ÜNİVERSİTESİ')}</tr>`
        + `<tr class="title">${cell('', columnCount, 'KISMİ ZAMANLI ÖĞRENCİ AYLIK ÇALIŞMA ÇİZELGESİ')}</tr>`
        + spacer('gap')
        + infoRow('Adı Soyadı', texts.fullName, 'Yıl', form.year)
        + infoRow('Çalıştığı Birim', texts.unit, 'Yarıyıl', texts.term)
        + infoRow('Bölümü', texts.department, 'Ait Olduğu Dönem', texts.month)
        + infoRow('Sınıfı', texts.classYear)
        + spacer('gap')
        + dayRows(form)
        + spacer('gap-large')
        + signatureRows(texts)
        + '</tbody></table></section>';
}

/**
 * Builds the printable A4 landscape version of the university form: one page per sheet.
 *
 * @param {Array<{ timesheet: object, info: object, signatories: object }>} sheets
 * @param {string} title Suggested file name if the user saves the print as PDF.
 */
export function buildPrintHtml(sheets, title) {
    return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${PRINT_STYLES}</style></head><body>${sheets.map(renderSheet).join('')}</body></html>`;
}

const activeFrames = new WeakMap();

function loadFrame(doc, html) {
    const view = doc.defaultView;
    const frame = doc.createElement('iframe');
    frame.title = 'Puantaj yazdırma';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.dataset.timesheetPrint = '';
    // Not display:none: some browsers print such a frame as a blank page.
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
    return new Promise((resolve, reject) => {
        const timer = view.setTimeout(() => {
            frame.remove();
            reject(new Error('Yazdırma sayfası hazırlanamadı. Tekrar deneyin.'));
        }, LOAD_TIMEOUT_MS);
        frame.addEventListener('load', () => {
            view.clearTimeout(timer);
            resolve(frame);
        }, { once: true });
        frame.srcdoc = html;
        doc.body.append(frame);
    });
}

/**
 * Prints only the forms through a hidden frame: no pop-up window, no server.
 * Resolves when the browser's print window has been requested.
 */
export async function printTimesheets(doc, sheets, title) {
    activeFrames.get(doc)?.();
    const view = doc.defaultView;
    const frame = await loadFrame(doc, buildPrintHtml(sheets, title));
    const target = frame.contentWindow;
    let lifetime;
    const cleanUp = () => {
        view.clearTimeout(lifetime);
        frame.remove();
        if (activeFrames.get(doc) === cleanUp) activeFrames.delete(doc);
    };
    activeFrames.set(doc, cleanUp);
    try {
        await target.document.fonts?.ready;
        // Safari returns from print() at once, so the frame has to live until the window is closed.
        target.addEventListener('afterprint', () => view.setTimeout(cleanUp, CLEANUP_DELAY_MS), { once: true });
        lifetime = view.setTimeout(cleanUp, MAX_LIFETIME_MS);
        lifetime?.unref?.();
        target.focus();
        target.print();
    } catch {
        cleanUp();
        throw new Error('Yazdırma penceresi açılamadı. Excel olarak indirip yazdırabilirsiniz.');
    }
}
