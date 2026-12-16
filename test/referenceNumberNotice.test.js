import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createApplicationRatingSection } from '../src/public/applicationRating.js';
import {
    createSubmissionSuccessCard, maskEmailForNotice, showReferenceNumberNotice, showSubmissionSuccessNotice
} from '../src/public/referenceNumberNotice.js';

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
    const badges = new Set();
    const nextSets = new Set();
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
        assert.ok(overlay.querySelector('.submission-notice-card'));
        assert.ok(overlay.querySelector('.submission-notice-hero svg'), 'Topi mascot is rendered');
        const badge = overlay.querySelector('.submission-notice-badge');
        assert.ok(badge.querySelector('svg'), 'badge has a check icon');
        assert.ok(badge.textContent.trim().length > 0);
        assert.ok(overlay.querySelector('.submission-notice-lead').textContent.length > 0);
        assert.equal(overlay.querySelector('.submission-notice-reminder'), null);
        const nextItems = [...overlay.querySelectorAll('.submission-notice-next li')].map((item) => item.textContent);
        assert.equal(nextItems.length, 2, `${locale} has two reassurance items`);
        assert.ok(nextItems.every((text) => text.length > 20), locale);
        nextSets.add(nextItems.join('|'));
        const trackSection = { tr: 'Başvurumu Sorgula', en: 'Track My Application', ru: 'Проверить заявку', tk: 'Arzamy Barla', ar: 'الاستعلام عن طلبي' }[locale];
        assert.ok(nextItems[1].includes(trackSection), `${locale} names the status-check section`);
        if (locale === 'tr') {
            assert.match(nextItems[0], /evraklarınız sizde kalır/u);
            assert.match(nextItems[1], /haftada birkaç kez/u);
            assert.equal(overlay.querySelector('[data-submission-notice-close="true"]').textContent, 'Ana sayfaya dön');
        }
        assert.ok(overlay.querySelector('.submission-notice-code-row [data-submission-notice-copy="true"]'));
        assert.equal(overlay.querySelector('[data-submission-notice-rate="true"]'), null);
        assert.equal(document.activeElement, overlay.querySelector('[data-submission-notice-close="true"]'));
        titles.add(overlay.querySelector('h2').textContent);
        badges.add(badge.textContent.trim());
    }
    assert.equal(titles.size, 5, 'each locale has its own title');
    assert.equal(badges.size, 5, 'each locale has its own badge');
    assert.equal(nextSets.size, 5, 'each locale has its own reassurance copy');
});

test('submission notice injects gentle entrance animations with a reduced-motion guard', (context) => {
    const document = createDocument(context);
    showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'tr' });
    const css = document.getElementById('reference-number-notice-styles').textContent;
    assert.match(css, /backdrop-filter:blur\(4px\)/u);
    assert.match(css, /animation:referenceNoticeOverlayIn 340ms cubic-bezier\(\.22,1,\.36,1\) both/u);
    assert.match(css, /@keyframes referenceNoticeOverlayIn\{from\{opacity:0;background:rgba\(36,27,34,0\)\}to\{opacity:1;background:rgba\(36,27,34,\.48\)\}\}/u);
    assert.match(css, /animation:referenceNoticeCardIn 420ms cubic-bezier\(\.22,1,\.36,1\) 90ms both/u);
    assert.match(css, /@keyframes referenceNoticeCardIn\{from\{opacity:0;transform:translateY\(16px\) scale\(\.975\)\}to\{opacity:1;transform:translateY\(0\) scale\(1\)\}\}/u);
    assert.match(css, /animation:submissionBadgeIn 360ms cubic-bezier\(\.22,1,\.36,1\) 200ms both/u);
    assert.match(css, /@keyframes submissionBadgeIn\{from\{opacity:0;transform:translateY\(4px\) scale\(\.96\)\}to\{opacity:1;transform:none\}\}/u);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\s*\.reference-notice-overlay,\.reference-notice-card,\.submission-notice-badge,\.submission-notice-thanks\{animation:none !important\}/u);
    assert.match(css, /animation:submissionThanksIn 320ms cubic-bezier\(\.22,1,\.36,1\) both/u);
    assert.match(css, /\.submission-notice-thanks\{[^}]*background:linear-gradient\(135deg,#f0fdf4 0%,#fffbf8 100%\);border:1px solid #bbf7d0;border-radius:\.75rem/u);
    assert.match(css, /\.submission-notice-next\{[^}]*font-size:\.82rem;line-height:1\.38;padding:\.55rem \.75rem;/u);
});

test('submission notice embeds the rating section and saves a rating inside the modal', async (context) => {
    const document = createDocument(context);
    const saved = [];
    const api = {
        saveCurrentApplicationRating: async (input) => {
            saved.push(input);
            return { rating: { rating: input.rating, feedback: input.feedback, updated_at: '2026-09-30T10:05:00.000Z' } };
        }
    };
    let syncs = 0;
    const ratingSection = createApplicationRatingSection(document, api, { compact: true, onSaved: () => { syncs += 1; } });
    assert.ok(ratingSection.classList.contains('is-compact'));
    assert.equal(ratingSection.querySelector('textarea').rows, 2);
    showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'en', ratingSection });
    const overlay = document.querySelector('[data-submission-notice="true"]');
    assert.ok(overlay.querySelector('.submission-notice-rating .application-rating.is-compact'));
    overlay.querySelector('[data-half="9"]').click();
    overlay.querySelector('textarea').value = 'Very clear';
    overlay.querySelector('.rating-submit').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(saved, [{ rating: 4.5, feedback: 'Very clear' }]);
    assert.equal(syncs, 1);
    assert.ok(document.querySelector('[data-submission-notice="true"]'), 'modal stays open after saving');
});

test('showRatingThankYou swaps the rating form for a Topi thank-you card and can toggle back', (context) => {
    const document = createDocument(context);
    const ratingSection = createApplicationRatingSection(document, { saveCurrentApplicationRating: async () => ({}) }, { compact: true });
    const handle = showSubmissionSuccessNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'tr', ratingSection });
    assert.equal(typeof handle.showRatingThankYou, 'function');
    const overlay = document.querySelector('[data-submission-notice="true"]');
    assert.equal(overlay.querySelector('[data-submission-notice-thanks="true"]'), null);
    handle.showRatingThankYou();
    const thanks = overlay.querySelector('.submission-notice-rating [data-submission-notice-thanks="true"]');
    assert.ok(thanks);
    assert.equal(thanks.getAttribute('role'), 'status');
    assert.equal(thanks.getAttribute('aria-live'), 'polite');
    assert.ok(thanks.querySelector('svg'), 'Topi is rendered');
    assert.match(thanks.textContent, /Değerlendirmeniz için teşekkürler!/u);
    assert.match(thanks.textContent, /dikkate alınacaktır/u);
    assert.equal(ratingSection.hidden, true);
    handle.showRatingThankYou();
    assert.equal(overlay.querySelectorAll('[data-submission-notice-thanks="true"]').length, 1);
    thanks.querySelector('[data-submission-notice-edit-rating="true"]').click();
    assert.equal(thanks.hidden, true);
    assert.equal(ratingSection.hidden, false);
    handle.showRatingThankYou();
    assert.equal(thanks.hidden, false);
    assert.equal(ratingSection.hidden, true);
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

test('Escape closes the submission notice and calls onClose without going home', (context) => {
    const document = createDocument(context);
    let closed = 0;
    let home = 0;
    showSubmissionSuccessNotice(document, {
        referenceNumber: 'ITU-ABCD-2345', locale: 'ru', onClose: () => { closed += 1; }, onGoHome: () => { home += 1; }
    });
    document.querySelector('[data-submission-notice]')
        .dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    assert.equal(closed, 1);
    assert.equal(home, 0);
});

test('submission notice footer button closes and goes home; pdfControl is mounted under the code row', (context) => {
    const document = createDocument(context);
    let home = 0;
    const pdfControl = document.createElement('div');
    pdfControl.className = 'application-pdf-download-control';
    pdfControl.innerHTML = '<button type="button" data-action="download-application-pdf">PDF</button>';
    showSubmissionSuccessNotice(document, {
        referenceNumber: 'ITU-ABCD-2345', locale: 'tr', pdfControl, onGoHome: () => { home += 1; }
    });
    const overlay = document.querySelector('[data-submission-notice]');
    const slot = overlay.querySelector('.submission-notice-pdf');
    assert.ok(slot.contains(pdfControl));
    assert.equal(slot.previousElementSibling.className, 'submission-notice-code-row');
    const css = document.getElementById('reference-number-notice-styles').textContent;
    assert.match(css, /\.submission-notice-pdf \.application-pdf-required-note\{display:none\}/u);
    assert.match(css, /\.application-rating-intro\{display:none\}/u);
    overlay.querySelector('[data-submission-notice-close="true"]').click();
    assert.equal(document.querySelector('[data-submission-notice]'), null);
    assert.equal(home, 1);
});

test('inline completion card renders on the page with student number, track link, callout and home button', (context) => {
    const document = createDocument(context);
    let home = 0;
    const callout = document.createElement('p');
    callout.className = 'submission-notification-callout';
    callout.textContent = 'note';
    const { card, closeButton } = createSubmissionSuccessCard(document, {
        referenceNumber: 'ITU-ABCD-2345', studentNumber: 'STU-1', locale: 'tr', inline: true,
        notificationCallout: callout, trackingHref: '/basvurum/', trackingLabel: 'Başvurumu takip et',
        onGoHome: () => { home += 1; }
    });
    document.body.append(card);
    assert.equal(document.querySelector('.reference-notice-overlay'), null);
    assert.equal(card.dataset.submissionNotice, 'true');
    assert.equal(card.getAttribute('role'), 'status');
    assert.equal(card.tabIndex, -1);
    assert.ok(card.classList.contains('is-inline'));
    assert.equal(card.querySelector('[data-submission-notice-number="true"]').textContent, 'ITU-ABCD-2345');
    assert.equal(card.querySelector('[data-submission-notice-student="true"]').textContent, 'Öğrenci no: STU-1');
    assert.match(card.querySelector('.submission-notice-next').textContent, /«Başvurumu Sorgula»/u);
    assert.ok(card.querySelector('.submission-notice-body').contains(callout));
    const footer = card.querySelector('.submission-notice-footer');
    const track = footer.querySelector('a.submission-notice-track-link');
    assert.equal(track.getAttribute('href'), '/basvurum/');
    assert.equal(track.textContent, 'Başvurumu takip et');
    assert.equal(footer.firstElementChild, track);
    assert.equal(footer.lastElementChild, closeButton);
    closeButton.click();
    assert.equal(home, 1);
    assert.ok(document.body.contains(card), 'inline card is not removed on home');
    const css = document.getElementById('reference-number-notice-styles').textContent;
    assert.match(css, /\.is-inline \.submission-notice-body\{overflow:visible\}/u);
});

test('inline completion card omits the code row without a number and the track link in modal mode', (context) => {
    const document = createDocument(context);
    const inlineCard = createSubmissionSuccessCard(document, { inline: true, locale: 'en' }).card;
    assert.equal(inlineCard.querySelector('.submission-notice-code-row'), null);
    assert.equal(inlineCard.querySelector('.submission-notice-track-link'), null);
    const modalCard = createSubmissionSuccessCard(document, {
        referenceNumber: 'ITU-ABCD-2345', trackingHref: '/basvurum/', trackingLabel: 'Track'
    }).card;
    assert.equal(modalCard.querySelector('.submission-notice-track-link'), null);
    assert.equal(modalCard.getAttribute('role'), 'dialog');
});

test('inline completion card thank-you swap works without a popup', (context) => {
    const document = createDocument(context);
    const ratingSection = document.createElement('section');
    ratingSection.className = 'application-rating';
    const { card, showRatingThankYou } = createSubmissionSuccessCard(document, {
        referenceNumber: 'ITU-ABCD-2345', inline: true, ratingSection
    });
    showRatingThankYou();
    assert.equal(ratingSection.hidden, true);
    assert.match(card.querySelector('[data-submission-notice-thanks="true"]').textContent, /Değerlendirmeniz için teşekkürler!/u);
    card.querySelector('[data-submission-notice-edit-rating="true"]').click();
    assert.equal(ratingSection.hidden, false);
});

test('Escape closes the notice', (context) => {
    const document = createDocument(context);
    showReferenceNumberNotice(document, { referenceNumber: 'ITU-ABCD-2345', locale: 'en' });
    const overlay = document.querySelector('[data-reference-notice]');
    overlay.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(document.querySelector('[data-reference-notice]'), null);
});
