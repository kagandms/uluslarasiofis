import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initDocumentsManager } from '../src/ui/documents-manager.js';

test('office document cards show a first-page PDF preview with quick print, preview, and download actions', () => {
    const dom = new JSDOM('<!doctype html><html><body><input id="documents-search-input"><select id="documents-category-filter"></select><p id="documents-empty-state"></p><span id="documents-total-count"></span><main id="documents-grid"></main></body></html>');
    const { document } = dom.window;
    globalThis.document = document;
    try {
        initDocumentsManager();

        const card = document.querySelector('.documents-card');
        const preview = card.querySelector('iframe.documents-card-preview');
        const actions = [...card.querySelectorAll('[data-action]')];

        assert.match(preview.src, /\/documents\/[^#]+\.pdf#page=1/);
        assert.equal(actions.map(({ dataset }) => dataset.action).join(','), 'print,preview,download');
        assert.equal(actions[0].textContent, 'Yazdır (Hızlı Çıkar)');
        assert.equal(actions[2].download, 'uluslararasi_ogrenci_basvuru_formu.pdf');
    } finally {
        delete globalThis.document;
        dom.window.close();
    }
});

test('document thumbnails are drawn from the current PDF, not from a copy stored in the tab session', async () => {
    const dom = new JSDOM('<!doctype html><html><body><input id="documents-search-input"><select id="documents-category-filter"></select><p id="documents-empty-state"></p><span id="documents-total-count"></span><main id="documents-grid"></main></body></html>', { url: 'https://topkapiunigoc.com/yetkili/' });
    const { document } = dom.window;
    const documentUrl = '/documents/iban_dilekcesi.pdf';
    const requestedUrls = [];
    dom.window.sessionStorage.setItem(`doc_thumb_${documentUrl}`, 'data:image/jpeg;base64,b2xk');
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
    dom.window.HTMLCanvasElement.prototype.toDataURL = () => 'data:image/jpeg;base64,bmV3';
    dom.window.pdfjsLib = {
        getDocument: ({ url }) => {
            requestedUrls.push(url);
            const page = {
                getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
                render: () => ({ promise: Promise.resolve() })
            };
            return { promise: Promise.resolve({ getPage: async () => page }) };
        }
    };
    globalThis.document = document;
    globalThis.window = dom.window;
    try {
        initDocumentsManager();
        const canvases = [...document.querySelectorAll('.documents-preview-canvas')];
        for (let turn = 0; turn < 200 && canvases.some(({ dataset }) => dataset.rendered !== 'true'); turn += 1) {
            await new Promise((resolve) => setImmediate(resolve));
        }

        assert.ok(canvases.every(({ dataset }) => dataset.rendered === 'true'));
        assert.ok(requestedUrls.includes(documentUrl), 'The stored thumbnail must not replace the current PDF');
    } finally {
        delete globalThis.document;
        delete globalThis.window;
        dom.window.close();
    }
});
