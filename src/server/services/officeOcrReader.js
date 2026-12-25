// `only` waits slightly longer than the link's own limit; `first` must leave time for the backup reader.
const READ_LIMIT_MS = { only: 52_000, first: 22_000 };
const MAX_LINES = 3000;
const MAX_LINE_CHARS = 1000;

/** @param {object} environment Worker bindings. @returns {'off'|'first'|'only'} `first` keeps the cloud reader as backup. */
export function readOfficeOcrMode(environment) {
    return ['first', 'only'].includes(environment.OFFICE_OCR_READ) && environment.OFFICE_OCR ? environment.OFFICE_OCR_READ : 'off';
}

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
 * Reads one page on the office PC. Returns null when it is off or unreachable. A page without text is null in `first`,
 * so the backup can try it, and an empty result in `only`.
 * Logs only the outcome and duration, never page content.
 */
export async function readOnOfficePc(imageBytes, environment, { limitMs } = {}) {
    const mode = readOfficeOcrMode(environment);
    if (mode === 'off') return null;
    const startedAt = Date.now();
    let status = 'failed';
    let lines = [];
    let timer;
    try {
        const limit = new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'timeout' }), limitMs ?? READ_LIMIT_MS[mode]); });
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
    if (status === 'empty' && mode === 'only') return { responses: [{ textAnnotations: [] }] };
    return status === 'ok' ? toTextAnnotations(lines) : null;
}
