// Slightly longer than the link's own limit, so the link normally answers first.
const READ_LIMIT_MS = 52_000;
const MAX_LINES = 3000;
const MAX_LINE_CHARS = 1000;
// The staff page waits for this answer, so a slow relay counts as unknown.
const STATUS_LIMIT_MS = 2_000;
const MAX_ESTIMATE_MS = 600_000;
const MAX_READERS = 20;
const READER_STATES = new Set(['ready', 'reading', 'offline']);

function isLine(line) {
    return Array.isArray(line) && line.length === 5 && typeof line[0] === 'string' && line[0].length <= MAX_LINE_CHARS
        && line.slice(1).every(Number.isFinite);
}

/**
 * Turns the office engine's text lines into the word layout the portal's parsers already use.
 * The engine gives one box per line, so each word gets its proportional share of that box.
 * @param {Array<[string, number, number, number, number]>} lines Text, left, top, right, bottom.
 */
export function toTextAnnotations(lines) {
    const annotations = [{ description: lines.map(([text]) => text).join('\n') }];
    for (const [text, left, top, right, bottom] of lines) {
        const characters = [...text];
        const at = (index) => Math.round(left + (right - left) * index / characters.length);
        for (const match of text.matchAll(/\S+/gu)) {
            const start = [...text.slice(0, match.index)].length;
            const [x0, x1] = [at(start), at(start + [...match[0]].length)];
            annotations.push({ description: match[0], boundingPoly: { vertices: [
                { x: x0, y: top }, { x: x1, y: top }, { x: x1, y: bottom }, { x: x0, y: bottom }] } });
        }
    }
    return { responses: [{ textAnnotations: annotations }] };
}

/** `OFFICE_OCR_READ`: `only` lets staff and students read, `staff` only staff; any other value switches reading off. */
export function isOfficeReadingOn(environment) {
    return ['only', 'staff'].includes(environment.OFFICE_OCR_READ) && Boolean(environment.OFFICE_OCR);
}

export function isStudentReadingOn(environment) {
    return environment.OFFICE_OCR_READ === 'only' && isOfficeReadingOn(environment);
}

/** Runs one relay call with a time limit. A failing relay rejects; a silent one gives `lateValue`. */
async function callWithLimit(call, limitMs, lateValue) {
    let timer;
    try {
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(lateValue), limitMs); });
        return await Promise.race([call(), limit]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Reads one page on the office PC and returns its checked text lines.
 * Logs only the outcome and duration, never page content or a job id.
 * @param {Uint8Array} imageBytes One page.
 * @param {object} environment Worker bindings.
 * @param {{limitMs?: number, priority?: 'staff'|'other', id?: string, source?: string}} [options] Without the last three the
 * relay is called exactly as before, so an older relay keeps working for staff.
 * @returns {Promise<{status: string, lines: Array<[string, number, number, number, number]>}>} `ok` with lines, `empty` for
 * a page without text, `off` when reading is off, otherwise the reason there is no answer.
 */
export async function readOfficePageLines(imageBytes, environment, { limitMs = READ_LIMIT_MS, ...options } = {}) {
    if (!isOfficeReadingOn(environment)) return { status: 'off', lines: [] };
    const startedAt = Date.now();
    let status = 'failed';
    let lines = [];
    try {
        const relayArguments = Object.keys(options).length > 0 ? [imageBytes, options] : [imageBytes];
        const result = await callWithLimit(() => environment.OFFICE_OCR.read(...relayArguments), limitMs, { status: 'timeout' });
        status = String(result?.status || 'failed');
        if (status === 'ok') {
            const isValid = Array.isArray(result.lines) && result.lines.length <= MAX_LINES && result.lines.every(isLine);
            if (isValid) lines = result.lines.filter(([text]) => text.trim());
            if (lines.length === 0) status = isValid ? 'empty' : 'invalid';
        }
    } catch {
        status = 'unreachable';
    }
    console.log(JSON.stringify({ event: 'office_ocr_read', status, duration_ms: Date.now() - startedAt }));
    return { status, lines };
}

/**
 * Reads one page for the staff tools. Returns null when reading is off or the PC cannot answer; a page without text is an
 * empty result. Takes the options of `readOfficePageLines`.
 */
export async function readOnOfficePc(imageBytes, environment, options) {
    const { status, lines } = await readOfficePageLines(imageBytes, environment, options);
    if (status === 'empty') return { responses: [{ textAnnotations: [] }] };
    return status === 'ok' ? toTextAnnotations(lines) : null;
}

/**
 * Tells the relay that nobody waits for these pages any more. Never fails: an older relay has no `cancel`, and a page
 * that is not cancelled simply runs out.
 * @param {string[]} ids Job ids given to `readOfficePageLines`.
 */
export async function cancelOfficePages(ids, environment, { limitMs = STATUS_LIMIT_MS } = {}) {
    if (!isOfficeReadingOn(environment)) return;
    await Promise.allSettled(ids.map((id) => callWithLimit(() => environment.OFFICE_OCR.cancel(id), limitMs)));
}

/**
 * Asks how long one more page would take.
 * @param {{priority?: 'staff'|'other', source?: string}} options As for `readOfficePageLines`.
 * @returns {Promise<{status: 'ok', pageMs: number, waitMs: number} | {status: 'off'|'offline'|'busy'|'unknown'}>} `unknown`
 * when the relay gives no valid answer in time; an older relay has no `estimate`.
 */
export async function estimateOfficeRead(environment, options, { limitMs = STATUS_LIMIT_MS } = {}) {
    if (!isOfficeReadingOn(environment)) return { status: 'off' };
    try {
        const result = await callWithLimit(() => environment.OFFICE_OCR.estimate(options), limitMs);
        if (result?.status === 'offline' || result?.status === 'busy') return { status: result.status };
        const isTime = (value) => Number.isFinite(value) && value >= 0 && value <= MAX_ESTIMATE_MS;
        if (result?.status !== 'ok' || !isTime(result.pageMs) || !isTime(result.waitMs)) return { status: 'unknown' };
        return { status: 'ok', pageMs: result.pageMs, waitMs: result.waitMs };
    } catch {
        return { status: 'unknown' };
    }
}

function isReader(reader) {
    const seenAt = reader?.last_seen_at;
    return typeof reader?.name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(reader.name) && READER_STATES.has(reader.state)
        && (seenAt === null || (typeof seenAt === 'string' && seenAt.length <= 32 && Number.isFinite(Date.parse(seenAt))));
}

/**
 * Lists the office PCs' reading links for the staff page. Returns null when reading is off or the relay gives no valid
 * answer in time (an older relay has no `status` method), so "unknown" is never shown as "offline".
 * @returns {Promise<Array<{name: string, state: string, last_seen_at: string|null}>|null>}
 */
export async function readOfficeReaders(environment, { limitMs = STATUS_LIMIT_MS } = {}) {
    if (!isOfficeReadingOn(environment)) return null;
    try {
        const readers = await callWithLimit(() => environment.OFFICE_OCR.status(), limitMs, null);
        if (!Array.isArray(readers) || readers.length > MAX_READERS || !readers.every(isReader)) return null;
        return readers.map(({ name, state, last_seen_at }) => ({ name, state, last_seen_at }));
    } catch {
        return null;
    }
}
