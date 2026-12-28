import assert from 'node:assert/strict';
import test from 'node:test';
import {
    acceptUnknownText,
    arrangeResidenceFormPages,
    describeResidenceFormPage,
    needsPictureCheck,
    summarizeResidenceFormPages
} from '../src/shared/residenceFormPages.js';
import { createSyntheticResidenceFormPages } from './helpers/syntheticResidenceForm.js';

const HEADER = [
    { str: 'GCGM03-12345678901234', x: 354, y: 794, width: 104 },
    { str: 'İKAMET İZNİ ÖĞRENCİ KAYIT FORMU', x: 272, y: 783, width: 163 }
];
const LONG_TEXT = 'Bu metin başka bir belgeye aittir ve kira sözleşmesinin genel koşullarını anlatır. '.repeat(3);

function run(str, x, width, y = 18) {
    return { str, x, y, width };
}

/** The runs of a real footer: the page number is three separate runs. */
function footer(label, total = '4') {
    return [
        run('27.12.2026', 34, 40), run('10:30:00', 76, 32),
        run(label, 258, 4.4), run('/', 263, 2.2), run(total, 267, 4.4),
        run('GöçNet Sürüm No :', 418, 62), run('2026/04', 486, 28)
    ];
}

function page(items) {
    return { pageNumber: 1, width: 595, height: 842, text: items.map(({ str }) => str).join(' '), items };
}

const form = (label) => ({ hasText: true, isForm: true, label });
const codeless = { ...form(1), isCodeless: true };
const photo = { hasText: false, isForm: false, label: null };
const other = { hasText: true, isForm: false, label: null };
const unknown = { hasText: true, isForm: false, label: null, isUnknownText: true };

/** Turns descriptors into pages that remember where they came from: "b0" is the first base page, "a1" the second added one. */
function tag(prefix, descriptors) {
    return descriptors.map((descriptor, index) => ({ id: `${prefix}${index}`, descriptor }));
}

function arrange(mode, base, ...added) {
    let offset = 0;
    const addedFiles = added.map((descriptors) => {
        const pages = descriptors.map((descriptor, index) => ({ id: `a${offset + index}`, descriptor }));
        offset += descriptors.length;
        return pages;
    });
    const result = arrangeResidenceFormPages({ basePages: tag('b', base), addedFiles, mode });
    return result && { ids: result.pages.map(({ id }) => id).join(' '), notices: [...result.notices].sort() };
}

test('the page number is read from separate footer runs and from one run', () => {
    for (const label of [1, 2, 3, 4]) {
        assert.deepEqual(describeResidenceFormPage(page([...HEADER, ...footer(String(label))])), label === 1 ? codeless : form(label));
    }
    for (const str of ['2 / 4', '2/4', ' 2 /4 ', 'Sayfa 2 / 4']) {
        assert.equal(describeResidenceFormPage(page([...HEADER, run(str, 258, 14)])).label, 2, str);
    }
    assert.deepEqual(createSyntheticResidenceFormPages().map(describeResidenceFormPage), [1, 2, 3, 4].map(form));
});

test('dates, versions, other totals and numbers above the footer are not page numbers', () => {
    const unlabelled = {
        'date in separate runs': [run('3', 258, 4), run('/', 263, 2), run('4', 267, 4), run('/', 272, 2), run('2004', 276, 18)],
        'date in one run': [run('3 / 4 / 2004', 258, 50)],
        'end of a date': [run('2004', 236, 18), run('/', 256, 2), run('3', 260, 4), run('/', 265, 2), run('4', 269, 4)],
        'part of a longer number': [run('20', 249, 9), run('2/4', 258, 11)],
        'version only': [run('2026/04', 486, 28)],
        'other total': footer('1', '5'),
        'number above the total': footer('5'),
        'above the footer': [run('1 / 4', 258, 14, 120)],
        'far apart': [run('1', 60, 4), run('/', 263, 2), run('4', 500, 4)],
        'two different numbers': [run('1 / 4', 100, 14), run('2 / 4', 300, 14)]
    };
    for (const [name, items] of Object.entries(unlabelled)) {
        assert.deepEqual(describeResidenceFormPage(page([...HEADER, ...items])), form(null), name);
    }
});

test('a page of another document is not taken because of its footer or because it names the form', () => {
    const named = page([
        run('GEREKLİ BELGELER', 60, 100, 780),
        run(LONG_TEXT, 60, 400, 500),
        run('1. İkamet izni başvuru formu', 60, 200, 300),
        ...footer('1')
    ]);
    assert.deepEqual(describeResidenceFormPage(named), unknown);
    assert.deepEqual(describeResidenceFormPage(page([run(LONG_TEXT, 60, 400, 500), ...footer('1')])), unknown);
    assert.deepEqual(describeResidenceFormPage(page([run('P<KAZORNEK<<AYLIN<<<<<<<<<<<<<<<<<<<<<<<<<<<', 60, 400, 100)])), other);
});

test('a photo, a stamp and a scanner watermark are pages without text; a scanned form with OCR text is a form page', () => {
    assert.deepEqual(describeResidenceFormPage(null), photo);
    assert.deepEqual(describeResidenceFormPage(page([])), photo);
    assert.deepEqual(describeResidenceFormPage(page([run('Scanned with CamScanner', 400, 120), run('GELDİ 27.12.2026', 60, 90, 400)])), photo);
    // OCR reads capital "I" as "l"; a split title still counts.
    assert.deepEqual(describeResidenceFormPage(page([run('lKAMET', 272, 40, 783), run('lZNl KAY', 314, 45, 783), run('IT FORMU', 359, 40, 783), run('3 / 4', 258, 14)])), form(3));
});

test('summary of numbered pages', () => {
    const full = { count: 4, missing: [], isComplete: true, needsCodePage: false, hasDuplicates: false, isOutOfOrder: false, hasOtherPages: false, isScan: false };
    const cases = [
        [[1, 2, 3, 4].map(form), full],
        [[1, 2].map(form), { ...full, count: 2, missing: [3, 4], isComplete: false }],
        [[2, 3, 4].map(form), { ...full, count: 3, missing: [1], isComplete: false }],
        [[1, 2, 2, 3].map(form), { ...full, count: 3, missing: [4], isComplete: false, hasDuplicates: true }],
        [[3, 1, 4, 2].map(form), { ...full, isOutOfOrder: true }],
        [[other, ...[1, 2, 3, 4].map(form)], { ...full, hasOtherPages: true }],
        [[form(1), form(2), photo], { ...full, count: 3, missing: [4], isComplete: false }],
        [[photo, form(2), form(3), form(4)], full],
        [[form(null), form(null)], { ...full, count: 2, missing: [3, 4], isComplete: false }]
    ];
    for (const [descriptors, expected] of cases) assert.deepEqual(summarizeResidenceFormPages(descriptors), expected);
});

test('summary of photos and scans: one page each, and four are enough', () => {
    const scan = (count, missing) => ({
        count, missing, isComplete: count >= 4, needsCodePage: false, hasDuplicates: false, isOutOfOrder: false, hasOtherPages: false, isScan: count > 0
    });
    assert.deepEqual(summarizeResidenceFormPages([]), scan(0, [1, 2, 3, 4]));
    assert.deepEqual(summarizeResidenceFormPages([photo, photo, photo]), scan(3, [4]));
    assert.deepEqual(summarizeResidenceFormPages(Array(4).fill(photo)), scan(4, []));
    assert.deepEqual(summarizeResidenceFormPages(Array(6).fill(photo)), scan(6, []));
});

test('a wrong document never counts, not even its scanned pages', () => {
    const { count, isComplete, hasOtherPages } = summarizeResidenceFormPages([other, photo, photo, photo, photo]);
    assert.deepEqual({ count, isComplete, hasOtherPages }, { count: 0, isComplete: false, hasOtherPages: true });
    assert.equal(arrange('replace', [], [other, photo, photo, photo, photo]), null);
    assert.equal(arrange('replace', [], [other]), null);
});

test('unknown text counts like a scan in a file without form pages, and as another document next to them', () => {
    const { count, isComplete, isScan, hasOtherPages } = summarizeResidenceFormPages(Array(4).fill(unknown));
    assert.deepEqual({ count, isComplete, isScan, hasOtherPages }, { count: 4, isComplete: true, isScan: true, hasOtherPages: false });
    assert.equal(summarizeResidenceFormPages([unknown, photo, photo]).count, 3);
    assert.equal(summarizeResidenceFormPages([form(1), form(2), unknown]).count, 2);
    assert.equal(summarizeResidenceFormPages([other, unknown, photo]).count, 0);

    // Each chosen file is judged alone: the scan of pages 3 and 4 completes a readable first half.
    assert.deepEqual(arrange('add', [1, 2].map(form), [unknown, unknown]), { ids: 'b0 b1 a0 a1', notices: [] });
    assert.deepEqual(arrange('code-page', [1, 2, 3, 4].map(form), [unknown]), { ids: 'a0 b1 b2 b3', notices: [] });
    // Once accepted, those pages stay part of the form when the assembled file is read again.
    const assembled = acceptUnknownText([form(1), form(2), unknown, unknown]);
    assert.equal(summarizeResidenceFormPages(assembled).count, 4);
});

test('a page 1 with text and without a code needs the page with the code; a scan of it does not', () => {
    const [first, second] = createSyntheticResidenceFormPages({ printedCode: false });
    assert.deepEqual(describeResidenceFormPage(first), codeless);
    assert.deepEqual(describeResidenceFormPage(second), form(2));
    assert.deepEqual(describeResidenceFormPage({ ...first, isPicture: true }), form(1));
    assert.deepEqual([needsPictureCheck(first), needsPictureCheck(second), needsPictureCheck(createSyntheticResidenceFormPages()[0])], [true, false, false]);

    const { isComplete, needsCodePage } = summarizeResidenceFormPages([codeless, form(2), form(3), form(4)]);
    assert.deepEqual({ isComplete, needsCodePage }, { isComplete: true, needsCodePage: true });
    // Of two copies of page 1 the one with the code stays.
    assert.deepEqual(arrange('add', [codeless, form(2)], [form(1), form(3), form(4)]), { ids: 'a0 b1 a1 a2', notices: ['duplicate-pages'] });
    assert.deepEqual(arrange('replace', [], [form(1), codeless, form(2)]).ids, 'a0 a2');
});

test('replace: sorts, drops duplicates and leaves other documents out', () => {
    assert.deepEqual(arrange('replace', [form(1)], [1, 2, 3, 4].map(form)), { ids: 'a0 a1 a2 a3', notices: [] });
    assert.deepEqual(arrange('replace', [], [3, 1, 4, 2].map(form)), { ids: 'a1 a3 a0 a2', notices: ['reordered'] });
    assert.deepEqual(arrange('replace', [], [1, 2, 2, 3, 4].map(form)), { ids: 'a0 a1 a3 a4', notices: ['duplicate-pages'] });
    assert.deepEqual(arrange('replace', [], [other, form(1), form(2), other]), { ids: 'a1 a2', notices: ['other-pages-left', 'still-incomplete'] });
    assert.deepEqual(arrange('replace', [], [photo], [photo], [photo], [photo]), { ids: 'a0 a1 a2 a3', notices: [] });
    // A complete form merged with a scanned passport.
    assert.deepEqual(arrange('replace', [], [...[1, 2, 3, 4].map(form), photo]), { ids: 'a0 a1 a2 a3', notices: ['other-pages-left'] });
});

test('add: numbered pages find their place and photos fill the free ones in the given order', () => {
    assert.deepEqual(arrange('add', [1, 2].map(form), [3, 4].map(form)), { ids: 'b0 b1 a0 a1', notices: [] });
    assert.deepEqual(arrange('add', [3, 4].map(form), [1, 2].map(form)), { ids: 'a0 a1 b0 b1', notices: [] });
    assert.deepEqual(arrange('add', [1, 2].map(form), [photo], [photo]), { ids: 'b0 b1 a0 a1', notices: [] });
    assert.deepEqual(arrange('add', [1, 2].map(form), [photo]), { ids: 'b0 b1 a0', notices: ['still-incomplete'] });
    assert.deepEqual(arrange('add', [1, 4].map(form), [photo], [photo]), { ids: 'b0 a0 a1 b1', notices: [] });
    assert.deepEqual(arrange('add', [photo, photo], [3, 4].map(form)), { ids: 'b0 b1 a0 a1', notices: [] });
    assert.deepEqual(arrange('add', [1, 2].map(form), [1, 2, 3, 4].map(form)), { ids: 'b0 b1 a2 a3', notices: ['duplicate-pages'] });
    assert.deepEqual(arrange('add', [1, 2].map(form), [other]), { ids: 'b0 b1', notices: ['other-pages-left', 'still-incomplete'] });
});

test('add: a photo is never dropped, even when all four numbered pages are there', () => {
    const first = arrange('add', [1, 2, 3, 4].map(form), [photo]);
    assert.deepEqual(first, { ids: 'b0 b1 b2 b3 a0', notices: [] });
    assert.deepEqual(arrange('add', [...[1, 2, 3, 4].map(form), photo], [photo]), { ids: 'b0 b1 b2 b3 b4 a0', notices: [] });
    assert.equal(summarizeResidenceFormPages([...[1, 2, 3, 4].map(form), photo]).isComplete, true);
});

test('code-page: the added page takes the place of page 1 and nothing else changes', () => {
    const full = [1, 2, 3, 4].map(form);
    assert.deepEqual(arrange('code-page', full, [photo]), { ids: 'a0 b1 b2 b3', notices: [] });
    assert.deepEqual(arrange('code-page', full, [form(1)]), { ids: 'a0 b1 b2 b3', notices: [] });
    assert.deepEqual(arrange('code-page', full, full), { ids: 'a0 b1 b2 b3', notices: ['other-pages-left'] });
    assert.deepEqual(arrange('code-page', Array(4).fill(photo), [photo]), { ids: 'a0 b1 b2 b3', notices: [] });
    assert.deepEqual(arrange('code-page', [2, 3, 4].map(form), [photo]), { ids: 'a0 b0 b1 b2', notices: [] });
    assert.deepEqual(arrange('code-page', [1, 2].map(form), [photo]), { ids: 'a0 b1', notices: ['still-incomplete'] });
    assert.deepEqual(arrange('code-page', [3, 1, 2, 4].map(form), [photo]), { ids: 'a0 b2 b0 b3', notices: ['reordered'] });
});

test('code-page: a page that cannot be page 1 with certainty is refused', () => {
    const full = [1, 2, 3, 4].map(form);
    assert.equal(arrange('code-page', full, [photo, photo]), null);
    assert.equal(arrange('code-page', full, [form(2)]), null);
    assert.equal(arrange('code-page', full, [form(2), form(3)]), null);
    assert.equal(arrange('code-page', full, [other]), null);
});
