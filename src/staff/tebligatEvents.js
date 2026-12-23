import { formatIstanbulDateTime } from './missingDocumentDialog.js';

const ENDPOINT = '/api/staff/tebligat-events';
const FRESH_MS = 15_000;
const trackers = new WeakMap();

async function requestEvents(document, url, init = {}) {
    const response = await document.defaultView.fetch(url, { credentials: 'same-origin', ...init });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message || 'Request failed');
    return payload;
}

function describe(event) {
    return [formatIstanbulDateTime(event.at), event.staffName].filter(Boolean).join(' · ');
}

/**
 * Keeps the tebligat print/delivery history of one record for the open page, so re-rendering a detail neither
 * loses it nor asks the server again.
 * @param {Document} document Owner document.
 * @param {'online'|'physical'} recordKind Record kind.
 * @param {string} recordId Record ID.
 */
function getTracker(document, recordKind, recordId) {
    const records = trackers.get(document) ?? new Map();
    trackers.set(document, records);
    const key = `${recordKind}:${recordId}`;
    if (!records.has(key)) {
        records.set(key, { recordKind, recordId, events: [], isAvailable: false, loadedAt: 0, isLoading: false, error: '', retry: null, panel: null });
    }
    return records.get(key);
}

function notify(tracker) {
    tracker.panel?.draw();
}

async function load(document, tracker) {
    if (tracker.isLoading || Date.now() - tracker.loadedAt < FRESH_MS || typeof document.defaultView?.fetch !== 'function') return;
    tracker.isLoading = true;
    try {
        const query = new URLSearchParams({ recordKind: tracker.recordKind, recordId: tracker.recordId });
        const payload = await requestEvents(document, `${ENDPOINT}?${query}`);
        tracker.isAvailable = payload?.available === true;
        tracker.events = Array.isArray(payload?.events) ? payload.events : [];
        tracker.loadedAt = Date.now();
        if (!tracker.retry) tracker.error = '';
    } catch {
        if (!tracker.retry) tracker.error = 'Tebligat geçmişi yüklenemedi. Daha önce yazdırılmış olabilir; sayfayı yenileyin.';
    }
    tracker.isLoading = false;
    notify(tracker);
}

async function record(document, tracker, type, id = crypto.randomUUID()) {
    const body = JSON.stringify({ id, type, recordKind: tracker.recordKind, recordId: tracker.recordId });
    try {
        const payload = await requestEvents(document, ENDPOINT, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body
        });
        Object.assign(tracker, { isAvailable: true, events: payload.events, loadedAt: Date.now(), error: '', retry: null });
    } catch {
        tracker.error = type === 'printed'
            ? 'PDF oluşturuldu ama yazdırma kaydı tutulamadı.'
            : 'Teslim kaydı tutulamadı.';
        // The same event ID is sent again, so a retry never records the print twice.
        tracker.retry = () => record(document, tracker, type, id);
    }
    notify(tracker);
}

function createButton(document, label, className, action, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.dataset.action = action;
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
}

/**
 * Builds the detail panel that shows when the tebligat was printed and handed over.
 * @param {Document} document Owner document.
 * @param {{ recordKind: 'online'|'physical', recordId: string }} target Record.
 * @returns {{ element: HTMLElement, dialogOptions: { getPrintNotice: () => string, onPrinted: () => Promise<void> } }}
 */
export function createTebligatEventsPanel(document, { recordKind, recordId }) {
    const tracker = getTracker(document, recordKind, recordId);
    const element = document.createElement('div');
    element.className = 'staff-tebligat-events';
    let isConfirming = false;

    const appendLine = (text, className = '') => {
        const line = document.createElement('p');
        line.className = className;
        line.textContent = text;
        element.append(line);
        return line;
    };

    const draw = () => {
        const printed = tracker.events.filter(({ type }) => type === 'printed');
        const delivered = tracker.events.find(({ type }) => type === 'delivered');
        element.replaceChildren();
        element.hidden = !tracker.error && (!tracker.isAvailable || tracker.events.length === 0);
        for (const event of printed) appendLine(`Tebligat yazdırıldı · ${describe(event)}`);
        if (delivered) appendLine(`Tebligat teslim edildi · ${describe(delivered)}`, 'staff-tebligat-events-delivered');
        else if (printed.length > 0) {
            const actions = document.createElement('div');
            actions.className = 'staff-tebligat-events-actions';
            if (isConfirming) {
                const question = document.createElement('span');
                question.textContent = 'Tebligat öğrenciye teslim edildi mi? Bu kayıt geri alınamaz.';
                const confirm = createButton(document, 'Evet, teslim edildi', 'btn btn-primary', 'confirm-tebligat-delivered', () => {
                    confirm.disabled = true;
                    isConfirming = false;
                    void record(document, tracker, 'delivered');
                });
                actions.append(question, confirm, createButton(document, 'Vazgeç', 'btn btn-secondary', 'cancel-tebligat-delivered', () => {
                    isConfirming = false;
                    draw();
                }));
            } else {
                actions.append(createButton(document, 'Teslim edildi', 'btn btn-secondary', 'tebligat-delivered', () => {
                    isConfirming = true;
                    draw();
                    element.querySelector('[data-action="cancel-tebligat-delivered"]')?.focus();
                }));
            }
            element.append(actions);
        }
        if (tracker.error) {
            appendLine(tracker.error, 'staff-tebligat-events-error').setAttribute('role', 'alert');
            if (tracker.retry) {
                const retry = createButton(document, 'Kaydı yeniden dene', 'btn btn-secondary', 'retry-tebligat-event', () => {
                    retry.disabled = true;
                    void tracker.retry?.();
                });
                element.append(retry);
            }
        }
    };

    // Only the newest render is on screen, so it replaces the previous panel.
    tracker.panel = { draw };
    draw();
    void load(document, tracker);

    return {
        element,
        dialogOptions: {
            getPrintNotice() {
                const printed = tracker.events.filter(({ type }) => type === 'printed');
                if (printed.length === 0) return '';
                const delivered = tracker.events.find(({ type }) => type === 'delivered');
                return `Bu öğrencinin tebligatı daha önce ${printed.length} kez yazdırıldı. Son yazdırma: ${describe(printed[0])}.${
                    delivered ? ` Teslim edildi: ${describe(delivered)}.` : ''}`;
            },
            onPrinted: () => record(document, tracker, 'printed')
        }
    };
}
