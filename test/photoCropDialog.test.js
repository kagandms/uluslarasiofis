import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { RESIDENCE_FORM_PREFILL_MESSAGES } from '../src/public/i18n/residence-form-prefill-messages.js';
import { openPhotoCrop, renderPhotoCrop } from '../src/public/photoCropDialog.js';
import { waitFor } from './helpers/wait-for.js';

const TR = RESIDENCE_FORM_PREFILL_MESSAGES.tr;

/** A 12 MP photo, a canvas that only counts, and a Cropper.js whose box the test sets. */
function createBrowser(context, { width = 3000, height = 4000, isBroken = false } = {}) {
    const dom = new JSDOM('<!doctype html>', { url: 'https://portal.test/basvuru/' });
    context.after(() => dom.window.close());
    const { window } = dom;
    const browser = { window, document: window.document, calls: [], canvases: [], bitmaps: [], urls: new Set(), croppers: [], answers: [] };
    const previous = globalThis.createImageBitmap;
    context.after(() => { globalThis.createImageBitmap = previous; });
    globalThis.createImageBitmap = async () => {
        if (isBroken) throw new Error('broken');
        const bitmap = { width, height, isClosed: false, close() { this.isClosed = true; } };
        browser.bitmaps.push(bitmap);
        return bitmap;
    };
    window.HTMLImageElement.prototype.decode = async () => { if (isBroken) throw new Error('broken'); };
    window.URL.createObjectURL = () => {
        const url = `blob:${browser.urls.size}-${browser.canvases.length}`;
        browser.urls.add(url);
        return url;
    };
    window.URL.revokeObjectURL = (url) => browser.urls.delete(url);
    window.HTMLCanvasElement.prototype.getContext = () => Object.fromEntries(['fillRect', 'scale', 'translate', 'rotate', 'drawImage']
        .map((name) => [name, (...values) => browser.calls.push([name, ...values.filter(Number.isFinite).map((value) => Math.round(value * 100) / 100 + 0)])]));
    window.HTMLCanvasElement.prototype.toBlob = function toBlob(done, type) {
        browser.canvases.push([this.width, this.height]);
        done(new window.Blob(['x'], { type }));
    };
    class Cropper {
        constructor(image, options) {
            Object.assign(this, { options, isDestroyed: false, angles: [], box: { left: 10, top: 10, width: 200, height: 260 } });
            this.data = { x: 60, y: 80, width: 1080, height: 1440, rotate: 0, ...options.data };
            browser.croppers.push(this);
            setTimeout(() => options.ready());
        }
        getData() { return { ...this.data }; }
        rotateTo(angle) { this.angles.push(angle); this.data.rotate = angle; }
        clear() {}
        crop() {}
        getContainerData() { return { width: 300, height: 400 }; }
        getCanvasData() { return { width: 400, height: 300 }; }
        setCanvasData(value) { this.canvas = value; }
        getCropBoxData() { return { ...this.box }; }
        setCropBoxData(value) { this.box = value; }
        destroy() { this.isDestroyed = true; }
    }
    browser.photo = (name) => new window.File(['x'], name, { type: 'image/png' });
    browser.open = async (photos, options = {}) => {
        const screen = openPhotoCrop(window.document, {
            locale: 'tr', photos, onAnswer: (index, answer) => browser.answers.push([index, answer]), loadCropper: async () => Cropper, ...options
        });
        const dialog = window.document.querySelector('.photo-crop');
        browser.find = (text) => [...dialog.querySelectorAll('button')].find((button) => button.textContent === text);
        browser.text = (selector) => dialog.querySelector(selector).textContent;
        browser.ready = () => waitFor('the photo', () => !browser.find(TR.cropApply).disabled);
        browser.dialog = dialog;
        if (!isBroken) await browser.ready();
        return screen;
    };
    return browser;
}

test('the box is cut out of the original in full size, turned as on the preview', async (context) => {
    const browser = createBrowser(context);
    const file = browser.photo('IMG_1.png');
    const cropped = await renderPhotoCrop(file, { x: 100, y: 200, width: 600, height: 800, rotate: 90, previewWidth: 1200, previewHeight: 1600 }, browser.document);
    assert.deepEqual([cropped.name, cropped.type], ['IMG_1.jpg', 'image/jpeg']);
    assert.deepEqual(browser.canvases, [[1500, 2000]], 'the photo has 2.5 pixels for one of the preview');
    // A quarter turn makes the frame 1600x1200; its middle is seen from the corner of the box.
    assert.deepEqual(browser.calls.slice(1), [['scale', 2.5, 2.5], ['translate', 700, 400], ['rotate', 1.57], ['drawImage', -600, -800, 1200, 1600]]);
    await renderPhotoCrop(file, { x: 0, y: 0, width: 1200, height: 1600, rotate: 0, previewWidth: 1200, previewHeight: 1600 }, browser.document);
    assert.deepEqual(browser.canvases[1], [1860, 2480], 'never larger than the stored document needs');
    assert.ok(browser.bitmaps.every(({ isClosed }) => isClosed));
});

test('several photos: one tap for each, cropped or whole', async (context) => {
    const browser = createBrowser(context);
    const photos = ['1.png', '2.png', '3.png'].map((name, index) => ({ file: browser.photo(name), page: index + 1 }));
    const { result } = await browser.open(photos);
    assert.deepEqual([browser.text('.photo-crop-title'), browser.text('.photo-crop-counter')], ['1. sayfa', '1 / 3']);
    const { viewMode, dragMode, autoCropArea, checkOrientation, restore } = browser.croppers[0].options;
    assert.deepEqual({ viewMode, dragMode, autoCropArea, checkOrientation, restore }, { viewMode: 1, dragMode: 'move', autoCropArea: 0.9, checkOrientation: false, restore: true });
    assert.deepEqual(browser.canvases, [[1200, 1600]], 'a small preview');

    browser.find(TR.cropApply).click();
    await waitFor('photo 2', () => browser.text('.photo-crop-counter') === '2 / 3');
    await browser.ready();
    assert.equal(browser.croppers[0].isDestroyed, true);
    assert.equal(browser.urls.size, 1, 'one preview at a time');
    browser.find(TR.cropWhole).click();
    await browser.ready();
    assert.equal(browser.text('.photo-crop-counter'), '3 / 3');
    assert.equal(browser.find(TR.cropWholeAll).hidden, true);
    browser.find(TR.cropWhole).click();
    assert.deepEqual(await result, { hasFailed: false });
    assert.deepEqual(browser.answers.map(([index, { file }]) => [index, file.name]), [[0, '1.jpg'], [1, '2.png'], [2, '3.png']]);
    const { crop } = browser.answers[0][1];
    assert.deepEqual(crop, { x: 60, y: 80, width: 1080, height: 1440, rotate: 0, turns: 0, previewWidth: 1200, previewHeight: 1600 });
    assert.equal(browser.answers[1][1].file, photos[1].file);
    assert.equal(browser.document.querySelector('.photo-crop'), null);
    assert.equal(browser.urls.size, 0);
});

test('without a preview the photo can still go on whole', async (context) => {
    const browser = createBrowser(context);
    const photos = [1, 2, 3].map((page) => ({ file: browser.photo(`${page}.png`), page }));
    const screen = openPhotoCrop(browser.document, {
        locale: 'tr', photos, onAnswer: (index, { file }) => browser.answers.push([index, file.name]), loadCropper: () => new Promise(() => {})
    });
    const find = (text) => [...browser.document.querySelectorAll('.photo-crop button')].find((button) => button.textContent === text);
    assert.deepEqual([find(TR.cropApply).disabled, find(TR.cropWhole).disabled], [true, false]);
    find(TR.cropWhole).click();
    find(TR.cropWholeAll).click();
    assert.deepEqual(await screen.result, { hasFailed: false });
    assert.deepEqual(browser.answers, [[0, '1.png'], [1, '2.png'], [2, '3.png']]);
});

test('fine and quarter turns add up, and a photo opened again shows its box', async (context) => {
    const browser = createBrowser(context);
    const { result } = await browser.open([{ file: browser.photo('1.png'), page: 1 }]);
    const [cropper] = browser.croppers;
    const slider = browser.dialog.querySelector('input[type="range"]');
    browser.find(TR.cropRotate).click();
    assert.deepEqual([cropper.canvas.width, cropper.canvas.height], [300, 225], 'fitted into the stage');
    slider.value = 4;
    slider.dispatchEvent(new browser.window.Event('input'));
    browser.find('+').click();
    browser.find('−').click();
    browser.find('−').click();
    assert.deepEqual(cropper.angles, [90, 94, 94.5, 94, 93.5]);
    browser.find(TR.cropApply).click();
    await result;
    const { crop } = browser.answers[0][1];
    assert.deepEqual([crop.rotate, crop.turns], [93.5, 1]);

    const again = await browser.open([{ file: browser.photo('1.png'), page: 1, crop }]);
    assert.deepEqual(browser.croppers[1].options.data, { x: 60, y: 80, width: 1080, height: 1440, rotate: 93.5 });
    assert.equal(browser.dialog.querySelector('input[type="range"]').value, '3.5');
    assert.equal(browser.dialog.querySelector('.photo-crop-counter').hidden, true);
    again.close();
});

test('a part that is too small or a strip is refused', async (context) => {
    const browser = createBrowser(context);
    const screen = await browser.open([{ file: browser.photo('1.png'), page: 1 }]);
    for (const [width, height] of [[200, 260], [300, 1500]]) {
        Object.assign(browser.croppers[0].data, { width, height });
        browser.find(TR.cropApply).click();
        assert.equal(browser.text('[role="status"]'), TR.cropTooSmall);
    }
    assert.deepEqual(browser.answers, []);
    screen.close();
});

test('arrow keys move the box and change its size', async (context) => {
    const browser = createBrowser(context);
    const screen = await browser.open([{ file: browser.photo('1.png'), page: 1 }], { locale: 'tr' });
    const stage = browser.dialog.querySelector('.photo-crop-stage');
    const press = (key, shiftKey = false) => stage.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    press('ArrowRight');
    press('ArrowUp', true);
    assert.deepEqual(browser.croppers[0].box, { left: 16, top: 10, width: 200, height: 254 });
    screen.close();
});

test('back, Escape and close leave the photos as they are and stay on the page', async (context) => {
    const browser = createBrowser(context);
    const { history, location } = browser.window;
    const photos = [1, 2].map((page) => ({ file: browser.photo(`${page}.png`), page }));
    const ways = [
        () => history.back(),
        () => browser.dialog.dispatchEvent(new browser.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true })),
        () => browser.find(TR.previewClose).click()
    ];
    for (const leave of ways) {
        const { result } = await browser.open(photos);
        leave();
        assert.deepEqual(await result, { hasFailed: false });
        assert.equal(browser.document.querySelector('.photo-crop'), null);
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(location.pathname, '/basvuru/');
    }
    assert.deepEqual(browser.answers, []);
});

test('a photo that cannot be shown closes the screen and says so', async (context) => {
    const browser = createBrowser(context, { isBroken: true });
    const { result } = await browser.open([{ file: browser.photo('1.png'), page: 1 }]);
    assert.deepEqual(await result, { hasFailed: true });
    assert.deepEqual(browser.answers, []);
});

test('Arabic runs from right to left, the picture does not', async (context) => {
    const browser = createBrowser(context);
    const screen = openPhotoCrop(browser.document, { locale: 'ar', photos: [{ file: browser.photo('1.png'), page: 1 }], onAnswer() {}, loadCropper: () => new Promise(() => {}) });
    const dialog = browser.document.querySelector('.photo-crop');
    assert.deepEqual([dialog.lang, dialog.dir, dialog.querySelector('.photo-crop-stage').dir], ['ar', 'rtl', 'ltr']);
    screen.close();
});
