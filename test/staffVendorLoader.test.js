import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { loadCropper, loadXlsx } from '../src/staff/vendorLoader.js';

test('yetkili/index.html has no cdnjs.cloudflare.com references', async () => {
    const html = await readFile(new URL('../yetkili/index.html', import.meta.url), 'utf8');
    assert.doesNotMatch(html, /cdnjs\.cloudflare\.com/);
    assert.doesNotMatch(html, /cropper\.min|FileSaver|xlsx\.full\.min/);
});

test('loadXlsx returns an injected view.XLSX', async () => {
    const XLSX = { utils: {} };
    assert.equal(await loadXlsx({ XLSX }), XLSX);
});

test('loadXlsx loads the real xlsx package when view.XLSX is absent', async () => {
    const view = {};
    const XLSX = await loadXlsx(view);
    assert.equal(typeof XLSX.utils.aoa_to_sheet, 'function');
    assert.equal(typeof XLSX.write, 'function');
    assert.equal(view.XLSX, XLSX);
});

test('loadCropper returns an injected view.Cropper immediately', async () => {
    class FakeCropper {}
    assert.equal(await loadCropper({ Cropper: FakeCropper }), FakeCropper);
});
