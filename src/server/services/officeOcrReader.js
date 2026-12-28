// Slightly longer than the link's own limit, so the link normally answers first.
const READ_LIMIT_MS = 52_000;
const MAX_LINES = 3000;
const MAX_LINE_CHARS = 1000;
// The staff page waits for this answer, so a slow relay counts as unknown.
const STATUS_LIMIT_MS = 2_000;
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

/**
 * Reads one page on the office PC. Returns null when reading is off or the PC cannot answer; a page without text is an
 * empty result. `OFFICE_OCR_READ` must be `only`; any other value switches reading off.
 * Logs only the outcome and duration, never page content.
 */
export async function readOnOfficePc(imageBytes, environment, { limitMs = READ_LIMIT_MS } = {}) {
    if (environment.OFFICE_OCR_READ !== 'only' || !environment.OFFICE_OCR) return null;
    const startedAt = Date.now();
    let status = 'failed';
    let lines = [];
    let timer;
    try {
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'timeout' }), limitMs); });
        const result = await Promise.race([environment.OFFICE_OCR.read(imageBytes), limit]);
        status = String(result?.status || 'failed');
        if (status === 'ok') {
            const isValid = Array.isArray(result.lines) && result.lines.length <= MAX_LINES && result.lines.every(isLine);
            if (isValid) lines = result.lines.filter(([text]) => text.trim());
            if (lines.length === 0) status = isValid ? 'empty' : 'invalid';
        }
    } catch {
        status = 'unreachable';
    } finally {
        clearTimeout(timer);
    }
    console.log(JSON.stringify({ event: 'office_ocr_read', status, duration_ms: Date.now() - startedAt }));
    if (status === 'empty') return { responses: [{ textAnnotations: [] }] };
    return status === 'ok' ? toTextAnnotations(lines) : null;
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
    if (environment.OFFICE_OCR_READ !== 'only' || !environment.OFFICE_OCR) return null;
    let timer;
    try {
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), limitMs); });
        const readers = await Promise.race([environment.OFFICE_OCR.status(), limit]);
        if (!Array.isArray(readers) || readers.length > MAX_READERS || !readers.every(isReader)) return null;
        return readers.map(({ name, state, last_seen_at }) => ({ name, state, last_seen_at }));
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
