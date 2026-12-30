import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { getResidenceFormPrefillMessages, RESIDENCE_FORM_PREFILL_MESSAGES } from '../src/public/i18n/residence-form-prefill-messages.js';
import { PILOT_UX_MESSAGES } from '../src/public/i18n/pilotUxMessages.js';
import { createNationalityField } from '../src/public/nationalityField.js';
import { createPhoneField } from '../src/public/phoneField.js';
import { checkPhotoQuality } from '../src/public/photoQualityCheck.js';
import {
    applyPrefillToContactForm,
    clearMissingFields,
    createFingerprintCodeHelp,
    createFormPagesNotice,
    createFormPreviewDialog,
    createResidenceFormIntakeSession,
    focusFirstPrefillField,
    formatFormPagesText,
    mountResidenceFormIntake,
    PREFILL_FIELD_NAMES,
    showMissingFields,
    updateFingerprintCodeBadge,
    updatePrefillBadge
} from '../src/public/residenceFormPrefill.js';
import { waitFor } from './helpers/wait-for.js';

const LOCALES = ['tr', 'en', 'ru', 'tk', 'ar'];
const MB = 1024 * 1024;
const TR = RESIDENCE_FORM_PREFILL_MESSAGES.tr;

const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

function createIntake(context, {
    locale = 'tr',
    isTouchDevice = true,
    minimumWaitMs = 0,
    photoCheckLimitMs,
    isMotionReduced = false,
    checkPhoto = () => ({ isBlurred: false }),
    openCrop = async () => ({ result: Promise.resolve({ hasFailed: false }), close() {} }),
    readPhotos,
    now
} = {}) {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', { url: 'https://portal.test/' });
    context.after(() => dom.window.close());
    const { window } = dom;
    const urls = new Set();
    let urlCount = 0;
    window.URL.createObjectURL = () => {
        const url = `blob:photo-${++urlCount}`;
        urls.add(url);
        return url;
    };
    window.URL.revokeObjectURL = (url) => urls.delete(url);
    window.matchMedia = (query) => ({ matches: isMotionReduced && query.includes('reduced-motion') });
    const root = window.document.getElementById('mount');
    const session = createResidenceFormIntakeSession({ minimumWaitMs, photoCheckLimitMs });
    const reads = [];
    const completions = [];
    const readForm = (file, options) => new Promise((resolve, reject) => reads.push({ file, ...options, resolve, reject }));
    const mount = (nextLocale = locale) => mountResidenceFormIntake(root, {
        locale: nextLocale, session, readForm, readPhotos, checkPhoto, openCrop, onComplete: (result) => completions.push(result), isTouchDevice, now
    });
    const intake = { window, document: window.document, root, session, reads, completions, urls, mount };
    intake.controller = mount();
    intake.find = (selector) => root.querySelector(selector);
    intake.click = (action, index = 0) => root.querySelectorAll(`[data-action="${action}"]`)[index].click();
    intake.file = (name, type, size = 10) => {
        const file = new window.File(['x'], name, { type });
        Object.defineProperty(file, 'size', { value: size });
        return file;
    };
    intake.pdf = (name = 'form.pdf', size) => intake.file(name, 'application/pdf', size);
    intake.photo = (name = 'sayfa.jpg', size) => intake.file(name, 'image/jpeg', size);
    intake.choose = (kind, ...files) => {
        const input = root.querySelector(`[data-intake-input="${kind}"]`);
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    intake.alertText = () => root.querySelector('[role="alert"]')?.textContent ?? null;
    intake.pagesFilled = () => root.querySelectorAll('.residence-intake-page-photo').length;
    return intake;
}

test('every language has the same messages with the same placeholders', () => {
    const placeholders = (text) => [...new Set(text.match(/\{\w+\}/gu) || [])].sort();
    for (const locale of LOCALES) {
        const messages = RESIDENCE_FORM_PREFILL_MESSAGES[locale];
        assert.deepEqual(Object.keys(messages), Object.keys(TR), locale);
        assert.doesNotMatch(Object.values(messages).join(), /e-İkamet/u, `${locale}: "e-" and "İkamet" can be split over two lines`);
        for (const [key, text] of Object.entries(messages)) {
            assert.ok(text.trim(), `${locale}.${key}`);
            assert.deepEqual(placeholders(text), placeholders(TR[key]), `${locale}.${key}`);
        }
    }
    assert.equal(getResidenceFormPrefillMessages('de'), RESIDENCE_FORM_PREFILL_MESSAGES.tr);
});

test('every message is used and every used message exists', async () => {
    const source = (await Promise.all(['residenceFormPrefill', 'photoCropDialog']
        .map((name) => readFile(new URL(`../src/public/${name}.js`, import.meta.url), 'utf8')))).join('\n');
    const built = /^addPages(One|Two|Many)$/u;
    for (const key of Object.keys(TR)) {
        assert.ok(built.test(key) || new RegExp(`\\b${key}\\b`, 'u').test(source), `unused message: ${key}`);
    }
    for (const [, key] of source.matchAll(/\bmessages\.(\w+)(?!\w|')/gu)) assert.ok(TR[key], `missing message: ${key}`);
});

test('the pictures and the stylesheet of the screens exist', async () => {
    const source = await readFile(new URL('../src/public/residenceFormPrefill.js', import.meta.url), 'utf8');
    const pictures = [...source.matchAll(/'(\/guide\/[^']+)'/gu)].map(([, path]) => path);
    assert.equal(pictures.length, 3);
    for (const path of pictures) await access(new URL(`../public${path}`, import.meta.url));
    const html = await readFile(new URL('../basvuru/index.html', import.meta.url), 'utf8');
    assert.match(html, /href="\/src\/public\/residence-form-prefill\.css"/u);
});

test('entry screen shows the example, one main button and the options behind it', (context) => {
    const intake = createIntake(context);
    assert.equal(intake.find('h2').textContent, TR.title);
    const [small, large] = intake.root.querySelectorAll('.residence-intake-example img');
    assert.ok(small.closest('summary') && !large.closest('summary'));
    assert.ok(small.alt && large.alt);

    const main = intake.find('[data-action="toggle-chooser"]');
    const options = intake.find('#residence-intake-options');
    assert.equal(intake.root.querySelectorAll('.application-button-primary').length, 1);
    assert.equal(main.getAttribute('aria-expanded'), 'false');
    assert.equal(options.hidden, true);
    const scrolls = [];
    options.scrollIntoView = (settings) => scrolls.push(settings);
    main.click();
    assert.equal(main.getAttribute('aria-expanded'), 'true');
    assert.equal(options.hidden, false);
    assert.deepEqual(scrolls, [{ block: 'nearest' }], 'the options come into view on a short screen');
    assert.deepEqual([...options.children].map((button) => button.textContent),
        [`${TR.choosePdf} ${TR.recommended}`, TR.takePhoto, TR.chooseGallery]);
    assert.equal(main.nextElementSibling.textContent, TR.pdfAdvice);

    const link = intake.find('.residence-intake-no-form a');
    assert.equal(link.href, 'https://e-ikamet.goc.gov.tr/');
    assert.equal(link.target, '_blank');
    assert.match(link.rel, /noopener/u);
    assert.equal(intake.find('[data-intake-input="pdf"]').accept, 'application/pdf');
    assert.equal(intake.find('[data-intake-input="camera"]').getAttribute('capture'), 'environment');
    assert.equal(intake.find('[data-intake-input="gallery"]').multiple, true);
});

test('a computer offers no camera', (context) => {
    const intake = createIntake(context, { isTouchDevice: false });
    assert.equal(intake.find('[data-action="choose-camera"]'), null);
    assert.equal(intake.find('[data-action="choose-gallery"]').textContent, TR.choosePhoto);
});

test('Arabic is shown from right to left', (context) => {
    const intake = createIntake(context, { locale: 'ar' });
    assert.equal(intake.find('.residence-intake').dir, 'rtl');
    assert.equal(intake.find('.residence-intake').lang, 'ar');
});

test('a PDF is read, Topi says what happens and step 1 opens once', async (context) => {
    const intake = createIntake(context);
    const file = intake.pdf();
    intake.choose('pdf', file);
    assert.equal(intake.reads.length, 1);
    assert.equal(intake.reads[0].file, file);
    assert.equal(intake.document.activeElement, intake.find('h2'));
    const bubble = intake.find('.residence-intake-bubble');
    assert.equal(bubble.getAttribute('role'), 'status');
    assert.equal(bubble.getAttribute('aria-live'), 'polite');
    assert.equal(bubble.textContent, TR.bubbleOpening);
    assert.ok(intake.find('svg.is-thinking'));
    assert.equal(intake.find('.residence-intake-bar').getAttribute('aria-hidden'), 'true');
    assert.equal(intake.find('.residence-intake-estimate').textContent, TR.estimate);

    intake.reads[0].onProgress('reading');
    assert.equal(bubble.textContent, TR.bubbleReading);
    assert.ok(intake.find('svg.is-checking'));
    intake.reads[0].onProgress('writing');
    assert.equal(bubble.textContent, TR.bubbleWriting);

    const outcome = { status: 'filled', fields: {} };
    intake.reads[0].resolve(outcome);
    await waitFor('step 1', () => intake.completions.length > 0);
    assert.equal(bubble.textContent, TR.bubbleDone);
    assert.ok(intake.find('svg.is-understood'));
    await settle();
    assert.deepEqual(intake.completions, [{ source: 'pdf', files: [file], outcome }]);
});

test('a fast read stays readable and is held for less than two seconds', async (context) => {
    let clock = 1000;
    const intake = createIntake(context, { minimumWaitMs: 1800, now: () => clock });
    intake.choose('pdf', intake.pdf());
    intake.reads[0].onProgress('reading');
    intake.reads[0].onProgress('writing');
    intake.reads[0].resolve({ status: 'filled' });
    await settle();
    const bubbleAt = (elapsed) => {
        clock = 1000 + elapsed;
        intake.session.onReadChange();
        return intake.find('.residence-intake-bubble').textContent;
    };
    assert.equal(bubbleAt(0), TR.bubbleOpening);
    assert.equal(bubbleAt(400), TR.bubbleReading);
    assert.equal(bubbleAt(800), TR.bubbleWriting);
    assert.equal(bubbleAt(1100), TR.bubbleDone);
    assert.equal(bubbleAt(1700), TR.bubbleDone);
    assert.equal(intake.completions.length, 0);
    bubbleAt(1800);
    await waitFor('step 1', () => intake.completions.length === 1);
});

test('another screen comes in softly; the first one, a new photo, an error and a language change do not', (context) => {
    const intake = createIntake(context);
    const entrances = [];
    // jsdom calls a page without a window hidden, and nothing moves in a hidden page.
    Object.defineProperty(intake.document, 'hidden', { value: false });
    intake.window.Element.prototype.animate = function animate() {
        entrances.push(this.className);
        return { cancel() {} };
    };
    const count = () => entrances.splice(0).filter((name) => name === 'residence-intake-screen').length;
    intake.mount();
    assert.equal(count(), 0, 'first screen');
    intake.choose('gallery', intake.file('not.txt', 'text/plain'));
    assert.equal(count(), 0, 'error');
    intake.choose('gallery', intake.photo('1.jpg'));
    assert.equal(count(), 1, 'entry to photos');
    intake.choose('gallery', intake.photo('2.jpg'));
    assert.equal(count(), 0, 'one more photo');
    intake.click('cancel');
    assert.equal(count(), 1, 'photos to entry');
    intake.choose('pdf', intake.pdf());
    assert.equal(count(), 1, 'entry to Topi');
    intake.mount('ar');
    assert.equal(count(), 0, 'language change');
    intake.click('cancel');
    assert.equal(count(), 1, 'Topi to entry');
});

test('a read that takes longer than estimated says so', (context) => {
    let clock = 0;
    const intake = createIntake(context, { now: () => clock });
    intake.choose('pdf', intake.pdf());
    clock = 5900;
    intake.reads[0].onProgress('reading');
    assert.equal(intake.find('.residence-intake-estimate').textContent, TR.estimate);
    clock = 6100;
    intake.session.onReadChange();
    assert.equal(intake.find('.residence-intake-estimate').textContent, TR.estimateSlow);
    assert.equal(intake.find('[data-action="cancel"]').textContent, TR.cancelAction);
});

test('the time counts down every second, follows the real speed and never goes up', (context) => {
    let clock = 0;
    let report;
    const intake = createIntake(context, { now: () => clock, readPhotos: (files, { onProgress }) => new Promise(() => { report = onProgress; }) });
    const start = (page1, details = {}) => {
        intake.choose('gallery', intake.photo('1.jpg'), intake.photo('2.jpg'));
        intake.click('finish-photos');
        clock = 0;
        report('received');
        report('granted', { waitSeconds: 0, pageSeconds: 9, estimateSeconds: 20, pageCount: 2, ...details });
        report('page', { page: 1 });
        clock = page1;
    };
    const read = (at) => {
        clock = at;
        intake.session.onReadChange();
        const text = intake.find('.residence-intake-estimate').textContent;
        return text === TR.estimateAlmost ? 'almost' : text === TR.estimateSlow ? 'slow' : Number(text.match(/\d+/u)[0]);
    };
    const stop = () => intake.click('cancel');

    start(0);
    assert.deepEqual([0, 1000, 2500, 5000].map(read), [20, 19, 18, 15]);
    // Faster than expected: page 2 needs 5 seconds like page 1.
    report('page', { page: 2 });
    assert.deepEqual([5000, 6000, 9500, 10_000, 17_900, 18_000, 60_000].map(read), [5, 4, 1, 'almost', 'almost', 'slow', 'slow']);
    stop();

    // Slower than expected: the number does not rise, it goes down more slowly.
    start(16_000);
    assert.equal(read(16_000), 4);
    report('page', { page: 2 });
    assert.deepEqual([16_000, 20_100, 24_100, 28_100, 31_900, 32_000].map(read), [4, 3, 2, 1, 1, 'almost']);
    stop();

    // Page 1 alone took longer than everything was meant to: nothing is almost done, also not on page 2.
    start(0);
    assert.equal(read(20_000), 'slow');
    clock = 25_000;
    report('page', { page: 2 });
    assert.deepEqual([25_000, 30_000].map(read), ['slow', 'slow']);
    stop();

    // A wait that was shorter than expected gives no absurd time.
    start(0, { waitSeconds: 12, estimateSeconds: 30 });
    assert.equal(read(4000), 26);
    report('page', { page: 2 });
    assert.equal(read(4000), 3);
    assert.equal(intake.find('.residence-intake-estimate').closest('[aria-live], [role="status"]'), null, 'a screen reader is not told every second');
});

test('a tab that comes back shows the right time at once', (context) => {
    let clock = 0;
    let report;
    const intake = createIntake(context, { now: () => clock, readPhotos: (files, { onProgress }) => new Promise(() => { report = onProgress; }) });
    intake.choose('gallery', intake.photo('1.jpg'), intake.photo('2.jpg'));
    intake.click('finish-photos');
    report('received');
    report('granted', { waitSeconds: 0, pageSeconds: 9, estimateSeconds: 20, pageCount: 2 });
    clock = 12_000;
    Object.defineProperty(intake.document, 'hidden', { value: false });
    intake.document.dispatchEvent(new intake.window.Event('visibilitychange'));
    assert.equal(intake.find('.residence-intake-estimate').textContent, TR.estimateSeconds.replace('{seconds}', 8));
});

/** Crop screens that the test answers itself. */
function createCropScreens() {
    const screens = [];
    screens.open = async (_document, options) => {
        let end;
        const screen = { ...options, isClosed: false, result: new Promise((resolve) => { end = resolve; }) };
        screen.finish = (hasFailed = false) => { end({ hasFailed }); return settle(); };
        screen.close = () => { screen.isClosed = true; end({ hasFailed: false }); };
        screens.push(screen);
        return screen;
    };
    return screens;
}

test('new photos open the crop screen at once; checked and read is what came out of it', async (context) => {
    const screens = createCropScreens();
    const checked = [];
    const intake = createIntake(context, { openCrop: screens.open, checkPhoto: (file) => { checked.push(file.name); return { isBlurred: file.name === '2.jpg' }; } });
    const [first, second] = [intake.photo('1.jpg'), intake.photo('2.jpg')];
    intake.choose('gallery', first, second);
    await settle();
    assert.equal(intake.pagesFilled(), 2, 'the photos are in the list already');
    assert.deepEqual(screens[0].photos, [{ file: first, crop: null, page: 1 }, { file: second, crop: null, page: 2 }]);
    assert.deepEqual(checked, []);
    const crop = { x: 1 };
    const cropped = intake.photo('1-kirpik.jpg');
    screens[0].onAnswer(0, { file: cropped, crop });
    screens[0].onAnswer(1, { file: second, crop: null });
    await screens[0].finish();
    assert.deepEqual(checked, ['1-kirpik.jpg', '2.jpg']);
    assert.equal(intake.root.querySelectorAll('.has-warning').length, 1);
    assert.equal(intake.urls.size, 2);

    // Later from the list: the original and its box come back, and going on whole brings the original back.
    intake.click('crop-photo');
    intake.click('crop-photo', 1);
    await settle();
    assert.equal(screens.length, 2, 'one crop screen at a time');
    assert.deepEqual(screens[1].photos, [{ file: first, crop, page: 1 }]);
    await screens[1].finish();
    assert.equal(intake.session.photos[0].file, cropped, 'closing changes nothing');
    assert.equal(intake.document.activeElement, intake.find('[data-action="crop-photo"]'));
    intake.click('crop-photo');
    await settle();
    screens[2].onAnswer(0, { file: first, crop: null });
    await screens[2].finish();
    assert.equal(intake.session.photos[0].file, first);

    intake.click('finish-photos');
    await waitFor('the end', () => intake.completions.length === 1);
    assert.deepEqual(intake.completions[0].files, [first, second]);
});

test('closing the crop screen keeps the photo, a camera photo opens it too, a PDF does not', async (context) => {
    const screens = createCropScreens();
    const intake = createIntake(context, { openCrop: screens.open });
    const photo = intake.photo();
    intake.choose('camera', photo);
    await settle();
    await screens[0].finish();
    assert.equal(intake.session.photos[0].file, photo);
    assert.equal(intake.alertText(), null);
    intake.click('remove-photo');
    intake.choose('pdf', intake.pdf());
    await settle();
    assert.equal(screens.length, 1);
});

test('without a crop screen new photos are simply taken; asked for from the list, it says so', async (context) => {
    const checked = [];
    const intake = createIntake(context, { openCrop: async () => { throw new Error('offline'); }, checkPhoto: (file) => { checked.push(file.name); return null; } });
    intake.choose('camera', intake.photo('1.jpg'));
    await settle();
    assert.deepEqual([intake.pagesFilled(), intake.alertText(), checked], [1, null, ['1.jpg']]);
    intake.click('crop-photo');
    await settle();
    assert.equal(intake.alertText(), TR.cropFailed);
});

test('the crop screen closes with the view', async (context) => {
    const screens = createCropScreens();
    const intake = createIntake(context, { openCrop: screens.open });
    intake.choose('camera', intake.photo());
    await settle();
    intake.controller.destroy();
    assert.equal(screens[0].isClosed, true);
});

test('cancel stops the read, ignores its late answer and allows another file', async (context) => {
    const intake = createIntake(context);
    intake.click('toggle-chooser');
    intake.choose('pdf', intake.pdf('eski.pdf'));
    intake.click('cancel');
    assert.equal(intake.reads[0].signal.aborted, true);
    assert.equal(intake.session.read, null);
    assert.equal(intake.document.activeElement, intake.find('[data-action="toggle-chooser"]'));

    const next = intake.pdf('yeni.pdf');
    intake.choose('pdf', next);
    intake.reads[0].onProgress('writing');
    intake.reads[0].resolve({ status: 'filled', from: 'eski' });
    await settle();
    assert.equal(intake.completions.length, 0);
    assert.equal(intake.find('.residence-intake-bubble').textContent, TR.bubbleOpening);

    intake.reads[1].resolve({ status: 'filled', from: 'yeni' });
    await waitFor('step 1', () => intake.completions.length === 1);
    assert.equal(intake.completions[0].outcome.from, 'yeni');
    assert.deepEqual(intake.completions[0].files, [next]);
});

for (const [status, key] of [['not-form', 'errorNotForm'], ['encrypted', 'errorEncrypted'], ['corrupt', 'errorCorrupt']]) {
    test(`a ${status} file is not accepted and the reason gets the focus`, async (context) => {
        const intake = createIntake(context);
        intake.choose('pdf', intake.pdf());
        intake.reads[0].resolve({ status });
        await waitFor('the message', () => intake.alertText() !== null);
        assert.equal(intake.alertText(), TR[key]);
        assert.equal(intake.document.activeElement, intake.find('[role="alert"]'));
        assert.ok(intake.find('[data-action="toggle-chooser"]'));
        await settle();
        assert.equal(intake.completions.length, 0);
        intake.choose('pdf', intake.pdf());
        assert.equal(intake.alertText(), null);
    });
}

for (const [name, finish] of [
    ['unreadable form', (read) => read.resolve({ status: 'unreadable' })],
    ['failing reader', (read) => read.reject(new Error('reader'))]
]) {
    test(`${name}: the student goes on by writing the details`, async (context) => {
        const intake = createIntake(context);
        intake.choose('pdf', intake.pdf());
        finish(intake.reads[0]);
        await waitFor('the button', () => intake.find('[data-action="write"]'));
        assert.equal(intake.find('.residence-intake-bubble').textContent, TR.bubbleUnreadable);
        assert.ok(intake.find('svg.is-confused'));
        assert.equal(intake.document.activeElement, intake.find('[data-action="write"]'));
        assert.ok(intake.find('[data-action="cancel"]'));
        assert.equal(intake.completions.length, 0);
        intake.click('write');
        assert.equal(intake.completions.length, 1);
        assert.equal(intake.completions[0].outcome.status, 'unreadable');
    });
}

test('files that cannot be used are explained', (context) => {
    const intake = createIntake(context);
    intake.choose('pdf', intake.file('form.docx', 'application/msword'));
    assert.equal(intake.alertText(), TR.errorWrongType);
    intake.choose('pdf', intake.pdf('form.pdf', 10 * MB + 1));
    assert.match(intake.alertText(), /10 MB/u);
    intake.choose('gallery', intake.photo('a.jpg', 25 * MB + 1));
    assert.match(intake.alertText(), /25 MB/u);
    intake.choose('gallery', intake.photo(), intake.pdf());
    assert.equal(intake.alertText(), TR.errorWrongType);
    assert.equal(intake.reads.length, 0);
    intake.choose('pdf', intake.pdf('form.pdf', 10 * MB));
    assert.equal(intake.reads.length, 1);
});

test('a photo chosen as PDF is a page, a PDF chosen as photo is read', (context) => {
    const intake = createIntake(context);
    intake.choose('pdf', intake.photo());
    assert.equal(intake.pagesFilled(), 1);
    intake.click('cancel');
    intake.choose('gallery', intake.pdf());
    assert.equal(intake.reads.length, 1);
    const untyped = createIntake(context);
    untyped.choose('gallery', untyped.file('sayfa.JPG', ''));
    assert.equal(untyped.pagesFilled(), 1);
});

test('photos: one per page, from two pages on the student can continue without a warning', async (context) => {
    const intake = createIntake(context);
    const [first, second] = [intake.photo('1.jpg'), intake.photo('2.jpg')];
    intake.choose('camera', first);
    assert.deepEqual([...intake.root.querySelectorAll('.residence-intake-page-label')].map((label) => label.textContent),
        ['1. sayfa', '2. sayfa', '3. sayfa', '4. sayfa']);
    assert.match(intake.root.textContent, new RegExp(TR.photoTip, 'u'));
    assert.equal(intake.find('[data-action="finish-photos"]').disabled, true);
    assert.ok(intake.find('.residence-intake-minimum'));

    intake.choose('camera', second);
    assert.equal(intake.find('[data-action="finish-photos"]').disabled, false);
    assert.equal(intake.find('.residence-intake-minimum'), null);
    assert.equal(intake.alertText(), null);
    assert.equal(intake.find('.residence-intake-live').textContent, 'Eklenen sayfa sayısı: 2');

    intake.click('finish-photos');
    const bubble = intake.find('.residence-intake-bubble').textContent;
    assert.equal(bubble, TR.bubblePhotos);
    assert.doesNotMatch(bubble, /okuyorum/u);
    assert.ok(intake.find('svg.is-understood'));
    await waitFor('step 1', () => intake.completions.length === 1);
    assert.deepEqual(intake.completions, [{ source: 'photo', files: [first, second], outcome: null }]);
    assert.equal(intake.reads.length, 0);
    assert.equal(intake.urls.size, 0);
});

test('photos keep the chosen order, stop at four and can be replaced or removed', (context) => {
    const intake = createIntake(context);
    const photos = Array.from({ length: 5 }, (_, index) => intake.photo(`${index}.jpg`));
    const names = () => intake.session.photos.map(({ file }) => file.name);
    intake.choose('gallery', ...photos);
    assert.deepEqual(names(), ['0.jpg', '1.jpg', '2.jpg', '3.jpg']);
    assert.match(intake.alertText(), /4 fotoğraf/u);
    assert.equal(intake.urls.size, 4);
    assert.equal(intake.find('[data-action="choose-gallery"]'), null);

    intake.click('replace-photo', 1);
    intake.choose('gallery', intake.photo('yeni.jpg'));
    assert.deepEqual(names(), ['0.jpg', 'yeni.jpg', '2.jpg', '3.jpg']);
    assert.equal(intake.alertText(), null);
    assert.equal(intake.urls.size, 4);

    intake.click('remove-photo', 0);
    assert.deepEqual(names(), ['yeni.jpg', '2.jpg', '3.jpg']);
    assert.equal(intake.urls.size, 3);
    intake.choose('camera', intake.photo('son.jpg'));
    assert.deepEqual(names(), ['yeni.jpg', '2.jpg', '3.jpg', 'son.jpg']);
    assert.deepEqual([...intake.root.querySelectorAll('[data-action="replace-photo"]')].map((button) => button.textContent),
        [TR.replacePhoto, TR.replacePhoto, TR.replacePhoto, TR.retakePhoto]);
    // The picker of page 2 was closed without a choice; the next photo must not land there.
    intake.click('replace-photo', 1);
    intake.choose('gallery');
    assert.deepEqual(names(), ['yeni.jpg', '2.jpg', '3.jpg', 'son.jpg']);
});

test('a language change keeps the read, its result and the photos', async (context) => {
    const intake = createIntake(context);
    intake.choose('pdf', intake.pdf());
    intake.reads[0].onProgress('reading');
    intake.controller.destroy();
    assert.equal(intake.root.childElementCount, 0);
    assert.equal(intake.reads[0].signal.aborted, false);
    intake.controller = intake.mount('en');
    assert.equal(intake.find('.residence-intake-bubble').textContent, RESIDENCE_FORM_PREFILL_MESSAGES.en.bubbleReading);
    assert.equal(intake.document.activeElement, intake.document.body);

    // The answer arrives while no view is mounted.
    intake.controller.destroy();
    intake.reads[0].resolve({ status: 'filled' });
    await settle();
    assert.equal(intake.completions.length, 0);
    intake.controller = intake.mount('ru');
    assert.equal(intake.completions.length, 0, 'not before the caller has the controller');
    await waitFor('step 1', () => intake.completions.length === 1);
    assert.equal(intake.reads.length, 1);

    const photos = createIntake(context);
    photos.choose('gallery', photos.photo(), photos.photo());
    photos.controller.destroy();
    assert.equal(photos.urls.size, 0);
    photos.controller = photos.mount('ar');
    assert.equal(photos.pagesFilled(), 2);
    assert.equal(photos.urls.size, 2);
});

test('a destroyed view completes nothing', async (context) => {
    const intake = createIntake(context);
    intake.choose('pdf', intake.pdf());
    intake.reads[0].resolve({ status: 'filled' });
    intake.controller.destroy();
    await settle();
    assert.equal(intake.completions.length, 0);
});

test('Topi stands still when motion is reduced', (context) => {
    const intake = createIntake(context, { isMotionReduced: true });
    intake.choose('pdf', intake.pdf());
    assert.ok(intake.find('svg.is-calm'));
});

// --- Blur warning & photo quality check ------------------------------------------------------------------------------

function createFakePngFile(width, height) {
    const bytes = new Uint8Array(24);
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, width, false);
    view.setUint32(20, height, false);
    return new Blob([bytes], { type: 'image/png' });
}

function createFakeCanvasDocument(widthCapture) {
    const canvases = [];
    return {
        canvases,
        defaultView: {},
        createElement(tag) {
            if (tag !== 'canvas') return {};
            const canvas = {
                width: 0,
                height: 0,
                getContext() {
                    widthCapture.push({ width: canvas.width, height: canvas.height });
                    return {
                        fillStyle: '',
                        fillRect() {},
                        drawImage() {},
                        getImageData: (_x, _y, w, h) => ({
                            data: new Uint8ClampedArray(w * h * 4).fill(200)
                        })
                    };
                }
            };
            canvases.push(canvas);
            return canvas;
        }
    };
}

test('photoQualityCheck downscales large images with createImageBitmap, skips upscaling small ones, and cleans up', async (context) => {
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    context.after(() => {
        if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
        else globalThis.createImageBitmap = originalCreateImageBitmap;
    });

    const bitmapCalls = [];
    let closed = 0;
    globalThis.createImageBitmap = async (_file, options) => {
        bitmapCalls.push(options);
        const isLarge = Boolean(options?.resizeWidth);
        return {
            width: isLarge ? 1600 : 800,
            height: isLarge ? 1200 : 600,
            close() { closed += 1; }
        };
    };

    const canvasSizes = [];
    const doc = createFakeCanvasDocument(canvasSizes);
    const assessed = [];
    const largeResult = await checkPhotoQuality(createFakePngFile(3200, 2400), {
        document: doc,
        assess(input) {
            assessed.push(input);
            return { isBlurred: true };
        }
    });
    assert.deepEqual(largeResult, { isBlurred: true });
    assert.equal(bitmapCalls[0].resizeWidth, 1600);
    assert.equal(bitmapCalls[0].imageOrientation, 'from-image');
    assert.deepEqual(canvasSizes[0], { width: 1600, height: 1200 });
    assert.equal(assessed[0].gray.length, 1600 * 1200);
    assert.equal(closed, 1);
    assert.equal(doc.canvases[0].width, 0);
    assert.equal(doc.canvases[0].height, 0);

    const smallResult = await checkPhotoQuality(createFakePngFile(800, 600), {
        document: doc,
        assess: () => ({ isBlurred: false })
    });
    assert.deepEqual(smallResult, { isBlurred: false });
    assert.equal(bitmapCalls[1].resizeWidth, undefined);
    assert.deepEqual(canvasSizes[1], { width: 800, height: 600 });
    assert.equal(closed, 2);

    // Lossy WebP (VP8) stores 14-bit width/height little-endian at bytes 26..29; 1200x900 must not be upscaled.
    const vp8 = new Uint8Array(32);
    vp8.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20], 0);
    vp8[26] = 1200 & 0xff;
    vp8[27] = (1200 >> 8) & 0x3f;
    vp8[28] = 900 & 0xff;
    vp8[29] = (900 >> 8) & 0x3f;
    const smallWebp = { name: 'small.webp', type: 'image/webp', slice: (s, e) => ({ arrayBuffer: async () => vp8.slice(s, e).buffer }) };
    const webpResult = await checkPhotoQuality(smallWebp, { document: doc, assess: () => ({ isBlurred: false }) });
    assert.deepEqual(webpResult, { isBlurred: false });
    assert.equal(bitmapCalls[2].resizeWidth, undefined);
    assert.equal(closed, 3);
});

test('photoQualityCheck falls back to Image element when createImageBitmap fails and releases URL and canvas', async (context) => {
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    context.after(() => {
        if (originalCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
        else globalThis.createImageBitmap = originalCreateImageBitmap;
    });
    globalThis.createImageBitmap = async () => { throw new Error('decode failed'); };

    const createdUrls = [];
    const revokedUrls = [];
    const canvasSizes = [];
    const canvases = [];
    const doc = {
        defaultView: {
            URL: {
                createObjectURL: () => {
                    const url = `blob:fallback-${createdUrls.length + 1}`;
                    createdUrls.push(url);
                    return url;
                },
                revokeObjectURL: (url) => revokedUrls.push(url)
            }
        },
        createElement(tag) {
            if (tag === 'img') {
                return {
                    naturalWidth: 2000,
                    naturalHeight: 1000,
                    async decode() {}
                };
            }
            const canvas = {
                width: 0,
                height: 0,
                getContext() {
                    canvasSizes.push({ width: canvas.width, height: canvas.height });
                    return {
                        fillStyle: '',
                        fillRect() {},
                        drawImage() {},
                        getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(120) })
                    };
                }
            };
            canvases.push(canvas);
            return canvas;
        }
    };

    const result = await checkPhotoQuality(new Blob(['img']), {
        document: doc,
        assess: ({ width, height, gray }) => ({ isBlurred: width === 1600 && height === 800 && gray[0] === 120 })
    });
    assert.deepEqual(result, { isBlurred: true });
    assert.deepEqual(canvasSizes, [{ width: 1600, height: 800 }]);
    assert.deepEqual(revokedUrls, createdUrls);
    assert.equal(canvases[0].width, 0);
    assert.equal(canvases[0].height, 0);
});

test('photoQualityCheck lazily loads shared photoQuality and resolves safely on errors or timeout', async () => {
    const width = 320;
    const height = 400;
    const sharp = new Uint8Array(width * height).fill(240);
    for (let y = 30; y < 370; y += 30) {
        for (let dy = 0; dy < 4; dy += 1) {
            for (let x = 30; x < 290; x += 1) sharp[(y + dy) * width + x] = 20;
        }
    }
    for (let x = 30; x < 290; x += 30) {
        for (let dx = 0; dx < 4; dx += 1) {
            for (let y = 30; y < 370; y += 1) sharp[y * width + (x + dx)] = 20;
        }
    }
    const blurred = new Uint8Array(width * height).fill(240);
    const radius = 5;
    for (let y = radius; y < height - radius; y += 1) {
        for (let x = radius; x < width - radius; x += 1) {
            let sum = 0;
            for (let dy = -radius; dy <= radius; dy += 1) {
                for (let dx = -radius; dx <= radius; dx += 1) sum += sharp[(y + dy) * width + (x + dx)];
            }
            blurred[y * width + x] = Math.round(sum / ((2 * radius + 1) ** 2));
        }
    }

    assert.deepEqual(await checkPhotoQuality(new Blob(['sharp']), { decode: async () => ({ gray: sharp, width, height }) }), { isBlurred: false });
    assert.deepEqual(await checkPhotoQuality(new Blob(['blur']), { decode: async () => ({ gray: blurred, width, height }) }), { isBlurred: true });
    assert.deepEqual(await checkPhotoQuality(new Blob(['err']), { decode: async () => { throw new Error('boom'); } }), { isBlurred: false });
    assert.deepEqual(await checkPhotoQuality(new Blob(['err']), {
        decode: async () => ({ gray: sharp, width, height }),
        assess: () => { throw new Error('assess'); }
    }), { isBlurred: false });

    const preAborted = new AbortController();
    preAborted.abort();
    let decodeCalled = false;
    assert.deepEqual(await checkPhotoQuality(new Blob(['abort']), {
        signal: preAborted.signal,
        decode: async () => { decodeCalled = true; return { gray: blurred, width, height }; }
    }), { isBlurred: false });
    assert.equal(decodeCalled, false);

    let released = 0;
    let decoderSignal;
    let resolveSlow;
    const slowPromise = checkPhotoQuality(new Blob(['slow']), {
        timeoutMs: 25,
        decode: (_file, { signal }) => {
            decoderSignal = signal;
            return new Promise((resolve) => {
                resolveSlow = () => resolve({ gray: blurred, width, height, release: () => { released += 1; } });
            });
        }
    });
    assert.deepEqual(await slowPromise, { isBlurred: false });
    assert.equal(decoderSignal.aborted, true);
    resolveSlow();
    await settle();
    assert.equal(released, 1);
});

test('blur warning appears per slot for camera and gallery photos with accessible controls and does not steal focus', async (context) => {
    const intake = createIntake(context, {
        checkPhoto: async (file) => ({ isBlurred: file.name.startsWith('blur') })
    });
    intake.choose('camera', intake.photo('blur-cam.jpg'));
    await waitFor('camera blur warning', () => intake.find('[data-action="keep-photo"]'));

    const camSlot = intake.root.querySelectorAll('.residence-intake-page')[0];
    const camWarning = camSlot.querySelector('.residence-intake-page-warning');
    const camKeep = camSlot.querySelector('[data-action="keep-photo"]');
    const camReplace = camSlot.querySelector('[data-action="replace-photo"]');
    const camImg = camSlot.querySelector('.residence-intake-page-photo');
    assert.ok(camSlot.classList.contains('has-warning'));
    assert.equal(camWarning.textContent, TR.photoBlurred);
    assert.equal(camReplace.textContent, TR.retakePhoto);
    assert.equal(camKeep.textContent, TR.keepPhoto);
    assert.ok(camWarning.id);
    for (const element of [camSlot, camImg, camReplace, camKeep]) {
        assert.match(element.getAttribute('aria-describedby') || '', new RegExp(`\\b${camWarning.id}\\b`, 'u'));
    }
    const notices = [...intake.root.querySelectorAll('.residence-intake-live')];
    assert.equal(notices[1].getAttribute('role'), 'status');
    assert.equal(notices[1].textContent, `1. sayfa: ${TR.photoBlurred}`);
    assert.notEqual(intake.document.activeElement, camKeep);

    intake.choose('gallery', intake.photo('sharp.jpg'), intake.photo('blur-gal.jpg'));
    await waitFor('gallery blur warning', () => intake.root.querySelectorAll('[data-action="keep-photo"]').length === 2);

    const [, sharpSlot, galSlot] = intake.root.querySelectorAll('.residence-intake-page');
    assert.equal(sharpSlot.classList.contains('has-warning'), false);
    assert.equal(sharpSlot.querySelector('.residence-intake-page-warning'), null);
    assert.equal(galSlot.querySelector('.residence-intake-page-warning').textContent, TR.photoBlurred);
    assert.equal(galSlot.querySelector('[data-action="replace-photo"]').textContent, TR.replacePhoto);
    assert.equal(galSlot.querySelector('[data-action="keep-photo"]').textContent, TR.keepPhoto);
});

test('photo checks run sequentially in a queue while buttons and adding photos stay responsive', async (context) => {
    const active = [];
    const deferred = new Map();
    const intake = createIntake(context, {
        checkPhoto: (file) => new Promise((resolve) => {
            active.push(file.name);
            deferred.set(file.name, resolve);
        })
    });
    intake.choose('gallery', intake.photo('1.jpg'), intake.photo('2.jpg'));
    await waitFor('first check started', () => active.length === 1);
    assert.deepEqual(active, ['1.jpg']);

    intake.choose('camera', intake.photo('3.jpg'));
    await settle();
    assert.deepEqual(active, ['1.jpg']);
    assert.equal(intake.pagesFilled(), 3);
    assert.equal(intake.find('[data-action="finish-photos"]').disabled, false);

    deferred.get('1.jpg')({ isBlurred: false });
    await waitFor('second check started', () => active.length === 2);
    assert.deepEqual(active, ['1.jpg', '2.jpg']);

    deferred.get('2.jpg')({ isBlurred: true });
    await waitFor('third check started', () => active.length === 3);
    assert.deepEqual(active, ['1.jpg', '2.jpg', '3.jpg']);
    assert.equal(intake.root.querySelectorAll('.residence-intake-page')[1].classList.contains('has-warning'), true);
    deferred.get('3.jpg')({ isBlurred: false });
});

test('keep-photo permanently dismisses the warning across language changes and moves focus sensibly', async (context) => {
    let calls = 0;
    const intake = createIntake(context, {
        checkPhoto: async (file) => {
            calls += 1;
            return { isBlurred: file.name.startsWith('blur') };
        }
    });
    intake.choose('gallery', intake.photo('blur-1.jpg'), intake.photo('blur-2.jpg'));
    await waitFor('both warnings', () => intake.root.querySelectorAll('[data-action="keep-photo"]').length === 2);
    assert.equal(calls, 2);

    intake.click('keep-photo', 0);
    const firstSlotAfterKeep = intake.root.querySelectorAll('.residence-intake-page')[0];
    assert.equal(firstSlotAfterKeep.classList.contains('has-warning'), false);
    assert.equal(firstSlotAfterKeep.querySelector('.residence-intake-page-warning'), null);
    assert.equal(firstSlotAfterKeep.querySelector('[data-action="keep-photo"]'), null);
    assert.equal(intake.document.activeElement, firstSlotAfterKeep.querySelector('[data-action="replace-photo"]'));

    intake.controller.destroy();
    intake.controller = intake.mount('en');
    await settle();
    assert.equal(calls, 2, 'dismissed photo is never checked again');
    const [slot1, slot2] = intake.root.querySelectorAll('.residence-intake-page');
    assert.equal(slot1.classList.contains('has-warning'), false);
    assert.equal(slot2.querySelector('.residence-intake-page-warning').textContent, RESIDENCE_FORM_PREFILL_MESSAGES.en.photoBlurred);
    assert.equal(slot2.querySelector('[data-action="keep-photo"]').textContent, RESIDENCE_FORM_PREFILL_MESSAGES.en.keepPhoto);
});

test('Devam et is never blocked by an open blur warning', async (context) => {
    const intake = createIntake(context, {
        checkPhoto: async () => ({ isBlurred: true })
    });
    const [first, second] = [intake.photo('blur1.jpg'), intake.photo('blur2.jpg')];
    intake.choose('camera', first, second);
    await waitFor('both warnings shown', () => intake.root.querySelectorAll('[data-action="keep-photo"]').length === 2);

    const continueButton = intake.find('[data-action="finish-photos"]');
    assert.equal(continueButton.disabled, false);
    continueButton.click();
    await waitFor('completed', () => intake.completions.length === 1);
    assert.deepEqual(intake.completions, [{ source: 'photo', files: [first, second], outcome: null }]);
});

test('replaced photo is checked anew and late results for removed, replaced, or completed photos are ignored', async (context) => {
    const deferred = new Map();
    const intake = createIntake(context, {
        checkPhoto: (file) => new Promise((resolve) => deferred.set(file.name, resolve))
    });
    intake.choose('gallery', intake.photo('old.jpg'));
    await waitFor('old check started', () => deferred.has('old.jpg'));

    intake.click('replace-photo', 0);
    intake.choose('gallery', intake.photo('replacement.jpg'));
    deferred.get('old.jpg')({ isBlurred: true });
    await waitFor('replacement check started', () => deferred.has('replacement.jpg'));
    deferred.get('replacement.jpg')({ isBlurred: true });
    await waitFor('replacement warning', () => intake.root.querySelectorAll('[data-action="keep-photo"]').length === 1);

    intake.choose('gallery', intake.photo('removed.jpg'));
    await waitFor('removed check started', () => deferred.has('removed.jpg'));
    intake.click('remove-photo', 1);
    deferred.get('removed.jpg')({ isBlurred: true });
    await settle();
    assert.equal(intake.root.querySelectorAll('.has-warning').length, 1);

    intake.choose('gallery', intake.photo('late-after-finish.jpg'));
    await waitFor('late check started', () => deferred.has('late-after-finish.jpg'));
    intake.click('finish-photos');
    deferred.get('late-after-finish.jpg')({ isBlurred: true });
    await waitFor('completed', () => intake.completions.length === 1);
});

test('failing or slow blur checks produce no warning and allow later checks to run', async (context) => {
    let slowSignal;
    const intake = createIntake(context, {
        photoCheckLimitMs: 30,
        checkPhoto: (file, { signal }) => {
            if (file.name === 'fail.jpg') return Promise.reject(new Error('decoder failed'));
            if (file.name === 'slow.jpg') {
                slowSignal = signal;
                return new Promise(() => {});
            }
            return Promise.resolve({ isBlurred: true });
        }
    });
    intake.choose('gallery', intake.photo('fail.jpg'), intake.photo('slow.jpg'), intake.photo('blur-next.jpg'));
    await waitFor('third photo warned after failure and timeout', () => intake.root.querySelectorAll('[data-action="keep-photo"]').length === 1);

    assert.equal(slowSignal.aborted, true);
    const [failSlot, slowSlot, blurSlot] = intake.root.querySelectorAll('.residence-intake-page');
    assert.equal(failSlot.classList.contains('has-warning'), false);
    assert.equal(slowSlot.classList.contains('has-warning'), false);
    assert.equal(blurSlot.classList.contains('has-warning'), true);
});

// --- Step 1 ---------------------------------------------------------------------------------------------------------

const LABELS = {
    studentNumber: 'Öğrenci numarası', firstName: 'Ad', lastName: 'Soyad', passportNumber: 'Pasaport numarası', dateOfBirth: 'Doğum tarihi',
    email: 'E-posta', phone: 'Telefon', nationality: 'Uyruk', applicationType: 'Başvuru türü', phoneCountryLabel: 'Ülke',
    phoneCountryHelp: 'Ülke seçin', contactPhoneInvalid: 'Telefon geçersiz'
};

/** Same structure as the wizard's `createContactStep`. */
function createContactForm(context, values = {}) {
    const dom = new JSDOM('<!doctype html><html lang="tr"><body></body></html>', { url: 'https://portal.test/' });
    context.after(() => dom.window.close());
    const { document } = dom.window;
    const form = document.createElement('form');
    form.className = 'application-step-grid';
    const addField = (name, text, tag = 'input') => {
        const label = document.createElement('label');
        label.className = 'application-form-field';
        label.htmlFor = `field-${name}`;
        const span = document.createElement('span');
        span.textContent = text;
        const mark = document.createElement('span');
        mark.className = 'field-required-mark';
        mark.textContent = ' *';
        const control = document.createElement(tag);
        control.name = name;
        control.id = `field-${name}`;
        if (tag === 'select') control.innerHTML = '<option value="">Seçin</option><option value="initial">İlk</option>';
        control.value = values[name] || '';
        label.append(span, mark, control);
        form.append(label);
    };
    addField('student_number', LABELS.studentNumber);
    addField('first_name', LABELS.firstName);
    addField('last_name', LABELS.lastName);
    addField('passport_number', LABELS.passportNumber);
    form.append(createNationalityField(document, { value: values.nationality, locale: 'tr', messages: LABELS }));
    addField('date_of_birth', LABELS.dateOfBirth);
    addField('is_under_18', '18 yaş', 'select');
    addField('student_email', LABELS.email);
    form.append(createPhoneField(document, { value: values.student_phone || '', locale: 'tr', messages: LABELS }));
    addField('application_type', LABELS.applicationType, 'select');
    form.insertAdjacentHTML('beforeend', `<label class="contact-acknowledgement" for="ack"><input type="checkbox" id="ack"
        name="contact_acknowledgement_accepted"><span>Uzun onay metni</span></label><button type="submit">Devam et</button>`);
    document.body.append(form);
    return { document, form };
}

function createPrefill(missing, extra = {}) {
    const filled = PREFILL_FIELD_NAMES.filter((name) => !missing.includes(name));
    const fields = Object.fromEntries(PREFILL_FIELD_NAMES.map((name) => [name, { state: missing.includes(name) ? 'empty' : 'form' }]));
    return { source: 'pdf', fields, order: { missing, filled }, ...extra };
}

test('step 1 puts the empty fields first and keeps the confirmation and the button last', (context) => {
    const { document, form } = createContactForm(context, { first_name: 'AYLİN' });
    const nameInput = form.querySelector('[name="first_name"]');
    const phone = form.querySelector('[data-phone-visible]');
    applyPrefillToContactForm(form, {
        locale: 'tr', prefill: createPrefill(['student_email', 'student_phone'], { fullName: 'AYLİN ÖRNEK', isNearDeadline: true })
    });
    const [panel, missing, filled, acknowledgement, submit] = form.children;
    assert.equal(form.children.length, 5);
    assert.equal(panel.querySelector('.residence-prefill-summary').textContent,
        '9 bilgiden 7 tanesi dolduruldu. 2 boş alanı tamamlayın, diğerlerini kontrol edin.');
    assert.match(panel.textContent, /AYLİN ÖRNEK/u);
    assert.match(panel.textContent, new RegExp(PILOT_UX_MESSAGES.tr.residenceFormNearDeadline, 'u'));
    assert.ok(panel.querySelector('[data-action="residence-form-show"]'));
    assert.equal(missing.querySelector('h3').textContent, TR.groupMissing);
    assert.equal(missing.getAttribute('aria-labelledby'), missing.querySelector('h3').id);
    assert.deepEqual([...missing.querySelectorAll('[data-prefill-field]')].map((item) => item.dataset.prefillField), ['student_email', 'student_phone']);
    assert.equal(filled.querySelector('h3').textContent, TR.groupCheck);
    assert.equal(filled.querySelector('[data-prefill-field="date_of_birth"]').nextElementSibling.querySelector('select').name, 'is_under_18');
    assert.equal(acknowledgement.className, 'contact-acknowledgement');
    assert.equal(submit.type, 'submit');

    assert.equal(form.querySelector('[name="first_name"]'), nameInput);
    assert.equal(nameInput.value, 'AYLİN');
    assert.equal(document.getElementById(nameInput.getAttribute('aria-describedby')).textContent, TR.badgeFromForm);
    const described = phone.getAttribute('aria-describedby').split(' ');
    assert.deepEqual(described.slice(0, 2), ['phone-input-help', 'phone-input-error']);
    assert.equal(document.getElementById(described[2]).textContent, TR.badgeEmpty);
    assert.equal(nameInput.closest('label').textContent.includes(TR.badgeFromForm), false);
});

test('the summary is right when everything or nothing was filled, in every language', (context) => {
    for (const locale of LOCALES) {
        const messages = RESIDENCE_FORM_PREFILL_MESSAGES[locale];
        const all = createContactForm(context).form;
        applyPrefillToContactForm(all, { locale, prefill: createPrefill([]) });
        assert.equal(all.querySelector('.residence-prefill-summary').textContent, messages.summaryAll.replaceAll('{total}', '9'));
        assert.equal(all.querySelector('[data-prefill-group="missing"]'), null);
        const none = createContactForm(context).form;
        applyPrefillToContactForm(none, { locale, prefill: createPrefill([...PREFILL_FIELD_NAMES]) });
        assert.equal(none.querySelector('.residence-prefill-summary').textContent, messages.summaryNone.replaceAll('{total}', '9'));
        assert.equal(none.querySelector('[data-prefill-group="filled"]'), null);
    }
});

test('photo and unreadable forms only add the information line and the PDF button', (context) => {
    for (const source of ['photo', 'unreadable']) {
        const { form } = createContactForm(context);
        const before = [...form.children];
        applyPrefillToContactForm(form, { locale: 'tr', prefill: { ...createPrefill([...PREFILL_FIELD_NAMES]), source } });
        assert.deepEqual([...form.children].slice(1), before);
        assert.equal(form.querySelector('.residence-prefill-summary').textContent, TR.manualInfo);
        assert.equal(form.querySelector('[data-action="residence-form-restart"]').textContent, TR.restartWithPdf);
        assert.ok(form.querySelector('[data-action="residence-form-show"]'));
        assert.equal(form.querySelector('.residence-prefill-badge'), null);
        updatePrefillBadge(form, 'first_name', 'typed', 'tr');
        assert.equal(form.querySelector('.residence-prefill-badge'), null);
    }
});

test('a typed value stays and the value of the form is suggested next to it', (context) => {
    const { document, form } = createContactForm(context, { last_name: 'YAZILAN' });
    const prefill = createPrefill([]);
    prefill.fields.last_name = { state: 'typed', suggestion: 'ÖRNEK' };
    applyPrefillToContactForm(form, { locale: 'tr', prefill });
    const item = form.querySelector('[data-prefill-field="last_name"]');
    const button = item.querySelector('[data-action="use-form-value"]');
    assert.equal(form.querySelector('[name="last_name"]').value, 'YAZILAN');
    assert.equal(button.dataset.field, 'last_name');
    assert.equal(button.type, 'button');
    assert.match(document.getElementById(button.getAttribute('aria-describedby')).textContent, /ÖRNEK/u);
    assert.equal(item.querySelector('.residence-prefill-badge').hidden, true);
    updatePrefillBadge(form, 'last_name', 'form', 'tr');
    assert.equal(item.querySelector('[data-action="use-form-value"]'), null);
    assert.equal(item.querySelector('.residence-prefill-badge').textContent, TR.badgeFromForm);
    updatePrefillBadge(form, 'last_name', 'edited', 'tr');
    assert.equal(item.querySelectorAll('.residence-prefill-badge').length, 1);
    assert.equal(item.querySelector('.residence-prefill-badge').textContent, TR.badgeEdited);
    assert.equal(form.querySelector('[name="last_name"]').getAttribute('aria-describedby').split(' ').length, 1);
});

test('a form built while the previous one is still shown gets its own badges', (context) => {
    const { form } = createContactForm(context);
    applyPrefillToContactForm(form, { locale: 'tr', prefill: createPrefill([]) });
    const next = createContactForm(context).form;
    form.ownerDocument.adoptNode(next);
    applyPrefillToContactForm(next, { locale: 'en', prefill: createPrefill([]) });
    assert.equal(next.querySelectorAll('.residence-prefill-badge').length, 9);
    assert.equal(form.querySelector('.residence-prefill-badge').textContent, TR.badgeFromForm);
});

test('missing and wrong fields are named and the first one gets the focus', (context) => {
    const { document, form } = createContactForm(context, { first_name: 'AYLİN', student_phone: '123' });
    applyPrefillToContactForm(form, { locale: 'tr', prefill: createPrefill(['student_email', 'student_phone']) });
    showMissingFields(form, ['contact_acknowledgement_accepted', 'student_phone', 'nationality', 'student_email'], 'tr');
    const alert = form.querySelector('[role="alert"]');
    assert.deepEqual([...alert.children].map((line) => line.textContent),
        ['Eksik: E-posta, Uyruk, doğruluk onayı', 'Düzeltin: Telefon']);
    assert.equal(alert.previousElementSibling.dataset.prefillPanel, 'pdf');
    assert.equal(document.activeElement.name, 'student_email');
    showMissingFields(form, ['student_phone'], 'tr');
    assert.equal(form.querySelectorAll('[data-prefill-missing]').length, 1);
    assert.equal(document.activeElement.id, 'field-student_phone_local');
    clearMissingFields(form);
    assert.equal(form.querySelector('[data-prefill-missing]'), null);
    assert.equal(form.querySelector('.is-missing'), null);
    focusFirstPrefillField(form, ['student_phone', 'student_email']);
    assert.equal(document.activeElement.name, 'student_email');
});

test('fingerprint code: place of the code and origin of the value', (context) => {
    const { document } = createContactForm(context);
    const help = createFingerprintCodeHelp(document, 'tr');
    assert.equal(help.tagName, 'DETAILS');
    assert.equal(help.querySelector('summary').textContent, TR.codeHelpAction);
    assert.ok(help.querySelector('img').alt);
    assert.match(help.textContent, /başka bir yerinde de olabilir/u);
    document.body.insertAdjacentHTML('beforeend', '<fieldset><label><input id="field-fingerprint-code"></label></fieldset>');
    const input = document.getElementById('field-fingerprint-code');
    updateFingerprintCodeBadge(input, 'form', 'tr');
    updateFingerprintCodeBadge(input, 'edited', 'tr');
    assert.equal(document.querySelectorAll('fieldset .residence-prefill-badge').length, 1);
    assert.equal(document.getElementById(input.getAttribute('aria-describedby')).textContent, TR.badgeEdited);
});

// --- Preview --------------------------------------------------------------------------------------------------------

test('the preview shows every photo and PDF page and releases them', async (context) => {
    const { document, form } = createContactForm(context);
    const opener = form.querySelector('button');
    opener.focus();
    const canvases = [];
    let destroyed = 0;
    const openPreview = async (file) => (file === 'broken' ? null : {
        pageCount: file === 'pdf' ? 2 : 1,
        async renderPage(pageNumber) {
            const canvas = document.createElement('canvas');
            canvas.dataset.page = `${file}-${pageNumber}`;
            canvases.push(canvas);
            return canvas;
        },
        destroy: () => { destroyed += 1; }
    });
    const dialog = createFormPreviewDialog(document, { locale: 'tr', files: ['pdf', 'broken', 'photo'], openPreview });
    const shown = () => dialog.element.querySelector('canvas')?.dataset.page;
    const click = (action) => dialog.element.querySelector(`[data-action="${action}"]`).click();
    await dialog.open();
    assert.equal(shown(), 'pdf-1');
    assert.equal(dialog.element.querySelector('.bulk-preview-counter').textContent, 'Sayfa 1 / 4');
    click('preview-zoom');
    assert.ok(dialog.element.classList.contains('is-zoomed'));
    click('preview-next');
    await settle();
    assert.equal(shown(), 'pdf-2');
    assert.equal(canvases[0].width, 0);
    click('preview-next');
    await settle();
    assert.equal(dialog.element.querySelector('[role="status"]').textContent, TR.previewFailed);
    click('preview-next');
    await settle();
    assert.equal(shown(), 'photo-1');
    assert.equal(dialog.element.querySelector('[data-action="preview-next"]').disabled, true);
    click('preview-close');
    assert.equal(destroyed, 2);
    assert.ok(canvases.every((canvas) => canvas.width === 0));
    assert.equal(document.activeElement, opener);
    const opening = dialog.open();
    dialog.destroy();
    await opening;
    assert.equal(destroyed, 4);
    assert.equal(dialog.element.isConnected, false);
});

// --- Documents step -------------------------------------------------------------------------------------------------

test('missing pages are joined correctly in every language', () => {
    const texts = (locale) => [[3, [4]], [2, [3, 4]], [1, [2, 3, 4]], [4, []]]
        .map(([count, missing]) => formatFormPagesText(locale, { count, missing }));
    assert.deepEqual(texts('tr'), ['3/4 sayfa: 4. sayfayı ekleyin', '2/4 sayfa: 3. ve 4. sayfayı ekleyin',
        '1/4 sayfa: 2., 3. ve 4. sayfayı ekleyin', '4/4 sayfa tamam.']);
    assert.deepEqual(texts('en').slice(0, 3), ['3 of 4 pages added. Add page 4.', '2 of 4 pages added. Add pages 3 and 4.',
        '1 of 4 pages added. Add pages 2, 3 and 4.']);
    assert.deepEqual(texts('ru').slice(0, 3), ['Добавлено страниц: 3 из 4. Добавьте страницу 4.', 'Добавлено страниц: 2 из 4. Добавьте страницы 3 и 4.',
        'Добавлено страниц: 1 из 4. Добавьте страницы 2, 3 и 4.']);
    assert.deepEqual(texts('tk').slice(0, 3), ['Häzir 3/4 sahypa bar. 4-nji sahypany goşuň.', 'Häzir 2/4 sahypa bar. 3-nji we 4-nji sahypalary goşuň.',
        'Häzir 1/4 sahypa bar. 2-nji, 3-nji we 4-nji sahypalary goşuň.']);
    assert.deepEqual(texts('ar').slice(0, 3), ['الصفحات المضافة: 3 من 4. أضف الصفحة 4.', 'الصفحات المضافة: 2 من 4. أضف الصفحتين 3 و4.',
        'الصفحات المضافة: 1 من 4. أضف الصفحات 2 و3 و4.']);
    for (const locale of LOCALES) texts(locale).forEach((text) => assert.doesNotMatch(text, /[{}]|undefined/u));
});

test('the page notice offers only what the student can do now', (context) => {
    const { document } = createContactForm(context);
    const describe = (options) => {
        const box = createFormPagesNotice(document, { locale: 'tr', ...options });
        return {
            texts: [...box.querySelectorAll('p')].map((line) => line.textContent),
            actions: [...box.querySelectorAll('button')].map((button) => button.dataset.action),
            role: box.querySelector('[role]')?.getAttribute('role')
        };
    };
    const incomplete = { count: 2, missing: [3, 4], isComplete: false };
    const complete = { count: 4, missing: [], isComplete: true };
    assert.deepEqual(describe({ status: 'checking', summary: incomplete }), { texts: [TR.pagesChecking], actions: [], role: 'status' });
    assert.deepEqual(describe({ status: 'combining' }), { texts: [TR.pagesCombining], actions: [], role: 'status' });
    assert.deepEqual(describe({ status: 'check-failed' }), { texts: [TR.pagesCheckFailed], actions: ['form-pages-retry'], role: 'alert' });
    assert.deepEqual(describe({ status: 'file-unreadable', summary: incomplete }),
        { texts: [TR.pagesFileUnreadable, '2/4 sayfa: 3. ve 4. sayfayı ekleyin'], actions: ['form-add-pages'], role: 'alert' });
    assert.deepEqual(describe({ summary: complete }).texts, [TR.pagesComplete]);
    assert.deepEqual(describe({ summary: complete, needsCodePage: true }),
        { texts: [TR.codePageNeeded], actions: ['form-add-code-page'], role: undefined });
    assert.deepEqual(describe({ summary: incomplete, needsCodePage: true }).actions, ['form-add-pages', 'form-add-code-page']);
    assert.deepEqual(describe({ summary: complete, notices: ['duplicate-pages', 'reordered', 'other-pages-left', 'still-incomplete'] }).texts,
        [TR.pagesComplete, TR.noticeDuplicates, TR.noticeReordered, TR.noticeOtherPages]);
});
