import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { HOME_TRANSITION_MESSAGES, STEP_WAIT_MESSAGES, scheduleStepWaitOverlay, showStepWaitOverlay } from '../src/public/stepWaitOverlay.js';

function createDocument(context) {
    const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { pretendToBeVisual: true });
    context.after(() => dom.window.close());
    return dom.window.document;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('quick work never shows the Topi wait overlay', async (context) => {
    const document = createDocument(context);
    const hide = scheduleStepWaitOverlay(document, 'tr', { delayMs: 30 });
    await wait(5);
    hide();
    await wait(50);
    assert.equal(document.querySelector('[data-step-wait-overlay]'), null);
});

test('slow work shows a centred Topi overlay with the localized message, removed when the work ends', async (context) => {
    const document = createDocument(context);
    const hide = scheduleStepWaitOverlay(document, 'ar', { delayMs: 10 });
    await wait(40);
    const overlay = document.querySelector('[data-step-wait-overlay]');
    assert.ok(overlay);
    assert.equal(overlay.dir, 'rtl');
    assert.equal(overlay.querySelector('[role="status"]').textContent, STEP_WAIT_MESSAGES.ar);
    assert.ok(overlay.querySelector('svg'));
    hide();
    assert.equal(document.querySelector('[data-step-wait-overlay]'), null);
});

test('all 5 languages have a wait message', () => {
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        assert.ok(STEP_WAIT_MESSAGES[locale], locale);
        assert.ok(HOME_TRANSITION_MESSAGES[locale], locale);
    }
});

test('showStepWaitOverlay renders the home transition overlay immediately and removes it', (context) => {
    const document = createDocument(context);
    const hide = showStepWaitOverlay(document, 'en', { message: HOME_TRANSITION_MESSAGES.en, state: 'hello' });
    const overlay = document.querySelector('[data-step-wait-overlay="true"]');
    assert.ok(overlay);
    assert.equal(overlay.dir, 'ltr');
    assert.equal(overlay.querySelector('.step-wait-card [role="status"]').textContent, 'Returning to the home page…');
    assert.ok(overlay.querySelector('svg'), 'Topi is rendered');
    hide();
    assert.equal(document.querySelector('[data-step-wait-overlay]'), null);
});
