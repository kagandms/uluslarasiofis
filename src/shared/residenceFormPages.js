/** Page logic of the e-İkamet form: which page of a file is which form page, and what is still missing. Pure. */

import { detectDocumentKind, foldTurkish } from './documentKindDetector.js';
import { RESIDENCE_FORM_CODE, RESIDENCE_FORM_PAGE_COUNT } from './residenceFormCheck.js';
import { readResidenceFormFields } from './residenceFormFields.js';

const PAGE_NUMBERS = Object.freeze(Array.from({ length: RESIDENCE_FORM_PAGE_COUNT }, (_, index) => index + 1));
// Real footers sit at about 2% of the page height; the last table row can reach down to about 8%.
const FOOTER_HEIGHT_RATIO = 0.06;
const HEADER_HEIGHT_RATIO = 0.7;
const MAX_LABEL_RUNS = 3;
const MAX_LABEL_GAP = 12;
// Below this a page is a picture with a stamp, a scanner app's watermark or a little OCR text, not a text document.
const MIN_OWN_TEXT_CHARS = 120;
const FORM_TITLE_PATTERN = /ikametizni[a-z]{0,24}formu|eikametbasvuruformu|residencepermitappiicationform/;
const FORM_BARCODE_PATTERN = /\bgcgm\d{2}-/;
const LABEL_PATTERN = /^(?:(?:sayfa|page)\s*)?([1-4])\s*\/\s*4$/i;

/** Letters only, with the usual OCR confusions folded; a title split into several runs still matches. */
function toCompactText(text) {
    return foldTurkish(text).replace(/[1l|]/g, 'i').replace(/0/g, 'o').replace(/[^a-z]/g, '');
}

/** Groups the footer's runs into lines, each ordered from left to right. */
function readFooterLines(page) {
    const items = page.items.filter((item) => item.str.trim() && item.y <= page.height * FOOTER_HEIGHT_RATIO);
    const lines = [];
    for (const item of [...items].sort((a, b) => b.y - a.y)) {
        const line = lines.find((candidate) => Math.abs(candidate[0].y - item.y) <= 3);
        if (line) line.push(item);
        else lines.push([item]);
    }
    return lines.map((line) => line.sort((a, b) => a.x - b.x));
}

function gapBetween(left, right) {
    return right.x - (left.x + left.width);
}

/** "3 / 4" inside "3 / 4 / 2004", or right behind another digit, is a piece of a date or number. */
function isPartOfLongerNumber(line, start, end) {
    const before = line[start - 1];
    const after = line[end + 1];
    return Boolean(
        (before && (/[/.]\s*$/.test(before.str) || (/\d$/.test(before.str) && gapBetween(before, line[start]) < 1)))
        || (after && (/^\s*[/.]/.test(after.str) || (/^\d/.test(after.str) && gapBetween(line[end], after) < 1)))
    );
}

function readPageLabel(page) {
    const labels = new Set();
    for (const line of readFooterLines(page)) {
        for (let start = 0; start < line.length; start += 1) {
            let text = '';
            for (let end = start; end < Math.min(line.length, start + MAX_LABEL_RUNS); end += 1) {
                if (end > start && gapBetween(line[end - 1], line[end]) > MAX_LABEL_GAP) break;
                text += line[end].str;
                const match = LABEL_PATTERN.exec(text.trim());
                if (match && !isPartOfLongerNumber(line, start, end)) labels.add(Number(match[1]));
            }
        }
    }
    return labels.size === 1 ? [...labels][0] : null;
}

/** A kind the detector knows; the form's own kind does not make a page "another" document. */
function isRecognisedAsOther(text) {
    const { kind } = detectDocumentKind({ text });
    return kind !== null && kind !== RESIDENCE_FORM_CODE;
}

/**
 * Describes one PDF page. A photo is `describeResidenceFormPage(null)`: a page without text.
 * Every real form page repeats the title and the Göç barcode, so a footer "1 / 4" alone never makes a form page.
 * `isUnknownText` marks a page whose long text names no known document, for example a scanner app's bad OCR layer.
 * Only the rest of its file can tell whether it belongs to the form, see `isOtherPage`.
 * `isCodeless` marks a page 1 without a printed fingerprint code. On a scan (`page.isPicture`) the code can be
 * handwritten where no text layer shows it, so a scan never gets this mark.
 * @param {{ height: number, text: string, items: Array<{ str: string, x: number, y: number, width: number }>, isPicture?: boolean }|null} page
 * @returns {{ hasText: boolean, isForm: boolean, label: 1|2|3|4|null, isUnknownText?: true, isCodeless?: true }}
 */
export function describeResidenceFormPage(page) {
    const text = typeof page?.text === 'string' ? page.text : '';
    const items = Array.isArray(page?.items) ? page.items : [];
    if (!text.trim()) return { hasText: false, isForm: false, label: null };

    const label = readPageLabel({ height: page.height, items });
    const header = items.filter((item) => item.y >= page.height * HEADER_HEIGHT_RATIO).map((item) => item.str).join(' ');
    const hasBarcode = FORM_BARCODE_PATTERN.test(foldTurkish(text));
    // Other papers name the form in their text ("1. İkamet izni başvuru formu"), so a title without barcode counts only at the top.
    const isForm = FORM_TITLE_PATTERN.test(toCompactText(header))
        || (hasBarcode && (label !== null || FORM_TITLE_PATTERN.test(toCompactText(text))));
    if (isForm) {
        const isCodeless = label === 1 && !page.isPicture && readResidenceFormFields([page]).fields.fingerprint_code === null;
        return { hasText: true, isForm: true, label, ...(isCodeless ? { isCodeless } : {}) };
    }

    if (isRecognisedAsOther(text)) return { hasText: true, isForm: false, label: null };
    const ownTextLength = text.replace(/[^\p{L}\p{N}]/gu, '').length;
    if (ownTextLength >= MIN_OWN_TEXT_CHARS) return { hasText: true, isForm: false, label: null, isUnknownText: true };
    return { hasText: false, isForm: false, label: null };
}

/** Only a page 1 with text and without a code has to be told apart from a scan. */
export function needsPictureCheck(page) {
    return readPageLabel(page) === 1 && describeResidenceFormPage(page).isCodeless === true;
}

/** Unknown text next to real form pages is another document; in a file without any form page it may be a scanned form. */
function isOtherPage(descriptor, hasForm) {
    return descriptor.hasText && !descriptor.isForm && (hasForm || !descriptor.isUnknownText);
}

/**
 * Pages of a file that was already accepted as the form: unknown text was judged then and counts as a scan now.
 * @template {{ isUnknownText?: true }} D
 * @param {D[]} descriptors
 */
export function acceptUnknownText(descriptors) {
    return descriptors.map((descriptor) => (descriptor.isUnknownText ? { hasText: false, isForm: false, label: null } : descriptor));
}

/**
 * Leaves out the pages of one file that belong to other documents. When a file has text of another document and no
 * recognised form page, its text-less pages belong to that document too; otherwise a wrong file could pass as a scan.
 */
function dropOtherPages(pages) {
    const hasForm = pages.some(({ descriptor }) => descriptor.isForm);
    const formPages = pages.filter(({ descriptor }) => !isOtherPage(descriptor, hasForm));
    return hasForm || formPages.length === pages.length ? formPages : [];
}

/** Of two copies the first stays, but a page 1 that shows the code is better than one that does not. */
function dropDuplicateLabels(pages) {
    const kept = new Map();
    for (const page of pages) {
        const { label, isCodeless } = page.descriptor;
        const known = kept.get(label);
        if (!known || (known.descriptor.isCodeless && !isCodeless)) kept.set(label, page);
    }
    return pages.filter((page) => page.descriptor.label === null || kept.get(page.descriptor.label) === page);
}

/**
 * Labelled pages take their own number; pages without a number keep their order and fill the free numbers.
 * Pages left over when all four numbers are taken go to the end.
 */
function sortByFormPage(pages) {
    const taken = new Set(pages.map(({ descriptor }) => descriptor.label));
    const free = PAGE_NUMBERS.filter((number) => !taken.has(number));
    let extra = RESIDENCE_FORM_PAGE_COUNT;
    return pages
        .map((page) => ({ page, position: page.descriptor.label ?? free.shift() ?? (extra += 1) }))
        .sort((a, b) => a.position - b.position);
}

function hasMoved(before, after) {
    return before.some((page, index) => page !== after[index]);
}

/**
 * Summarises the pages of one file, or of an assembled form.
 * @param {Array<{ hasText: boolean, isForm: boolean, label: number|null, isUnknownText?: true, isCodeless?: true }>} descriptors Pages in file order.
 * @returns {{ count: number, missing: number[], isComplete: boolean, needsCodePage: boolean, hasDuplicates: boolean, isOutOfOrder: boolean, hasOtherPages: boolean, isScan: boolean }}
 */
export function summarizeResidenceFormPages(descriptors) {
    const pages = descriptors.map((descriptor) => ({ descriptor }));
    const formPages = dropOtherPages(pages);
    const counted = dropDuplicateLabels(formPages);
    const sorted = sortByFormPage(counted);
    const present = new Set(sorted.map(({ position }) => position));
    return {
        count: counted.length,
        missing: PAGE_NUMBERS.filter((number) => !present.has(number)),
        isComplete: counted.length >= RESIDENCE_FORM_PAGE_COUNT,
        needsCodePage: counted.some(({ descriptor }) => descriptor.isCodeless === true),
        hasDuplicates: counted.length < formPages.length,
        isOutOfOrder: hasMoved(counted, sorted.map(({ page }) => page)),
        hasOtherPages: formPages.length < pages.length,
        isScan: counted.length > 0 && counted.every(({ descriptor }) => !descriptor.isForm)
    };
}

/** A new file that holds all four numbered pages needs none of its unnumbered ones: they are another scanned document. */
function selectNewFilePages(pages) {
    const formPages = dropOtherPages(pages);
    const labels = new Set(formPages.map(({ descriptor }) => descriptor.label).filter(Boolean));
    return labels.size === RESIDENCE_FORM_PAGE_COUNT
        ? formPages.filter(({ descriptor }) => descriptor.label !== null)
        : formPages;
}

/** The new first page: the one numbered 1, else the only page. Anything else cannot be placed with certainty. */
function pickCodePage(pages) {
    const formPages = dropOtherPages(pages);
    const numbered = formPages.find(({ descriptor }) => descriptor.label === 1);
    if (numbered) return numbered;
    return pages.length === 1 && formPages[0]?.descriptor.label === null ? formPages[0] : null;
}

/**
 * Chooses and orders the pages of the form document.
 * @template {{ descriptor: { hasText: boolean, isForm: boolean, label: number|null } }} P
 * @param {{ basePages?: P[], addedFiles: P[][], mode: 'replace'|'add'|'code-page' }} input Pages in file order.
 * @returns {{ pages: P[], notices: string[] }|null} null when the files hold no usable form page.
 */
export function arrangeResidenceFormPages({ basePages = [], addedFiles, mode }) {
    const base = mode === 'replace' ? [] : dropOtherPages(basePages);
    const notices = new Set();
    if (mode !== 'replace' && base.length < basePages.length) notices.add('other-pages-left');
    const baseUnique = dropDuplicateLabels(base);
    if (baseUnique.length < base.length) notices.add('duplicate-pages');
    const baseSorted = sortByFormPage(baseUnique);
    if (hasMoved(baseUnique, baseSorted.map(({ page }) => page))) notices.add('reordered');

    let pages;
    if (mode === 'code-page') {
        const allAdded = addedFiles.flat();
        const codePage = pickCodePage(allAdded);
        if (!codePage) return null;
        if (allAdded.length > 1) notices.add('other-pages-left');
        pages = [codePage, ...baseSorted.filter(({ position }) => position !== 1).map(({ page }) => page)];
    } else {
        const added = addedFiles.flatMap(selectNewFilePages);
        if (added.length < addedFiles.flat().length) notices.add('other-pages-left');
        const addedUnique = dropDuplicateLabels(added);
        if (hasMoved(addedUnique, sortByFormPage(addedUnique).map(({ page }) => page))) notices.add('reordered');
        const all = [...baseUnique, ...added];
        const unique = dropDuplicateLabels(all);
        if (unique.length < all.length) notices.add('duplicate-pages');
        pages = sortByFormPage(unique).map(({ page }) => page);
    }
    if (pages.length === 0) return null;
    if (pages.length < RESIDENCE_FORM_PAGE_COUNT) notices.add('still-incomplete');
    return { pages, notices: [...notices] };
}
