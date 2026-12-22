import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { initStaffAuth } from '../src/staff/auth.js';

const LOGIN_MARKUP = `<!doctype html><html><body>
  <div id="login-overlay"><form id="login-form"><input id="login-username" required><input id="login-password" required><input id="login-remember" type="checkbox"><button type="submit" id="btn-login-submit"></button><div id="login-error"></div></form></div>
  <main id="app-content"></main>
</body></html>`;

async function openLogin(context, { username = '', password = '' } = {}) {
    const dom = new JSDOM(LOGIN_MARKUP, { url: 'https://portal.test/yetkili/' });
    const { document } = dom.window;
    const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
    const logins = [];
    document.getElementById('login-username').value = username;
    document.getElementById('login-password').value = password;
    globalThis.window = dom.window;
    globalThis.document = document;
    globalThis.fetch = async (url) => {
        if (url.endsWith('/login')) logins.push(url);
        return new Response(null, { status: 401 });
    };
    context.after(() => {
        Object.assign(globalThis, saved);
        dom.window.close();
    });
    void initStaffAuth();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const pressEnterOnPage = (options = {}) => document.body.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }));
    return { document, logins, pressEnterOnPage };
}

test('login starts in the username box, or in the password box when the username is filled', async (context) => {
    const empty = await openLogin(context);
    assert.equal(empty.document.activeElement.id, 'login-username');
    const filled = await openLogin(context, { username: 'test' });
    assert.equal(filled.document.activeElement.id, 'login-password');
});

test('Enter with no focused field submits a filled login once and never an empty one', async (context) => {
    const filled = await openLogin(context, { username: 'test', password: 'sample' });
    filled.document.activeElement.blur();
    filled.pressEnterOnPage();
    filled.pressEnterOnPage();
    filled.pressEnterOnPage({ repeat: true });
    assert.equal(filled.logins.length, 1);

    const empty = await openLogin(context);
    empty.document.activeElement.blur();
    empty.pressEnterOnPage();
    assert.equal(empty.logins.length, 0);
});

test('Enter does not submit the login after the panel is open', async (context) => {
    const page = await openLogin(context, { username: 'test', password: 'sample' });
    page.document.activeElement.blur();
    page.document.getElementById('login-overlay').hidden = true;
    page.pressEnterOnPage();
    assert.equal(page.logins.length, 0);
});
