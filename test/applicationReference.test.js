import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { attachReferenceFormatting, formatApplicationReferenceInput, parseApplicationReference } from '../src/shared/applicationReference.js';

const now = new Date('2026-12-23T09:00:00Z');

function typeInto(text) {
    const steps = [];
    let value = '';
    for (const character of text) {
        value = formatApplicationReferenceInput(value + character, { now });
        steps.push(value);
    }
    return steps;
}

test('a code is recognised by its length, however it was typed', () => {
    for (const typed of ['ITU-26-7K9M4X2', 'itu267k9m4x2', ' İTU 26 7K9M4X2 ', 'ITU-267K-9M4X2']) {
        assert.deepEqual(parseApplicationReference(typed), { kind: 'dated', reference: 'ITU-26-7K9M4X2' }, typed);
    }
    // Real legacy codes can start like a year.
    for (const typed of ['ITU-26AB-CDEF', 'ITU-26-ABCDEF', 'ıtu26abcdef']) {
        assert.deepEqual(parseApplicationReference(typed), { kind: 'legacy', reference: 'ITU-26AB-CDEF' }, typed);
    }
    for (const typed of ['ITU-7K9M-4X2PX', 'ITU-0000-1111', 'ITU-7K9M', 'K9M4X2PQ', '', null]) {
        assert.equal(parseApplicationReference(typed), null, String(typed));
    }
    assert.equal(parseApplicationReference('ITU-31-7K9M4X2').reference, 'ITU-31-7K9M4X2', '0 and 1 are allowed in the year');
});

test('dashes appear while typing both shapes', () => {
    assert.deepEqual(typeInto('itu267k9'), ['i', 'it', 'ITU-', 'ITU-2', 'ITU-26-', 'ITU-26-7', 'ITU-26-7K', 'ITU-26-7K9']);
    assert.equal(typeInto('itu267k9m4x2').at(-1), 'ITU-26-7K9M4X2');
    assert.equal(typeInto('ITU-26-7K9M4X2').at(-1), 'ITU-26-7K9M4X2', 'typing the dashes too changes nothing');
    assert.equal(typeInto('itu7k9m4x2p').at(-1), 'ITU-7K9M-4X2P');
    assert.equal(typeInto('ITU-26AB-CDEF').at(-1), 'ITU-26AB-CDEF', 'a typed dash settles a year-like legacy code');
});

test('a year-like legacy code is corrected once it is complete', () => {
    assert.equal(typeInto('itu26abcdef').at(-1), 'ITU-26-ABCDEF');
    assert.equal(formatApplicationReferenceInput('ITU-26-ABCDEF', { isComplete: true, now }), 'ITU-26AB-CDEF');
    assert.equal(formatApplicationReferenceInput('ITU-26AB-CDEF', { now }), 'ITU-26AB-CDEF', 'pasted code stays as it is');
});

test('other text is left alone and Backspace can pass a dash', () => {
    for (const text of ['Ali Veli', '26221303', 'IT', 'P1234567', '']) assert.equal(formatApplicationReferenceInput(text, { now }), text);
    assert.equal(formatApplicationReferenceInput('ITU-26', { isDeleting: true, now }), 'ITU-26');
    assert.equal(formatApplicationReferenceInput('ITU', { isDeleting: true, now }), 'ITU');
});

test('the caret stays with the edited character', () => {
    const dom = new JSDOM('<input id="code">');
    const { document, InputEvent } = dom.window;
    const input = document.getElementById('code');
    attachReferenceFormatting(input);
    input.focus();
    input.value = 'ITU-26-7KZ9M4X';
    input.setSelectionRange(10, 10);
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    assert.equal(input.selectionStart, 10);
    input.value = 'ITU267K9M4X2';
    input.setSelectionRange(6, 6);
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
    assert.equal(input.value, 'ITU-26-7K9M4X2');
    assert.equal(input.value.slice(0, input.selectionStart).replaceAll('-', ''), 'ITU267');
    input.value = 'ITU-26-ABCDEF';
    input.dispatchEvent(new dom.window.FocusEvent('blur'));
    assert.equal(input.value, 'ITU-26AB-CDEF');
    dom.window.close();
});
