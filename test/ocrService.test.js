/**
 * @fileoverview Pins the behaviour of `runOCR` that the YKN passport reader relies on:
 * returned fields, request shape, thrown errors, the 60 second limit and the error toast.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body><div id="toast-container"></div></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.CustomEvent = dom.window.CustomEvent;

const { runOCR } = await import('../src/services/ocrService.js');

const OCR_TIMEOUT_MS = 60_000;
const UNREADABLE_MESSAGE = 'Görselde okunabilir bir metin bulunamadı. Lütfen daha net bir fotoğraf çekin.';

const RAW_TEXT = [
    'Soyadı: METINSOYAD',
    'Uyruğu: TÜRKMENİSTAN',
    'Doğum Tarihi: 01/02/2000',
    'Belge No: A1234567'
].join('\n');

function createAnnotation(description, x0, y0, x1, y1) {
    return {
        description,
        boundingPoly: { vertices: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }] }
    };
}

function createReadResponse() {
    return Response.json({
        responses: [{
            textAnnotations: [
                { description: RAW_TEXT },
                createAnnotation('Soyadı', 10, 100, 80, 120),
                createAnnotation('ORNEKSOYAD', 100, 100, 220, 120),
                createAnnotation('SAYFA', 900, 900, 1000, 920)
            ]
        }]
    });
}

/** Installs fetch, timer and console boundaries; returns the canvas, its JPEG and the recorded requests. */
function mockOcrEnvironment(context, respond) {
    document.getElementById('toast-container').replaceChildren();
    context.mock.timers.enable({ apis: ['setTimeout'] });
    context.mock.method(console, 'log', () => {});
    context.mock.method(console, 'error', () => {});
    const requests = [];
    context.mock.method(globalThis, 'fetch', async (url, options) => {
        requests.push({ url, options });
        return respond(options);
    });
    const jpeg = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' });
    const canvas = { width: 800, height: 600, toBlob: callback => callback(jpeg) };
    return { canvas, jpeg, requests };
}

function getToasts() {
    return [...document.querySelectorAll('.toast')].map(toast => ({
        isError: toast.classList.contains('error'),
        text: toast.textContent
    }));
}

/** Calls the reader exactly as yknManager.js does. */
function readAsYkn(canvas) {
    return runOCR(canvas, true, false, true);
}

test('returns coordinate fields, text fallback fields and the raw text without a toast', async context => {
    const { canvas } = mockOcrEnvironment(context, createReadResponse);

    const result = await readAsYkn(canvas);

    assert.equal(result.soyadi, 'ORNEKSOYAD');
    assert.equal(result.uyrugu, 'TÜRKMENİSTAN');
    assert.equal(result.dogumTarihi, '01/02/2000');
    assert.equal(result.pasaportNo, 'A1234567');
    assert.equal(result._rawText, RAW_TEXT);
    assert.deepEqual(getToasts(), []);
});

test('posts the canvas JPEG to /api/ocr as an octet stream', async context => {
    const { canvas, jpeg, requests } = mockOcrEnvironment(context, createReadResponse);

    await readAsYkn(canvas);

    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/ocr');
    assert.equal(requests[0].options.method, 'POST');
    assert.deepEqual(requests[0].options.headers, { 'Content-Type': 'application/octet-stream' });
    assert.equal(requests[0].options.body, jpeg);
});

for (const [status, message] of [
    [500, 'Sunucu ayarları eksik veya tüm servisler başarısız oldu.'],
    [429, 'Sunucu Hatası: 429']
]) {
    test(`rejects and shows an error toast for a ${status} response`, async context => {
        const { canvas } = mockOcrEnvironment(context, () => new Response('{}', { status }));

        await assert.rejects(readAsYkn(canvas), { message });

        assert.deepEqual(getToasts(), [{ isError: true, text: `❌ ${message}` }]);
    });
}

for (const [label, body] of [
    ['empty annotations', { responses: [{ textAnnotations: [] }] }],
    ['missing annotations', { responses: [{}] }],
    ['missing responses', {}]
]) {
    test(`rejects and shows an error toast for ${label}`, async context => {
        const { canvas } = mockOcrEnvironment(context, () => Response.json(body));

        await assert.rejects(readAsYkn(canvas), { message: UNREADABLE_MESSAGE });

        assert.deepEqual(getToasts(), [{ isError: true, text: `❌ ${UNREADABLE_MESSAGE}` }]);
    });
}

for (const message of ['Failed to fetch', 'Load failed']) {
    test(`explains "${message}" in the toast but rethrows the original error`, async context => {
        const networkError = new TypeError(message);
        const { canvas } = mockOcrEnvironment(context, () => { throw networkError; });

        await assert.rejects(readAsYkn(canvas), error => error === networkError);

        assert.deepEqual(getToasts(), [
            { isError: true, text: '❌ İnternet bağlantınızı kontrol edip tekrar deneyin.' }
        ]);
    });
}

test('shortens long error messages in the toast only', async context => {
    const message = 'x'.repeat(151);
    const { canvas } = mockOcrEnvironment(context, () => { throw new Error(message); });

    await assert.rejects(readAsYkn(canvas), { message });

    assert.deepEqual(getToasts(), [{ isError: true, text: `❌ ${'x'.repeat(147)}...` }]);
});

test('aborts an unanswered request at 60 seconds without a toast', async context => {
    const { canvas, requests } = mockOcrEnvironment(context, ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
    }));

    const rejection = assert.rejects(readAsYkn(canvas), { name: 'AbortError' });
    while (requests.length === 0) await Promise.resolve();
    context.mock.timers.tick(OCR_TIMEOUT_MS - 1);
    assert.equal(requests[0].options.signal.aborted, false);
    context.mock.timers.tick(1);
    assert.equal(requests[0].options.signal.aborted, true);

    await rejection;
    assert.deepEqual(getToasts(), []);
});

test('stops the 60 second limit once the server has answered', async context => {
    const { canvas, requests } = mockOcrEnvironment(context, createReadResponse);

    await readAsYkn(canvas);
    context.mock.timers.tick(OCR_TIMEOUT_MS);

    assert.equal(requests[0].options.signal.aborted, false);
});
