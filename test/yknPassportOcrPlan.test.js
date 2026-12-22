import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { countPassportOcrPages } from '../src/utils/ykn-passport-ocr-plan.js';

const filled = { issueDate: '2023-01-01', expiryDate: '2033-01-01', birthPlace: 'TKM', issuingAuthority: 'SMST' };

test('yalnız Uyruk Kimlik No eksikse pasaportun kimlik sayfası yine okunur', () => {
    assert.equal(countPassportOcrPages(filled, 2), 1);
});

test('tüm alanlar doluysa OCR yapılmaz', () => {
    assert.equal(countPassportOcrPages({ ...filled, uyrukKimlikNo: '12345678' }, 2), 0);
});

test('zorunlu alanlardan biri eksikse eskisi gibi sayfaların tümü taranabilir', () => {
    for (const key of Object.keys(filled)) {
        assert.equal(countPassportOcrPages({ ...filled, uyrukKimlikNo: '12345678', [key]: '' }, 2), 2, key);
    }
});

test('panel, OCR kararını ve döngü sınırını bu plandan alır', async () => {
    const source = await readFile(new URL('../src/managers/yknManager.js', import.meta.url), 'utf8');
    assert.match(source, /if \(readPagesNeeded\(\) > 0 && renderedPages\.length > 0\)/);
    assert.match(source, /if \(scannedPages >= readPagesNeeded\(\)\) break;/);
    assert.doesNotMatch(source, /hasAllFields/);
});
