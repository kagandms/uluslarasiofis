import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { RESIDENCE_FORM_PREFILL_MESSAGES } from '../src/public/i18n/residence-form-prefill-messages.js';
import { openPhotoCrop, renderPhotoCrop } from '../src/public/photoCropDialog.js';
import { waitFor } from './helpers/wait-for.js';

const TR = RESIDENCE_FORM_PREFILL_MESSAGES.tr;
const round = ({ turns, corners }) => ({ turns, corners: corners.map((corner) => corner.map((value) => Math.round(value * 1000) / 1000)) });

/** `paintGray` fills the small grey copy in which the page is searched; plain grey shows no page. */
function createBrowser(context, { width = 3000, height = 4000, isBroken = false, paintGray = () => 128 } = {}) {
    const dom = new JSDOM('<!doctype html><button id="opener"></button>', { url: 'https://portal.test/basvuru/' });
    context.after(() => dom.window.close());
    const { window } = dom;
    const browser = { window, document: window.document, draws: [], bitmaps: [], canvases: [], canSave: true };
    const previous = globalThis.createImageBitmap;
    context.after(() => { globalThis.createImageBitmap = previous; });
    globalThis.createImageBitmap = async () => {
        if (isBroken) throw new Error('broken');
        const bitmap = { width, height, isClosed: false, close() { this.isClosed = true; } };
        browser.bitmaps.push(bitmap);
        return bitmap;
    };
    window.HTMLImageElement.prototype.decode = async () => { throw new Error('broken'); };
    window.URL.createObjectURL = () => 'blob:x';
    window.URL.revokeObjectURL = () => {};
    window.HTMLCanvasElement.prototype.getContext = function getContext() {
        const create = (across, down) => ({ width: across, height: down, data: new Uint8ClampedArray(across * down * 4) });
        return { fillRect() {}, translate() {}, rotate() {}, putImageData() {}, createImageData: create,
            drawImage: (image, ...numbers) => browser.draws.push(numbers.map((value) => Math.round(value) + 0)),
            getImageData(left, top, across, down) {
                const picture = create(across, down);
                for (let i = 0; i < across * down; i += 1) picture.data.fill(paintGray((i % across) / across, Math.floor(i / across) / down), i * 4, i * 4 + 4);
                return picture;
            } };
    };
    window.HTMLCanvasElement.prototype.toBlob = function toBlob(done, type) {
        browser.canvases.push([this.width, this.height]);
        done(browser.canSave ? new window.Blob(['kirpik'], { type }) : null);
    };
    browser.file = new window.File(['x'], 'IMG_1.png', { type: 'image/png' });
    browser.open = async (options = {}) => {
        const screen = openPhotoCrop(window.document, { locale: 'tr', page: 2, file: browser.file, ...options });
        const dialog = window.document.querySelector('.photo-crop');
        const find = (text) => [...dialog.querySelectorAll('button')].find((button) => button.textContent === text);
        const answer = { value: undefined };
        void screen.result.then((value) => { answer.value = value; });
        if (!isBroken) await waitFor('the photo', () => !find(TR.cropApply).disabled);
        const press = (corner, key, init = {}) => dialog.querySelector(`[data-corner="${corner}"]`)
            .dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
        return { screen, dialog, find, press, answer, status: () => dialog.querySelector('[role="status"]').textContent };
    };
    return browser;
}

test('only the chosen part of the original is taken, in full size and turned', async (context) => {
    const browser = createBrowser(context);
    const cropped = await renderPhotoCrop(browser.file, { turns: 1, corners: [[0.25, 0], [0.75, 0], [0.75, 1], [0.25, 1]] }, browser.document);
    assert.deepEqual([cropped.name, cropped.type], ['IMG_1.jpg', 'image/jpeg']);
    // Turned once clockwise the photo is 4000x3000; its middle half is the middle 2000 rows of the original.
    assert.deepEqual(browser.draws, [[0, -999, 3000, 4000]]);
    assert.deepEqual(browser.canvases, [[1653, 2480]]);
    assert.equal(browser.bitmaps[0].isClosed, true);
});

test('the corners of a page that stands out are suggested once, and one tap takes them', async (context) => {
    const isPage = (x, y) => x > 0.15 && x < 0.85 && y > 0.1 && y < 0.88;
    const browser = createBrowser(context, { paintGray: (x, y) => (isPage(x, y) ? 210 : 80) });
    const first = await browser.open();
    assert.equal(first.status(), TR.cropSuggested);
    first.find(TR.cropApply).click();
    await waitFor('the answer', () => first.answer.value);
    const { crop } = first.answer.value;
    [[0.15, 0.1], [0.85, 0.1], [0.85, 0.88], [0.15, 0.88]].forEach((corner, index) => corner
        .forEach((value, axis) => assert.ok(Math.abs(crop.corners[index][axis] - value) < 0.02, JSON.stringify(crop))));
    const second = await browser.open({ crop });
    assert.equal(second.status(), '', 'the choice of the student is not replaced');
    second.find(TR.cropReset).click();
    second.find(TR.cropApply).click();
    await waitFor('the original', () => second.answer.value);
    assert.deepEqual(second.answer.value, { file: browser.file, crop: null });
});

test('crop with the keyboard, reset to the original, cancel without a change', async (context) => {
    const browser = createBrowser(context);
    const first = await browser.open();
    assert.equal(first.dialog.querySelector('h3').textContent, '2. sayfayı düzelt');
    assert.equal(first.status(), '', 'no page stands out');
    assert.equal(first.find(TR.cropReset).disabled, true);
    first.press('cropTopLeft', 'ArrowRight', { shiftKey: true });
    first.press('cropTopLeft', 'ArrowDown');
    assert.equal(first.status(), 'Seçilen alan: genişlik %100, yükseklik %100');
    first.find(TR.cropApply).click();
    await waitFor('the answer', () => first.answer.value);
    const { file, crop } = first.answer.value;
    assert.notEqual(file, browser.file);
    assert.deepEqual(round(crop), { turns: 0, corners: [[0.1, 0.02], [1, 0], [1, 1], [0, 1]] });
    assert.equal(browser.document.querySelector('.photo-crop'), null);
    assert.ok(browser.bitmaps.every((bitmap) => bitmap.isClosed), 'nothing stays in memory');

    const second = await browser.open({ crop });
    second.find(TR.cropReset).click();
    second.find(TR.cropApply).click();
    await waitFor('the original', () => second.answer.value);
    assert.deepEqual(second.answer.value, { file: browser.file, crop: null });

    const third = await browser.open({ crop });
    third.find(TR.cropApply).click();
    await waitFor('no change', () => third.answer.value === null);
    const fourth = await browser.open();
    fourth.find(TR.cropRotate).click();
    fourth.find(TR.cropCancel).click();
    await waitFor('no change', () => fourth.answer.value === null);
    assert.equal(browser.canvases.length, 1);
});

test('the back button and Escape close only the crop screen', async (context) => {
    const browser = createBrowser(context);
    const { history } = browser.window;
    const before = history.length;
    const first = await browser.open();
    assert.equal(history.length, before + 1);
    history.back();
    await waitFor('back', () => first.answer.value === null);
    assert.equal(browser.document.querySelector('.photo-crop'), null);
    const second = await browser.open();
    let pops = 0;
    browser.window.addEventListener('popstate', () => { pops += 1; });
    second.dialog.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    await waitFor('Escape', () => second.answer.value === null && pops === 1);
    assert.equal(browser.window.location.pathname, '/basvuru/');
});

test('a photo that cannot be opened or saved keeps the way out', async (context) => {
    const broken = await createBrowser(context, { isBroken: true }).open();
    await waitFor('the message', () => broken.status() === TR.cropFailed);
    assert.equal(broken.find(TR.cropApply).disabled, true);
    broken.find(TR.cropCancel).click();
    await waitFor('the end', () => broken.answer.value === null);

    const browser = createBrowser(context);
    browser.canSave = false;
    const screen = await browser.open();
    screen.find(TR.cropRotate).click();
    screen.find(TR.cropApply).click();
    await waitFor('the message', () => screen.status() === TR.cropFailed);
    assert.equal(screen.find(TR.cropApply).disabled, false);
    screen.screen.close();
});

test('Arabic runs from right to left, the picture does not', (context) => {
    const browser = createBrowser(context);
    const screen = openPhotoCrop(browser.document, { locale: 'ar', page: 1, file: browser.file });
    const dialog = browser.document.querySelector('.photo-crop');
    assert.deepEqual([dialog.lang, dialog.dir, dialog.querySelector('.photo-crop-stage').dir], ['ar', 'rtl', 'ltr']);
    screen.close();
});
