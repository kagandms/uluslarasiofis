import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { loadCropper, loadXlsx } from '../src/staff/vendorLoader.js';

const XLSX_LOAD_ERROR = 'Excel kütüphanesi (XLSX) yüklenemedi. Sayfayı yenileyip tekrar deneyin.';

// The loader memoizes its promise per module instance, so each case gets a fresh module copy.
let freshCount = 0;
async function freshLoadXlsx() {
    const mod = await import(`../src/staff/vendorLoader.js?fresh=${freshCount++}`);
    return mod.loadXlsx;
}

function createView(t) {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
    t.after(() => dom.window.close());
    return dom.window;
}

function findXlsxScripts(view) {
    return [...view.document.querySelectorAll('script[data-vendor-xlsx]')];
}

test('yetkili/index.html has no cdnjs.cloudflare.com references', async () => {
    const html = await readFile(new URL('../yetkili/index.html', import.meta.url), 'utf8');
    assert.doesNotMatch(html, /cdnjs\.cloudflare\.com/);
    assert.doesNotMatch(html, /cropper\.min|FileSaver|xlsx\.full\.min/);
});

test('self-hosted xlsx bundle exists on disk', async () => {
    await access(new URL('../public/vendor/xlsx.full.min.js', import.meta.url));
});

test('loadXlsx returns an injected view.XLSX immediately', async () => {
    const XLSX = { utils: {} };
    assert.equal(await loadXlsx({ XLSX }), XLSX);
});

test('loadXlsx rejects with the Turkish message when there is no document', async () => {
    await assert.rejects(loadXlsx({}), { message: XLSX_LOAD_ERROR });
});

test('loadXlsx injects /vendor/xlsx.full.min.js and resolves with view.XLSX on load', async (t) => {
    const loadXlsxFresh = await freshLoadXlsx();
    const view = createView(t);
    const pending = loadXlsxFresh(view);

    const scripts = findXlsxScripts(view);
    assert.equal(scripts.length, 1);
    const [script] = scripts;
    assert.equal(script.getAttribute('src'), '/vendor/xlsx.full.min.js');
    assert.equal(script.async, true);

    const XLSX = { utils: {}, write() {} };
    view.XLSX = XLSX;
    script.dispatchEvent(new view.Event('load'));
    assert.equal(await pending, XLSX);
});

test('loadXlsx rejects with the Turkish message when the script errors and removes the failed tag', async (t) => {
    const loadXlsxFresh = await freshLoadXlsx();
    const view = createView(t);
    const pending = loadXlsxFresh(view);

    const [script] = findXlsxScripts(view);
    script.dispatchEvent(new view.Event('error'));

    await assert.rejects(pending, { message: XLSX_LOAD_ERROR });
    assert.equal(findXlsxScripts(view).length, 0);
});

test('loadXlsx rejects when the script loads but does not define XLSX', async (t) => {
    const loadXlsxFresh = await freshLoadXlsx();
    const view = createView(t);
    const pending = loadXlsxFresh(view);

    const [script] = findXlsxScripts(view);
    script.dispatchEvent(new view.Event('load'));

    await assert.rejects(pending, { message: XLSX_LOAD_ERROR });
    assert.equal(findXlsxScripts(view).length, 0);
});

test('loadXlsx retries with a fresh script after a failed attempt', async (t) => {
    const loadXlsxFresh = await freshLoadXlsx();
    const view = createView(t);

    const first = loadXlsxFresh(view);
    findXlsxScripts(view)[0].dispatchEvent(new view.Event('error'));
    await assert.rejects(first, { message: XLSX_LOAD_ERROR });

    const second = loadXlsxFresh(view);
    const scripts = findXlsxScripts(view);
    assert.equal(scripts.length, 1);

    const XLSX = { utils: {} };
    view.XLSX = XLSX;
    scripts[0].dispatchEvent(new view.Event('load'));
    assert.equal(await second, XLSX);
});

test('loadXlsx reuses an existing script[data-vendor-xlsx] instead of adding another', async (t) => {
    const loadXlsxFresh = await freshLoadXlsx();
    const view = createView(t);
    const existing = view.document.createElement('script');
    existing.dataset.vendorXlsx = '';
    view.document.head.appendChild(existing);

    const pending = loadXlsxFresh(view);
    assert.equal(findXlsxScripts(view).length, 1);

    const XLSX = { utils: {} };
    view.XLSX = XLSX;
    existing.dispatchEvent(new view.Event('load'));
    assert.equal(await pending, XLSX);
});

test('loadCropper returns an injected view.Cropper immediately', async () => {
    class FakeCropper {}
    assert.equal(await loadCropper({ Cropper: FakeCropper }), FakeCropper);
});
