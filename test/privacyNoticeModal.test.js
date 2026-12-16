import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { acknowledgePrivacyNotice } from '../src/public/privacyNoticeModal.js';

const STORAGE_KEY = 'portal.privacy-notice.acknowledged';
const NOTICE_VERSION = 'topkapi-privacy-summary-v1';

test('acknowledgePrivacyNotice stores the current KVKK version so the home page does not prompt again', (context) => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://example.test/' });
    context.after(() => dom.window.close());
    assert.equal(dom.window.localStorage.getItem(STORAGE_KEY), null);
    acknowledgePrivacyNotice(dom.window);
    assert.equal(dom.window.localStorage.getItem(STORAGE_KEY), NOTICE_VERSION);
});

test('acknowledgePrivacyNotice never throws when browser storage is unavailable', () => {
    const blockedWindow = {
        get localStorage() { throw new Error('storage blocked'); }
    };
    assert.doesNotThrow(() => acknowledgePrivacyNotice(blockedWindow));
    assert.doesNotThrow(() => acknowledgePrivacyNotice(undefined));
});
