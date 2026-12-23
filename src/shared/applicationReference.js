/**
 * The two ITU code shapes, told apart by length alone:
 * - dated  `ITU-YY-XXXXXXX` (9 characters after ITU): every new online application and every in-person receipt;
 * - legacy `ITU-XXXX-XXXX`  (8 characters after ITU): online applications created before the single format. Valid forever.
 */
export const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const FIRST_REFERENCE_YEAR = 26;
const LEGACY_COMPACT = new RegExp(`^ITU([${REFERENCE_ALPHABET}]{4})([${REFERENCE_ALPHABET}]{4})$`);
const DATED_COMPACT = new RegExp(`^ITU([0-9]{2})([${REFERENCE_ALPHABET}]{7})$`);

/**
 * Reads a code however it was typed: any case, Turkish `İ`/`ı`, with or without spaces and dashes.
 * @param {unknown} value Typed code.
 * @returns {{ kind: 'dated'|'legacy', reference: string }|null} Canonical code, or null when it is neither shape.
 */
export function parseApplicationReference(value) {
    if (typeof value !== 'string' || value.length > 64) return null;
    const compact = value.replace(/[İı]/gu, 'I').toUpperCase().replace(/[\s\-\u2010-\u2015]/gu, '');
    const dated = compact.match(DATED_COMPACT);
    if (dated) return { kind: 'dated', reference: `ITU-${dated[1]}-${dated[2]}` };
    const legacy = compact.match(LEGACY_COMPACT);
    return legacy ? { kind: 'legacy', reference: `ITU-${legacy[1]}-${legacy[2]}` } : null;
}

function startsWithYear(body, now) {
    if (!/^\d{2}/.test(body)) return false;
    const year = Number(body.slice(0, 2));
    return year >= FIRST_REFERENCE_YEAR && year <= (now.getFullYear() % 100) + 1;
}

/**
 * Places the dashes while a code is being typed. Text that does not start with ITU is returned untouched.
 * A code that starts like a year is shown in the dated shape until its length proves otherwise; `isComplete`
 * (leaving the box, submitting) settles it, because a few legacy codes happen to start with a year.
 * @param {string} value Current box content.
 * @param {{ isComplete?: boolean, isDeleting?: boolean, now?: Date }} [options] Typing state.
 * @returns {string} Content with dashes in place.
 */
export function formatApplicationReferenceInput(value, { isComplete = false, isDeleting = false, now = new Date() } = {}) {
    const text = String(value ?? '');
    const upper = text.replace(/[İı]/gu, 'I').toUpperCase().trim();
    const compact = upper.replace(/[^\p{L}\p{N}]/gu, '');
    if (!compact.startsWith('ITU')) return text;
    if (isComplete) return parseApplicationReference(upper)?.reference ?? text;
    const body = compact.slice(3);
    // A dash the person typed or pasted after four characters already says which shape it is.
    const hasLegacyDash = /^ITU-?[^-]{4}-/.test(upper) || /^ITU-\d{2}-[^-]{2}-$/.test(upper);
    const isDated = (body.length === 9 && /^\d{2}/.test(body)) || (!hasLegacyDash && startsWithYear(body, now));
    const headLength = isDated ? 2 : 4;
    const head = body.slice(0, headLength);
    const tail = body.slice(headLength);
    // While deleting, a dash is kept only between characters; otherwise Backspace could never pass it.
    const separator = (isFull, rest) => (rest || (isFull && !isDeleting) ? '-' : '');
    return `ITU${separator(true, body)}${head}${separator(head.length === headLength, tail)}${tail}`;
}

/**
 * Adds automatic dashes to a text box. Register it before the box's other `input` listeners so they read the result.
 * @param {HTMLInputElement} input Code box.
 * @returns {void}
 */
export function attachReferenceFormatting(input) {
    const apply = (options) => {
        const before = input.value;
        const after = formatApplicationReferenceInput(before, options);
        if (after === before) return;
        const caret = input.selectionStart ?? before.length;
        const charactersBeforeCaret = before.slice(0, caret).replace(/[^\p{L}\p{N}]/gu, '').length;
        const isAtEnd = caret >= before.length;
        input.value = after;
        if (input.ownerDocument.activeElement !== input) return;
        let position = after.length;
        if (!isAtEnd) {
            position = 0;
            for (let seen = 0; position < after.length && seen < charactersBeforeCaret; position += 1) {
                if (after[position] !== '-') seen += 1;
            }
        }
        input.setSelectionRange(position, position);
    };
    input.addEventListener('input', (event) => {
        if (event.isComposing) return;
        apply({ isDeleting: String(event.inputType || '').startsWith('delete') });
    });
    input.addEventListener('blur', () => apply({ isComplete: true }));
}
