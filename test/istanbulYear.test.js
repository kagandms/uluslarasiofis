import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { acceptedRegistrationYears, currentIstanbulYear } from '../src/shared/istanbulYear.js';
import { populateTebligatYearOptions } from '../src/ui/tebligatSearch.js';

test('Istanbul year turns at Turkish midnight, not UTC midnight', () => {
    assert.equal(currentIstanbulYear(new Date('2026-12-31T20:59:59Z')), 2026);
    assert.equal(currentIstanbulYear(new Date('2026-12-31T21:00:00Z')), 2027);
});

test('accepted registration years grow from 2026 to the current year', () => {
    assert.deepEqual(acceptedRegistrationYears(new Date('2026-06-01T00:00:00Z')), [2026]);
    assert.deepEqual(acceptedRegistrationYears(new Date('2027-06-01T00:00:00Z')), [2026, 2027]);
});

test('Tebliğ year list starts at the current year, newest first and selected', () => {
    const dom = new JSDOM('<select id="y"><option value="2026" selected>2026</option></select>');
    try {
        const select = dom.window.document.getElementById('y');
        populateTebligatYearOptions(select, new Date('2027-01-02T09:00:00+03:00'));
        assert.deepEqual([...select.options].map((option) => option.value), ['2027', '2026', '2025', '2024']);
        assert.equal(select.value, '2027');
        populateTebligatYearOptions(select, new Date('2026-12-08T09:00:00+03:00'));
        assert.deepEqual([...select.options].map((option) => option.value), ['2026', '2025', '2024']);
    } finally {
        dom.window.close();
    }
});
