import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { applyDateInputMask, formatDateInput } from '../src/utils/date-input-mask.js';

function createInput(context, value = '') {
    const { window } = new JSDOM('<!doctype html><input id="date">');
    context.after(() => window.close());
    const input = window.document.getElementById('date');
    input.addEventListener('input', () => applyDateInputMask(input));
    input.value = value;
    input.focus();
    // Tarayıcıdaki gibi: seçili metnin yerine yazar, imleci ilerletir ve input olayını yayınlar.
    const replace = (start, end, text) => {
        const next = input.value.slice(0, start) + text + input.value.slice(end);
        input.value = next;
        input.setSelectionRange(start + text.length, start + text.length);
        input.dispatchEvent(new window.Event('input'));
    };
    const type = (text) => { for (const char of text) replace(input.selectionStart, input.selectionEnd, char); };
    const backspace = () => replace(Math.max(0, input.selectionStart - 1), input.selectionEnd, '');
    return { input, type, backspace };
}

for (const [name, start, end, typed, expected] of [
    ['gün', 0, 2, '18', '18.11.2025'],
    ['ay', 3, 5, '07', '05.07.2025'],
    ['yıl', 6, 10, '2026', '05.11.2026'],
    ['günün tek rakamı', 1, 2, '9', '09.11.2025']
]) {
    test(`seçilen ${name} değiştirilince diğer bölümler kaymaz`, (context) => {
        const { input, type } = createInput(context, '05.11.2025');
        input.setSelectionRange(start, end);
        type(typed);
        assert.equal(input.value, expected);
        assert.equal(input.selectionStart, start + typed.length, 'imleç yazılan yerde kalır');
    });
}

test('gün silinip yeniden yazılabilir', (context) => {
    const { input, type, backspace } = createInput(context, '05.11.2025');
    input.setSelectionRange(2, 2);
    backspace();
    backspace();
    assert.equal(input.value, '.11.2025');
    type('23');
    assert.equal(input.value, '23.11.2025');
});

test('seçmeden dolu bölüme yazılan rakam eskisinin yerine geçer', (context) => {
    const { input, type } = createInput(context, '05.11.2025');
    input.setSelectionRange(0, 0);
    type('18');
    assert.equal(input.value, '18.11.2025');
    type('9');
    assert.equal(input.value, '18.11.2025', 'fazla rakam yıla eklenmez');
});

test('baştan yazma, noktalar olmadan da eskisi gibi çalışır', (context) => {
    for (const typed of ['05112025', '05.11.2025', '05/11/2025', '051120259']) {
        const { input, type } = createInput(context);
        type(typed);
        assert.equal(input.value, '05.11.2025', typed);
    }
});

test('noktanın silinmesi tarihi bozmaz ve sondan silme çalışır', (context) => {
    const { input, backspace } = createInput(context, '05.11.2025');
    input.setSelectionRange(3, 3);
    backspace();
    assert.equal(input.value, '05.11.2025');
    assert.equal(input.selectionStart, 2);
    input.setSelectionRange(10, 10);
    for (let count = 0; count < 10; count += 1) backspace();
    assert.equal(input.value, '');
});

test('yapıştırılan YYYY-AA-GG ve bitişik tarih çevrilir', () => {
    assert.equal(formatDateInput('2025-11-05').value, '05.11.2025');
    assert.equal(formatDateInput('05112025').value, '05.11.2025');
});
