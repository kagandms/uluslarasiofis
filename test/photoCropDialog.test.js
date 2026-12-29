import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { RESIDENCE_FORM_PREFILL_MESSAGES } from '../src/public/i18n/residence-form-prefill-messages.js';
import { moveCropCorner, openPhotoCrop, renderPhotoCrop, turnCrop, WHOLE_PHOTO } from '../src/public/photoCropDialog.js';
import { waitFor } from './helpers/wait-for.js';

const TR = RESIDENCE_FORM_PREFILL_MESSAGES.tr;
const TOP_LEFT = { isLeft: true, isTop: true };
const BOTTOM_RIGHT = { isLeft: false, isTop: false };
const PHOTO = { width: 3000, height: 4000 };
const round = (crop) => Object.fromEntries(Object.entries(crop).map(([key, value]) => [key, Math.round(value * 1000) / 1000]));

test('a corner moves alone, stays on the photo and cannot make the part too small or a strip', () => {
    assert.deepEqual(round(moveCropCorner(WHOLE_PHOTO, TOP_LEFT, { x: 0.1, y: 0.2 }, PHOTO)), { turns: 0, x: 0.1, y: 0.2, width: 0.9, height: 0.8 });
    assert.deepEqual(round(moveCropCorner(WHOLE_PHOTO, TOP_LEFT, { x: -3, y: -3 }, PHOTO)), WHOLE_PHOTO);
    assert.deepEqual(round(moveCropCorner(WHOLE_PHOTO, BOTTOM_RIGHT, { x: -1, y: -1 }, PHOTO)), { turns: 0, x: 0, y: 0, width: 0.3, height: 0.3 });
    // 600 px of a small photo are more than 30%.
    assert.deepEqual(round(moveCropCorner(WHOLE_PHOTO, BOTTOM_RIGHT, { x: 0, y: 0 }, { width: 1000, height: 1200 })), { turns: 0, x: 0, y: 0, width: 0.6, height: 0.5 });
    for (const size of [PHOTO, { width: 900, height: 2000 }, { width: 4000, height: 1800 }, { width: 500, height: 700 }]) {
        let crop = WHOLE_PHOTO;
        for (let step = 0; step < 400; step += 1) {
            const corner = { isLeft: step % 2 === 0, isTop: step % 3 === 0 };
            crop = moveCropCorner(crop, corner, { x: (step * 0.37) % 1.4 - 0.2, y: (step * 0.61) % 1.4 - 0.2 }, size);
            const [width, height] = [crop.width * size.width, crop.height * size.height];
            assert.ok(crop.x > -1e-9 && crop.y > -1e-9 && crop.x + crop.width < 1 + 1e-9 && crop.y + crop.height < 1 + 1e-9, JSON.stringify(crop));
            assert.ok(Math.max(width / height, height / width) < 3.001, `${width}x${height}`);
            assert.ok(Math.min(width, height) > Math.min(600, size.width, size.height) - 1, `${width}x${height}`);
        }
    }
});

test('four quarter turns lead back to the same part', () => {
    const crop = { turns: 0, x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
    const turned = turnCrop(crop);
    assert.deepEqual(round(turned), { turns: 1, x: 0.2, y: 0.1, width: 0.6, height: 0.5 });
    assert.deepEqual(round(turnCrop(turnCrop(turnCrop(turned)))), crop);
});

function createBrowser(context, { width = 3000, height = 4000, isBroken = false } = {}) {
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
        return { fillRect() {}, translate() {}, setTransform() {}, rotate: (angle) => { browser.angle = angle; },
            drawImage: (image, ...numbers) => browser.draws.push(numbers.map(Math.round)) };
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

test('the chosen part is cut from the original in full size and turned', async (context) => {
    const browser = createBrowser(context);
    const cropped = await renderPhotoCrop(browser.file, { turns: 1, x: 0.25, y: 0, width: 0.5, height: 1 }, browser.document);
    assert.deepEqual([cropped.name, cropped.type], ['IMG_1.jpg', 'image/jpeg']);
    // Turned once clockwise the photo is 4000x3000; its middle half is the middle 2000 rows of the original.
    assert.deepEqual(browser.draws[0].slice(0, 4), [0, 1000, 3000, 2000]);
    assert.deepEqual(browser.canvases, [[1867, 2800]]);
    assert.equal(browser.bitmaps[0].isClosed, true);
});

test('crop with the keyboard, reset to the original, cancel without a change', async (context) => {
    const browser = createBrowser(context);
    const first = await browser.open();
    assert.equal(first.dialog.querySelector('h3').textContent, '2. sayfayı kırp');
    assert.equal(first.find(TR.cropReset).disabled, true);
    first.press('cropTopLeft', 'ArrowRight', { shiftKey: true });
    first.press('cropTopLeft', 'ArrowDown');
    assert.equal(first.status(), 'Seçilen alan: genişlik %90, yükseklik %98');
    first.find(TR.cropApply).click();
    await waitFor('the answer', () => first.answer.value);
    const { file, crop } = first.answer.value;
    assert.notEqual(file, browser.file);
    assert.deepEqual(round(crop), { turns: 0, x: 0.1, y: 0.02, width: 0.9, height: 0.98 });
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
