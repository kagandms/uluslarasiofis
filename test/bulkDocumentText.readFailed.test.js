import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readBulkDocumentFileText } from '../src/public/bulkDocumentText.js';

function makePdf(name = 'belge.pdf', bytes = new Uint8Array([37, 80, 68, 70])) {
    return new File([bytes], name, { type: 'application/pdf' });
}

test('returns readFailed when PDF.js fails to load for a PDF file', async () => {
    const result = await readBulkDocumentFileText(makePdf(), {
        loadPdfJs: async () => {
            throw new Error('pdf.js failed to load');
        }
    });
    assert.deepEqual(result, { text: '', readFailed: true });
});

test('returns readFailed when the loaded PDF.js has no getDocument', async () => {
    const result = await readBulkDocumentFileText(makePdf(), {
        loadPdfJs: async () => ({})
    });
    assert.deepEqual(result, { text: '', readFailed: true });
});

test('returns readFailed when PDF.js cannot open the document', async () => {
    const result = await readBulkDocumentFileText(makePdf(), {
        loadPdfJs: async () => ({
            getDocument: () => ({
                promise: Promise.reject(new Error('invalid pdf structure'))
            })
        })
    });
    assert.deepEqual(result, { text: '', readFailed: true });
});

test('does not flag readFailed for empty, non-PDF, or image files', async () => {
    const loadPdfJs = async () => {
        throw new Error('PDF.js must not be loaded for these files');
    };
    const empty = await readBulkDocumentFileText(makePdf('bos.pdf', new Uint8Array(0)), { loadPdfJs: async () => ({ getDocument: () => ({}) }) });
    assert.deepEqual(empty, { text: '' });

    const image = await readBulkDocumentFileText(
        new File([new Uint8Array([1, 2, 3])], 'foto.jpg', { type: 'image/jpeg' }),
        { loadPdfJs }
    );
    assert.deepEqual(image, { text: '' });
});
