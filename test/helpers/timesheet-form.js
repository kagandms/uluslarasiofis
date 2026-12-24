import assert from 'node:assert/strict';
import { TextWriter, Uint8ArrayReader, ZipReader } from '@zip.js/zip.js';
import { JSDOM } from 'jsdom';

/** Reads the filled university form back; shared strings (static labels) are returned as `{ shared }`. */
export async function readTimesheetForm(bytes) {
    const reader = new ZipReader(new Uint8ArrayReader(bytes));
    const files = {};
    for (const entry of await reader.getEntries()) {
        if (/\.(xml|rels)$/.test(entry.filename)) files[entry.filename] = await entry.getData(new TextWriter());
    }
    await reader.close();
    const xml = files['xl/worksheets/sheet1.xml'];
    assert.ok(xml, 'The form must contain sheet1.xml');
    const dom = new JSDOM(xml, { contentType: 'application/xml' });
    const cells = new Map();
    for (const cell of dom.window.document.querySelectorAll('sheetData c')) {
        const raw = cell.querySelector('v')?.textContent;
        const type = cell.getAttribute('t');
        let value = null;
        if (type === 'inlineStr') value = cell.querySelector('is > t').textContent;
        else if (type === 's') value = { shared: Number(raw) };
        else if (type === 'str') value = raw || null;
        else if (raw) value = Number(raw);
        cells.set(cell.getAttribute('r'), {
            value,
            formula: cell.querySelector('f')?.textContent ?? null,
            style: cell.getAttribute('s')
        });
    }
    dom.window.close();
    return { files, xml, cells, value: (reference) => cells.get(reference)?.value ?? null };
}

/** Waits for the asynchronous template fill that follows a click. */
export async function waitFor(condition) {
    for (let attempt = 0; attempt < 400; attempt += 1) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('Timed out waiting for the timesheet export');
}

/** Opens the "Puantaj Oluştur" dialog of one person and returns it. */
export function openTimesheetDialog(doc, personKey) {
    doc.querySelector(`[data-export-timesheet="${personKey}"]`).click();
    return doc.querySelector('dialog.work-hours-dialog');
}

/** Presses one of the dialog's own buttons: print, edit, excel or zip; `close` is the X in the header. */
export function pressDialog(dialog, action) {
    dialog.querySelector(action === 'close' ? '[data-dialog-close]' : `[data-dialog-action="${action}"]`).click();
}

/** Fixes the clock on a Tuesday, because nothing can be entered on a real Saturday or Sunday. */
export function useWeekday(context) {
    context.mock.method(Date, 'now', () => Date.parse('2026-11-24T09:00:00.000Z'));
}
