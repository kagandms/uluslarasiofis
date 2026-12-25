import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { clearLegacyCoverStorage } from '../src/staff/legacyCoverStorage.js';

test('legacy cover records are removed while the theme and unrelated keys stay', () => {
    const dom = new JSDOM('', { url: 'https://portal.test/yetkili/' });
    const { localStorage } = dom.window;
    for (const key of ['ikamet-history', 'ikamet-history-trash', 'ikamet_draft']) localStorage.setItem(key, '[]');
    localStorage.setItem('theme', 'dark');
    localStorage.setItem('unrelated-key', 'kept');

    clearLegacyCoverStorage(dom.window);
    clearLegacyCoverStorage(dom.window);

    assert.deepEqual(Object.keys(localStorage).sort(), ['theme', 'unrelated-key']);
    assert.equal(localStorage.getItem('theme'), 'dark');
    assert.equal(localStorage.getItem('unrelated-key'), 'kept');
    dom.window.close();
});

test('failing or blocked storage never throws', () => {
    assert.doesNotThrow(() => clearLegacyCoverStorage({ localStorage: { removeItem() { throw new Error('storage failure'); } } }));
    assert.doesNotThrow(() => clearLegacyCoverStorage({ get localStorage() { throw new Error('storage blocked'); } }));
});

test('the staff page runs the cleanup at module start', async () => {
    const source = await readFile(new URL('../src/staff/main.js', import.meta.url), 'utf8');

    assert.match(source, /^clearLegacyCoverStorage\(window\);$/m);
});
