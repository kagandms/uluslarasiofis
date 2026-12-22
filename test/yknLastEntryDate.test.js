import assert from 'node:assert/strict';
import test from 'node:test';
import { parseLastEntryDate } from '../src/utils/ykn-last-entry-date.js';

const NOW = new Date(2026, 11, 22, 9, 30);

test('son giriş tarihi gerçek bir geçmiş gün ya da bugün olmalıdır', () => {
    assert.deepEqual(parseLastEntryDate(' 05.11.2026 ', NOW), { iso: '2026-11-05', error: '' });
    assert.equal(parseLastEntryDate('22.12.2026', NOW).iso, '2026-12-22');
    assert.equal(parseLastEntryDate('29.02.2024', NOW).iso, '2024-02-29');
});

test('boş, geçersiz ve ileri tarih reddedilir; yerine tarih önerilmez', () => {
    for (const text of ['', '   ', undefined, null, '29.02.2025', '31.04.2026', '5.11.2026', '05.11.26', '2026-11-05', '00.01.2026', '01.01.0026', '23.12.2026']) {
        const result = parseLastEntryDate(text, NOW);
        assert.equal(result.iso, '', String(text));
        assert.notEqual(result.error, '', String(text));
    }
});
