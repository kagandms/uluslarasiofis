import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { maskEmailForNotice, showReferenceNumberNotice } from '../src/public/referenceNumberNotice.js';

function createDocument(context) {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { pretendToBeVisual: true });
    context.after(() => dom.window.close());
    return dom.window.document;
}

test('maskEmailForNotice hides the local part and rejects invalid input', () => {
    assert.equal(maskEmailForNotice('student@example.com'), 's***@example.com');
    assert.equal(maskEmailForNotice('  a@b.co '), 'a***@b.co');
    assert.equal(maskEmailForNotice('not-an-email'), '');
    assert.equal(maskEmailForNotice(''), '');
    assert.equal(maskEmailForNotice(null), '');
});

test('notice shows the number, the masked e-mail and closes on confirm', (context) => {
    const document = createDocument(context);
    let closed = 0;
    const handle = showReferenceNumberNotice(document, {
        referenceNumber: 'ITU-ABCD-2345', email: 'student@example.com', locale: 'tr', onClose: () => { closed += 1; }
    });
    assert.ok(handle);
    const overlay = document.querySelector('[data-reference-notice]');
    assert.ok(overlay);
    assert.equal(overlay.querySelector('[role="dialog"]').getAttribute('aria-modal'), 'true');
    assert.equal(overlay.querySelector('[data-reference-notice-number]').textContent, 'ITU-ABCD-2345');
    assert.match(overlay.textContent, /s\*\*\*@example\.com/u);
    assert.doesNotMatch(overlay.textContent, /student@example\.com/u);
    assert.ok(overlay.querySelector('svg'), 'Topi mascot is rendered');
    overlay.querySelector('[data-reference-notice-confirm]').click();
    assert.equal(document.querySelector('[data-reference-notice]'), null);
    assert.equal(closed, 1);
    handle.close();
    assert.equal(closed, 1, 'closing twice calls onClose once');
});

test('notice omits the e-mail sentence when no e-mail is known and uses RTL for Arabic', (context) => {
    const document = createDocument(context);
    showReferenceNumberNotice(document, { referenceNumber: 'ITU-ABCD-2345', email: '', locale: 'ar' });
    const overlay = document.querySelector('[data-reference-notice]');
    assert.equal(overlay.dir, 'rtl');
    assert.equal(overlay.querySelectorAll('li').length, 2);
    assert.doesNotMatch(overlay.textContent, /\{email\}/u);
});

test('notice falls back to Turkish for unknown locales and does nothing without a number', (context) => {
    const document = createDocument(context);
    assert.equal(showReferenceNumberNotice(document, { referenceNumber: '', email: 'a@b.co' }), null);
    assert.equal(document.querySelector('[data-reference-notice]'), null);
    showReferenceNumberNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'xx' });
    assert.match(document.querySelector('[data-reference-notice]').textContent, /Başvuru numaranız oluşturuldu/u);
});

test('Escape closes the notice', (context) => {
    const document = createDocument(context);
    showReferenceNumberNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'en' });
    const overlay = document.querySelector('[data-reference-notice]');
    overlay.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.querySelector('[data-reference-notice]'), null);
});
