import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

test('YKN okuması, ofis bilgisayarı kapalıyken sunucunun açıklamasını gösterir', async (context) => {
    const dom = new JSDOM('<div id="toast-container"></div>', { url: 'https://portal.test/yetkili/' });
    const previous = { window: globalThis.window, document: globalThis.document, CustomEvent: globalThis.CustomEvent, fetch: globalThis.fetch };
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent });
    context.after(() => { Object.assign(globalThis, previous); dom.window.close(); });
    context.mock.method(console, 'error', () => {});
    const { runOCR } = await import('../src/services/ocrService.js');
    const canvas = { width: 10, height: 10, toBlob: (done) => done(new Blob(['x'], { type: 'image/jpeg' })) };

    globalThis.fetch = async () => Response.json({ error: { message: 'Bilgileri elle girin.' } }, { status: 503 });
    await assert.rejects(runOCR(canvas, true, false, true), { message: 'Bilgileri elle girin.' });
    assert.match(dom.window.document.body.textContent, /Bilgileri elle girin\./);

    globalThis.fetch = async () => new Response('bozuk', { status: 503 });
    await assert.rejects(runOCR(canvas, true, false, true), { message: 'Sunucu Hatası: 503' });
});
