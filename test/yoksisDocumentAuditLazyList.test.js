import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import '../ykn_eklenti-main/yoksis-document-audit.js';
import '../ykn_eklenti-main/yoksis-document-audit-controller.js';

const { collectYoksisAuditQueueAcrossInnerScroll: collect } = globalThis.YoksisDocumentAuditController;
const ROW_HEIGHT = 30;
const VISIBLE_ROWS = 9;

const cells = (number) => `<td>2026-00-${String(number).padStart(7, '0')}</td><td>26${String(number).padStart(8, '0')}</td><td><button>Seç / Yükle</button></td>`;
const blankRow = '<tr class="z-listitem"><td></td><td></td><td></td></tr>';
const filledRow = (number) => `<tr class="z-listitem">${cells(number)}</tr>`;

/** ZK list whose rows are filled ("blank") or appended ("append") by a delayed server answer to scrolling. */
function createLazyList({ total, mode, delay = 60, startTop = 0, neverFilled = [], paging = '' }) {
    const initial = Array.from({ length: mode === 'append' ? VISIBLE_ROWS : total }, (_, index) => (
        index >= startTop / ROW_HEIGHT && index < startTop / ROW_HEIGHT + VISIBLE_ROWS ? filledRow(index + 1) : blankRow
    )).join('');
    const dom = new JSDOM(`<div class="z-listbox">
        <div class="z-listbox-header"><table><tbody><tr><th>E-İkamet Başvuru No</th><th>Öğrenci No</th><th>İşlem</th></tr></tbody></table></div>
        <div class="z-listbox-body" style="overflow:auto"><table><tbody class="z-listbox-rows">${initial}</tbody></table></div>${paging}
    </div>`, { pretendToBeVisual: true });
    const { window } = dom;
    const container = window.document.querySelector('.z-listbox-body');
    const body = window.document.querySelector('.z-listbox-rows');
    let top = startTop;
    const visited = [];
    Object.defineProperties(container, {
        clientHeight: { value: VISIBLE_ROWS * ROW_HEIGHT },
        scrollHeight: { get: () => body.rows.length * ROW_HEIGHT },
        scrollTop: { get: () => top, set: (value) => { top = value; } }
    });
    container.getBoundingClientRect = () => ({ top: 0, bottom: VISIBLE_ROWS * ROW_HEIGHT, height: VISIBLE_ROWS * ROW_HEIGHT });
    window.HTMLTableRowElement.prototype.getBoundingClientRect = function rect() {
        const rowTop = this.sectionRowIndex * ROW_HEIGHT - top;
        return { top: rowTop, bottom: rowTop + ROW_HEIGHT, height: ROW_HEIGHT };
    };
    let timer;
    container.addEventListener('scroll', () => {
        visited.push(top);
        window.clearTimeout(timer);
        timer = window.setTimeout(() => {
            if (mode === 'append') {
                if (top + VISIBLE_ROWS * ROW_HEIGHT < body.rows.length * ROW_HEIGHT) return;
                for (let added = 0; added < VISIBLE_ROWS && body.rows.length < total; added += 1) {
                    body.insertAdjacentHTML('beforeend', filledRow(body.rows.length + 1));
                }
                return;
            }
            const first = Math.floor(top / ROW_HEIGHT);
            for (let index = first; index < Math.min(total, first + VISIBLE_ROWS + 1); index += 1) {
                if (!body.rows[index].textContent && !neverFilled.includes(index + 1)) body.rows[index].innerHTML = cells(index + 1);
            }
        }, delay);
    });
    return { dom, visited };
}

const fastWaits = { rowsTimeoutMs: 400, bottomQuietMs: 200 };

test('queue collection waits for rows that YÖKSİS fills after scrolling', async () => {
    const { dom } = createLazyList({ total: 60, mode: 'blank' });
    const result = await collect(dom.window.document, undefined, fastWaits);
    assert.equal(result.entries.length, 60);
    assert.equal(result.status, 'complete');
    dom.window.close();
});

test('queue collection keeps going while YÖKSİS appends rows at the bottom', async () => {
    const { dom } = createLazyList({ total: 40, mode: 'append' });
    const result = await collect(dom.window.document, undefined, fastWaits);
    assert.equal(result.entries.length, 40);
    assert.equal(result.status, 'complete');
    dom.window.close();
});

test('queue collection starts at the top even when the list was left scrolled down', async () => {
    const { dom } = createLazyList({ total: 30, mode: 'blank', startTop: 15 * ROW_HEIGHT });
    const result = await collect(dom.window.document, undefined, fastWaits);
    assert.equal(result.entries[0].applicationNumber, '2026-00-0000001');
    assert.equal(result.entries.length, 30);
    dom.window.close();
});

test('queue collection goes back up over unfilled rows and reports an incomplete list when they stay empty', async () => {
    const { dom, visited } = createLazyList({ total: 30, mode: 'blank', neverFilled: [14] });
    const result = await collect(dom.window.document, undefined, fastWaits);
    const bottom = visited.indexOf(21 * ROW_HEIGHT);
    assert.ok(visited.slice(bottom + 1, -1).some((top) => top > 0 && top < 21 * ROW_HEIGHT), 'revisits rows upwards');
    assert.equal(result.entries.length, 29);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.reason, 'record-rows-not-rendered');
    dom.window.close();
});

test('queue collection never reports a list with further pages as complete', async () => {
    const { dom } = createLazyList({ total: 9, mode: 'blank',
        paging: '<div class="z-paging"><a class="z-paging-button z-paging-next"></a></div>' });
    const result = await collect(dom.window.document, undefined, fastWaits);
    assert.equal(result.entries.length, 9);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.reason, 'record-list-has-more-pages');
    dom.window.close();
});
