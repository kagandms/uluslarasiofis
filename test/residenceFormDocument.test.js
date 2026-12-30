import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { PDFDocument, PDFHexString, PDFRawStream } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { composeResidenceForm, inspectResidenceFormFile } from '../src/public/residenceFormDocument.js';
import {
    createPasswordProtectedPdf,
    createScannedPdf,
    createSyntheticOtherPdf,
    createSyntheticResidenceForm,
    mergePdfs
} from './helpers/syntheticResidenceForm.js';

const MAX_BYTES = 10 * 1024 * 1024;
// Quiet: Node has no web server for PDF.js's standard fonts, which only matter for drawing.
const loadPdfJs = async () => ({ OPS: pdfjsLib.OPS, getDocument: (options) => pdfjsLib.getDocument({ ...options, verbosity: 0 }) });
// 8x8 grey picture; synthetic.
const TINY_JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALAB/9k=', 'base64'));

function pdfFile(bytes, name = 'form.pdf') {
    return new File([bytes], name, { type: 'application/pdf' });
}

async function formFile(pages, name) {
    return pdfFile(await createSyntheticResidenceForm({ pages }), name);
}

function photoFile(name = 'photo.jpg', type = 'image/jpeg') {
    return new File([TINY_JPEG], name, { type });
}

/** A browser whose canvas writes a JPEG of `sizeFor(canvas, quality)` bytes; records every encoded photo. */
function installPhotoBrowser(context, { sizeFor = () => 0, width = 4032, height = 3024 } = {}) {
    const encoded = [];
    const bitmapOptions = [];
    const document = {
        createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => ({ fillRect() {}, drawImage() {} }),
            toBlob(callback, type, quality) {
                encoded.push({ width: this.width, height: this.height, type, quality });
                const padding = new Uint8Array(Math.max(0, sizeFor(this, quality) - TINY_JPEG.length));
                callback(new Blob([TINY_JPEG, padding], { type }));
            }
        })
    };
    const original = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async (_file, options) => {
        bitmapOptions.push(options);
        return { width, height, close() {} };
    };
    context.after(() => { globalThis.createImageBitmap = original; });
    return { document, encoded, bitmapOptions };
}

/** Lets the shared PDF merger draw PDF pages without a real canvas. */
function installRasterizer(context, document) {
    const originals = { window: globalThis.window, document: globalThis.document };
    const fakePage = {
        getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
        render: () => ({ promise: Promise.resolve() })
    };
    globalThis.document = document;
    globalThis.window = {
        pdfjsLib: {
            getDocument: ({ data }) => ({
                promise: PDFDocument.load(data, { ignoreEncryption: true })
                    .then((source) => ({ numPages: source.getPageCount(), getPage: async () => fakePage }))
            })
        }
    };
    context.after(() => Object.assign(globalThis, originals));
}

function compose(options) {
    return composeResidenceForm({ mode: 'add', maxByteSize: MAX_BYTES, loadPdfJs, ...options });
}

async function readLabels(file) {
    const { descriptors } = await inspectResidenceFormFile(file, { loadPdfJs });
    return descriptors.map(({ label }) => label);
}

function rc4(key, data) {
    const state = Uint8Array.from({ length: 256 }, (_, index) => index);
    for (let i = 0, j = 0; i < 256; i += 1) {
        j = (j + state[i] + key[i % key.length]) & 255;
        [state[i], state[j]] = [state[j], state[i]];
    }
    let i = 0;
    let j = 0;
    return Uint8Array.from(data, (byte) => {
        i = (i + 1) & 255;
        j = (j + state[i]) & 255;
        [state[i], state[j]] = [state[j], state[i]];
        return byte ^ state[(state[i] + state[j]) & 255];
    });
}

/** Encrypts a PDF with an empty user password (40-bit RC4): it opens without asking, but pdf-lib cannot read its content. */
async function encryptWithOwnerPassword(bytes) {
    const md5 = (...parts) => createHash('md5').update(Buffer.concat(parts.map((part) => Buffer.from(part)))).digest();
    const padding = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
    const owner = Buffer.alloc(32, 0x41);
    const id = Buffer.alloc(16, 7);
    const key = md5(padding, owner, [0xfc, 0xff, 0xff, 0xff], id).subarray(0, 5);
    const doc = await PDFDocument.load(bytes);
    const { context } = doc;
    for (const [ref, object] of context.enumerateIndirectObjects()) {
        if (!(object instanceof PDFRawStream)) continue;
        const number = ref.objectNumber;
        const objectKey = md5(key, [number & 255, (number >> 8) & 255, (number >> 16) & 255, 0, 0]).subarray(0, 10);
        context.assign(ref, PDFRawStream.of(object.dict, rc4(objectKey, object.contents)));
    }
    const hex = (value) => PDFHexString.of(Buffer.from(value).toString('hex'));
    context.trailerInfo.Encrypt = context.register(context.obj({ Filter: 'Standard', V: 1, R: 2, P: -4, O: hex(owner), U: hex(rc4(key, padding)) }));
    context.trailerInfo.ID = context.obj([hex(id), hex(id)]);
    return doc.save({ useObjectStreams: false });
}

test('inspect reads the page numbers of a real PDF and counts a photo as one page', async () => {
    const { status, descriptors, summary } = await inspectResidenceFormFile(await formFile([1, 2]), { loadPdfJs });
    assert.equal(status, 'ok');
    assert.deepEqual(descriptors.map(({ label }) => label), [1, 2]);
    assert.deepEqual(summary.missing, [3, 4]);

    const photo = await inspectResidenceFormFile(photoFile(), { loadPdfJs });
    assert.deepEqual({ count: photo.summary.count, isScan: photo.summary.isScan }, { count: 1, isScan: true });

    const wrong = await inspectResidenceFormFile(pdfFile(await createSyntheticOtherPdf('student-certificate')), { loadPdfJs });
    assert.deepEqual({ count: wrong.summary.count, hasOtherPages: wrong.summary.hasOtherPages }, { count: 0, hasOtherPages: true });
});

test('inspect passes the reader status on without a summary', async () => {
    const file = await formFile([1, 2, 3, 4]);
    const failing = [
        ['corrupt', pdfFile('not a pdf'), loadPdfJs],
        ['encrypted', pdfFile(await createPasswordProtectedPdf()), loadPdfJs]
    ];
    for (const [status, source, loader] of failing) {
        assert.deepEqual(await inspectResidenceFormFile(source, { loadPdfJs: loader }), { status, descriptors: [], summary: null });
    }
    const aborted = await inspectResidenceFormFile(file, { loadPdfJs, signal: AbortSignal.abort() });
    assert.equal(aborted.status, 'aborted');
});

/** A scanner app's result: the picture of the page with its recognised text. */
async function createOcrScan({ isTextInvisible }) {
    const doc = await PDFDocument.load(await createSyntheticResidenceForm({ printedCode: false }));
    const page = doc.getPages()[0];
    if (isTextInvisible) {
        // Rendering mode 3 belongs to the graphics state, so it also holds for the text that follows.
        page.node.normalize();
        page.node.Contents().insert(0, doc.context.register(doc.context.stream('3 Tr')));
    } else {
        page.drawImage(await doc.embedJpg(TINY_JPEG), { x: 0, y: 0, width: page.getWidth(), height: page.getHeight() });
    }
    return pdfFile(await doc.save());
}

test('a form without a printed code is recognised, but not a scan whose handwriting nobody can read', async () => {
    const read = async (file) => (await inspectResidenceFormFile(file, { loadPdfJs })).summary;
    const codeless = pdfFile(await createSyntheticResidenceForm({ printedCode: false }));
    assert.deepEqual([(await read(codeless)).count, (await read(codeless)).needsCodePage], [4, true]);
    assert.equal((await read(await formFile([1, 2, 3, 4]))).needsCodePage, false);
    assert.equal((await read(pdfFile(await createSyntheticResidenceForm({ printedCode: false, pages: [2, 3] })))).needsCodePage, false);
    for (const isTextInvisible of [true, false]) {
        const summary = await read(await createOcrScan({ isTextInvisible }));
        assert.deepEqual([summary.count, summary.needsCodePage], [4, false], String(isTextInvisible));
    }
    const { summary } = await compose({ mode: 'code-page', baseFile: codeless, addedFiles: [codeless] });
    assert.equal(summary.needsCodePage, true, 'the same page again does not help');
});

test('without PDF.js the pages are counted like a scan, so the form can still be completed', async () => {
    const offline = async () => { throw new Error('offline'); };
    const { status, summary } = await inspectResidenceFormFile(await formFile([1, 2]), { loadPdfJs: offline });
    assert.deepEqual({ status, count: summary.count, isScan: summary.isScan }, { status: 'ok', count: 2, isScan: true });
    assert.equal((await inspectResidenceFormFile(pdfFile('not a pdf'), { loadPdfJs: offline })).status, 'corrupt');

    const result = await compose({ baseFile: await formFile([1, 2]), addedFiles: [await formFile([3, 4])], loadPdfJs: offline });
    assert.equal(result.summary.isComplete, true);
    assert.deepEqual(await readLabels(result.file), [1, 2, 3, 4]);
});

test('a clean four-page form is returned as the same file', async () => {
    const file = await formFile([1, 2, 3, 4], 'my-form.pdf');
    const result = await compose({ mode: 'replace', addedFiles: [file] });
    assert.equal(result.file, file);
    assert.deepEqual(result.notices, []);
    assert.equal(result.summary.isComplete, true);
    // Adding pages that are already there changes nothing either.
    const again = await compose({ baseFile: file, addedFiles: [await formFile([2])] });
    assert.equal(again.file, file);
    assert.deepEqual(again.notices, ['duplicate-pages']);
});

test('two pages and the missing two become pages 1 to 4, still readable after the merge', async () => {
    const result = await compose({ baseFile: await formFile([1, 2]), addedFiles: [await formFile([4, 3])] });
    assert.equal(result.file.name, 'residence_application_form_sayfalar.pdf');
    assert.equal(result.file.type, 'application/pdf');
    assert.deepEqual(await readLabels(result.file), [1, 2, 3, 4]);
    assert.equal(result.summary.isComplete, true);
    assert.deepEqual(result.notices, ['reordered']);
});

test('shuffled and repeated pages are sorted, and a merged passport is left out', async () => {
    const merged = await mergePdfs([
        await createSyntheticOtherPdf('passport'),
        await createSyntheticResidenceForm({ pages: [3, 1, 2, 4, 4] })
    ]);
    const result = await compose({ mode: 'replace', addedFiles: [pdfFile(merged)] });
    assert.deepEqual(await readLabels(result.file), [1, 2, 3, 4]);
    assert.deepEqual([...result.notices].sort(), ['duplicate-pages', 'other-pages-left', 'reordered']);
});

test('the page with the handwritten code takes the place of page 1', async (context) => {
    const { document } = installPhotoBrowser(context);
    const full = await formFile([1, 2, 3, 4]);
    const complete = await compose({ mode: 'code-page', baseFile: full, addedFiles: [photoFile()], document });
    assert.deepEqual(await readLabels(complete.file), [null, 2, 3, 4]);
    assert.equal(complete.summary.isComplete, true);

    const half = await compose({ mode: 'code-page', baseFile: await formFile([1, 2]), addedFiles: [photoFile()], document });
    assert.deepEqual(await readLabels(half.file), [null, 2]);
    assert.deepEqual({ count: half.summary.count, missing: half.summary.missing }, { count: 2, missing: [3, 4] });
    assert.deepEqual(half.notices, ['still-incomplete']);

    await assert.rejects(
        compose({ mode: 'code-page', baseFile: full, addedFiles: [photoFile(), photoFile()], document }),
        { code: 'INVALID_FILE' }
    );
});

test('three scanned pages are incomplete, a photo completes them', async (context) => {
    const { document } = installPhotoBrowser(context);
    const base = pdfFile(await createScannedPdf(3));
    const three = await compose({ mode: 'replace', addedFiles: [base] });
    assert.equal(three.file, base);
    assert.deepEqual(three.notices, ['still-incomplete']);
    assert.deepEqual(three.summary.missing, [4]);

    const four = await compose({ baseFile: base, addedFiles: [photoFile()], document });
    assert.equal(four.summary.isComplete, true);
    assert.equal((await inspectResidenceFormFile(four.file, { loadPdfJs })).summary.count, 4);
});

test('photos are drawn upright, stay readable and lie on A4 pages', async (context) => {
    const { document, encoded, bitmapOptions } = installPhotoBrowser(context);
    const files = [photoFile(), photoFile('b.png', 'image/png'), photoFile('c.webp', 'image/webp'), photoFile()];
    const { file, summary } = await compose({ mode: 'replace', addedFiles: files, document });
    assert.equal(summary.isComplete, true);
    assert.ok(bitmapOptions.every(({ imageOrientation }) => imageOrientation === 'from-image'));
    assert.deepEqual(encoded.map(({ width, height, type }) => [width, height, type]), Array(4).fill([2480, 1860, 'image/jpeg']));
    const pages = (await PDFDocument.load(await file.arrayBuffer())).getPages();
    assert.deepEqual(pages.map((page) => page.getSize()), Array(4).fill({ width: 595.28, height: 841.89 }));
});

test('photos shrink step by step until the document fits, and PDF pages keep their text', async (context) => {
    const limit = 1024 * 1024;
    const { document, encoded } = installPhotoBrowser(context, { sizeFor: (_canvas, quality) => (quality > 0.65 ? limit : 200 * 1024) });
    const result = await compose({ baseFile: await formFile([1, 2]), addedFiles: [photoFile(), photoFile()], maxByteSize: limit, document });
    assert.ok(result.file.size <= limit);
    assert.equal(encoded.at(-1).width, 2000);
    assert.deepEqual(await readLabels(result.file), [1, 2, null, null]);
});

test('a document that cannot be made small enough is refused as too large', async (context) => {
    const { document } = installPhotoBrowser(context, { sizeFor: () => 200 * 1024 });
    await assert.rejects(
        compose({ mode: 'replace', addedFiles: Array.from({ length: 4 }, () => photoFile()), maxByteSize: 300 * 1024, document }),
        { code: 'FILE_TOO_LARGE' }
    );
    await assert.rejects(compose({ mode: 'replace', addedFiles: [await formFile([1, 2, 3, 4])], maxByteSize: 100 }), { code: 'FILE_TOO_LARGE' });
});

test('large scanned PDFs are redrawn smaller instead of being refused', async (context) => {
    const { document } = installPhotoBrowser(context);
    installRasterizer(context, document);
    const bigJpeg = new Uint8Array(6 * 1024 * 1024);
    bigJpeg.set(TINY_JPEG);
    const half = async () => pdfFile(await createScannedPdf(2, [bigJpeg, TINY_JPEG]));
    const { file, summary } = await compose({ baseFile: await half(), addedFiles: [await half()] });
    assert.ok(file.size <= MAX_BYTES);
    assert.equal(summary.isComplete, true);
    assert.equal((await PDFDocument.load(await file.arrayBuffer())).getPageCount(), 4);
});

test('a PDF with an owner password is returned untouched when clean and redrawn when it must be merged', async (context) => {
    const clean = pdfFile(await encryptWithOwnerPassword(await createSyntheticResidenceForm()));
    assert.deepEqual(await readLabels(clean), [1, 2, 3, 4]);
    assert.equal((await compose({ mode: 'replace', addedFiles: [clean] })).file, clean);

    const half = pdfFile(await encryptWithOwnerPassword(await createSyntheticResidenceForm({ pages: [1, 2] })));
    const added = await formFile([3, 4]);
    // Without a canvas the pages cannot be redrawn: a clear error, never a blank page.
    await assert.rejects(compose({ baseFile: half, addedFiles: [added] }), { code: 'MULTI_FILE_PROCESSING_FAILED' });

    const { document } = installPhotoBrowser(context);
    installRasterizer(context, document);
    const result = await compose({ baseFile: half, addedFiles: [added], document });
    assert.deepEqual(await readLabels(result.file), [null, null, 3, 4]);
    assert.equal(result.summary.isComplete, true);
});

test('unusable files are refused with a clear code', async () => {
    const good = await formFile([1, 2]);
    const refused = [
        pdfFile('not a pdf'),
        pdfFile(await createPasswordProtectedPdf()),
        new File(['text'], 'notes.txt', { type: 'text/plain' }),
        pdfFile('')
    ];
    for (const file of refused) {
        await assert.rejects(compose({ baseFile: good, addedFiles: [file] }), { code: 'INVALID_FILE' }, file.name);
    }
    const passport = pdfFile(await createSyntheticOtherPdf('passport'));
    await assert.rejects(compose({ mode: 'replace', addedFiles: [passport] }), { code: 'INVALID_FILE' });
    await assert.rejects(compose({ mode: 'replace', addedFiles: [] }), { code: 'INVALID_FILE' });
});
