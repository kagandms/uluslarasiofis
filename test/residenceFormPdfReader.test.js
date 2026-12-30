import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBulkDocumentFileText, readPdfPagesWithPositions } from '../src/public/bulkDocumentText.js';
import { findCountryCodeByName } from '../src/public/countryData.js';
import { detectDocumentKind } from '../src/shared/documentKindDetector.js';
import { readResidenceFormFields } from '../src/shared/residenceFormFields.js';
import {
    createPasswordProtectedPdf, createScannedPdf, createSyntheticOtherPdf, createSyntheticResidenceForm, mergePdfs, SYNTHETIC_FINGERPRINT_CODE
} from './helpers/syntheticResidenceForm.js';

const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
// The fonts are served by the portal, not by this test; the missing-font warnings say nothing about the text.
const loadPdfJs = async () => ({
    PDFWorker: pdfjs.PDFWorker,
    getDocument: (options) => pdfjs.getDocument({ ...options, verbosity: pdfjs.VerbosityLevel.ERRORS })
});

function toFile(bytes, name = 'form.pdf', type = 'application/pdf') {
    return new File([bytes], name, { type });
}

function readFields(pages) {
    return readResidenceFormFields(pages, { findCountryCode: findCountryCodeByName, today: '2026-12-27' }).fields;
}

const NAMES = { firstName: 'AYŞE GÜLİZAR', surname: 'ÇAĞLAYAN IŞIKÖĞRETMEN' };
const EXPECTED = {
    student_number: '27012345678',
    first_name: NAMES.firstName,
    last_name: NAMES.surname,
    passport_number: 'N12345678',
    nationality_code: 'KZ',
    date_of_birth: '2004-03-15',
    student_email: 'ornek.ogrenci@example.com',
    student_phone: '+905000000001',
    application_type: 'initial',
    residence_application_date: '2026-12-20',
    fingerprint_code: SYNTHETIC_FINGERPRINT_CODE
};

test('reads a form through PDF.js: one item per word, Turkish letters, position and text', async () => {
    const file = toFile(await createSyntheticResidenceForm({ values: NAMES }));
    const result = await readPdfPagesWithPositions(file, { loadPdfJs });
    assert.equal(result.status, 'ok');
    assert.equal(result.pageCount, 4);
    assert.deepEqual(result.pages.map(({ pageNumber }) => pageNumber), [1, 2, 3, 4]);
    assert.deepEqual(readFields(result.pages), EXPECTED);

    const [page] = result.pages;
    assert.deepEqual([page.width, page.height], [595, 842]);
    const word = page.items.find(({ str }) => str === 'IŞIKÖĞRETMEN');
    assert.ok(Math.abs(word.y - 562.7) < 1 && word.x > 117 && word.width > 0 && word.height > 0);
    const footer = page.items.filter(({ y }) => y < 25).map(({ str }) => str);
    assert.deepEqual(footer.slice(2, 5), ['1', '/', '4']);

    const bulk = await readBulkDocumentFileText(file, { loadPdfJs });
    assert.deepEqual(result.pages.map(({ text }) => text), bulk.pageTexts);
    assert.equal(detectDocumentKind({ text: bulk.text, pageCount: 4 }).kind, 'residence_application_form');
});

test('finds the form inside a merged file and ignores the other documents', async () => {
    const passport = await createSyntheticOtherPdf('passport');
    const certificate = await createSyntheticOtherPdf('student-certificate');
    const form = await createSyntheticResidenceForm({ values: NAMES, pages: [2, 1, 4, 3] });
    const { pages } = await readPdfPagesWithPositions(toFile(await mergePdfs([passport, form, certificate])), { loadPdfJs });
    assert.equal(pages.length, 6);
    assert.deepEqual(readFields(pages), EXPECTED);
    assert.equal(detectDocumentKind({ text: pages[0].text }).kind, 'passport');
    assert.equal(detectDocumentKind({ text: pages[5].text }).kind, 'student_certificate');
    assert.ok(Object.values(readFields([pages[0], pages[5]])).every((value) => value === null));
});

test('a scanned PDF opens but has no text', async () => {
    const result = await readPdfPagesWithPositions(toFile(await createScannedPdf(2)), { loadPdfJs });
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.pages.map(({ items, text }) => [items.length, text]), [[0, ''], [0, '']]);
});

test('page limit keeps the real page count', async () => {
    const result = await readPdfPagesWithPositions(toFile(await createSyntheticResidenceForm()), { loadPdfJs, maxPages: 2 });
    assert.deepEqual([result.status, result.pageCount, result.pages.length], ['ok', 4, 2]);
});

test('encrypted and damaged files are told apart', async () => {
    const form = await createSyntheticResidenceForm();
    const read = async (file) => readPdfPagesWithPositions(file, { loadPdfJs });
    assert.deepEqual(await read(toFile(await createPasswordProtectedPdf())), { status: 'encrypted', pageCount: 0, pages: [] });
    assert.equal((await read(toFile(form.slice(0, 300)))).status, 'corrupt');
    assert.equal((await read(toFile(new Uint8Array(0)))).status, 'corrupt');
    assert.equal((await read(toFile(form, 'foto.jpg', 'image/jpeg'))).status, 'corrupt');
});

test('a PDF.js that cannot load is not blamed on the file', async () => {
    const file = toFile(await createSyntheticResidenceForm());
    const loaders = [
        async () => { throw new Error('network'); },
        async () => ({}),
        async () => ({ getDocument: () => ({ promise: Promise.reject(new Error('Setting up fake worker failed: "x".')) }) })
    ];
    for (const loader of loaders) assert.equal((await readPdfPagesWithPositions(file, { loadPdfJs: loader })).status, 'unavailable');
});

function createHangingPdfJs() {
    const state = { destroyed: 0 };
    const loader = async () => ({ getDocument: () => ({ promise: new Promise(() => {}), destroy: async () => { state.destroyed += 1; } }) });
    return { state, loader };
}

test('a timeout releases the document', async () => {
    const { state, loader } = createHangingPdfJs();
    const result = await readPdfPagesWithPositions(toFile(new Uint8Array([1])), { loadPdfJs: loader, timeoutMs: 20 });
    assert.deepEqual(result, { status: 'timeout', pageCount: 0, pages: [] });
    assert.equal(state.destroyed, 1);
});

test('an abort before or during the read releases the document', async () => {
    const { state, loader } = createHangingPdfJs();
    const controller = new AbortController();
    const pending = readPdfPagesWithPositions(toFile(new Uint8Array([1])), { loadPdfJs: loader, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    assert.equal((await pending).status, 'aborted');
    assert.equal(state.destroyed, 1);
    const unused = async () => assert.fail('PDF.js must not load after an abort');
    assert.equal((await readPdfPagesWithPositions(toFile(new Uint8Array([1])), { loadPdfJs: unused, signal: controller.signal })).status, 'aborted');
});

test('one unreadable page does not cost the other pages', async () => {
    const readable = { view: [10, 20, 605, 862], getTextContent: async () => ({ items: [{ str: 'Metin', transform: [7, 0, 0, 7, 40, 50], width: 20, height: 7 }] }) };
    const loader = async () => ({
        getDocument: () => ({
            promise: Promise.resolve({
                numPages: 2,
                getPage: async (pageNumber) => (pageNumber === 1 ? { ...readable, getTextContent: async () => { throw new Error('bad page'); } } : readable)
            })
        })
    });
    const { status, pages } = await readPdfPagesWithPositions(toFile(new Uint8Array([1])), { loadPdfJs: loader });
    assert.equal(status, 'ok');
    assert.deepEqual(pages[0].items, []);
    assert.equal(pages[0].text, '');
    // Positions count from the visible page corner, also when the page box does not start at zero.
    assert.deepEqual(pages[1].items, [{ str: 'Metin', x: 30, y: 30, width: 20, height: 7 }]);
});
