import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { maskEmailForNotice, showReferenceNumberNotice, showSubmissionSuccessNotice } from '../src/public/referenceNumberNotice.js';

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

test('submission notice renders in all five locales with RTL only for Arabic', (context) => {
    const titles = new Set();
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        const document = createDocument(context);
        const handle = showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale });
        assert.ok(handle, locale);
        const overlay = document.querySelector('[data-submission-notice="true"]');
        assert.equal(document.querySelector('[data-reference-notice]'), null);
        assert.equal(overlay.dir, locale === 'ar' ? 'rtl' : 'ltr');
        assert.equal(overlay.querySelector('[role="dialog"]').getAttribute('aria-modal'), 'true');
        const number = overlay.querySelector('[data-submission-notice-number="true"]');
        assert.equal(number.textContent, 'ITU-ABCD-2345');
        assert.equal(number.dir, 'ltr');
        assert.equal(overlay.querySelectorAll('li').length, 3);
        assert.ok(overlay.querySelector('svg'), 'Topi mascot is rendered');
        assert.equal(document.activeElement, overlay.querySelector('[data-submission-notice-rate="true"]'));
        titles.add(overlay.querySelector('h2').textContent);
    }
    assert.equal(titles.size, 5, 'each locale has its own title');
});

test('submission notice falls back to Turkish and returns null without a number', (context) => {
    const document = createDocument(context);
    assert.equal(showSubmissionSuccessNotice(document, { referenceNumber: '' }), null);
    assert.equal(showSubmissionSuccessNotice(null, { referenceNumber: 'ITU-X' }), null);
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'xx' });
    assert.match(document.querySelector('[data-submission-notice]').textContent, /Başvurunuz başarıyla tamamlandı!/u);
});

test('submission notice copy button writes the number to the clipboard', async (context) => {
    const document = createDocument(context);
    const written = [];
    Object.defineProperty(document.defaultView.navigator, 'clipboard', {
        value: { writeText: async (text) => { written.push(text); } }, configurable: true
    });
    showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'en' });
    document.querySelector('[data-submission-notice-copy="true"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(written, ['ITU-ABCD-2345']);
    assert.equal(document.querySelector('[data-submission-notice-copy="true"]').textContent, 'Copied');
});

test('submission notice rate calls onGoToRating and close calls onClose, each once', (context) => {
    const document = createDocument(context);
    const calls = [];
    const options = {
        referenceNumber: 'ITU-ABCD-2345', locale: 'tr',
        onGoToRating: () => calls.push('rate'), onClose: () => calls.push('close')
    };
    const rateHandle = showSubmissionSuccessNotice(document, options);
    document.querySelector('[data-submission-notice-rate="true"]').click();
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    rateHandle.close();
    assert.deepEqual(calls, ['rate']);

    showSubmissionSuccessNotice(document, options);
    document.querySelector('[data-submission-notice-close="true"]').click();
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    assert.deepEqual(calls, ['rate', 'close']);
});

test('Escape closes the submission notice and calls onClose', (context) => {
    const document = createDocument(context);
    let closed = 0;
    showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'ru', onClose: () => { closed += 1; } });
    document.querySelector('[data-submission-notice]')
        .dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    assert.equal(closed, 1);
});

test('Escape closes the notice', (context) => {
    const document = createDocument(context);
    showReferenceNumberNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'en' });
    const overlay = document.querySelector('[data-reference-notice]');
    overlay.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.querySelector('[data-reference-notice]'), null);
});
