import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { mountBulkDocumentDrop } from '../src/public/bulkDocumentDrop.js';
import { createBulkDocumentThumbnailReader, openBulkDocumentPreview } from '../src/public/bulkDocumentText.js';
import { BULK_DOCUMENT_DROP_MESSAGES } from '../src/public/i18n/bulk-document-drop-messages.js';

const REQUIREMENTS = Object.freeze([
    { code: 'passport', label: 'Pasaport ve Vize' },
    { code: 'student_certificate', label: 'Öğrenci belgesi' },
    { code: 'health_insurance', label: 'Sağlık sigortası' }
]);
const STUDENT_CERTIFICATE_TEXT = 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027';
const PASSPORT_TEXT = 'PASAPORT PASSPORT\nP<TURORNEK<<ORNEK<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU000000000TUR0001011F3001015<<<<<<<<<<<<<<00';

function createDom(context) {
    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', { url: 'https://portal.test/' });
    context.after(() => dom.window.close());
    const { window } = dom;
    return { window, document: window.document, mount: window.document.getElementById('mount') };
}

const makeFile = (window, name, type = 'application/pdf') => new window.File([new Uint8Array(2048)], name, { type });

/** Waits for the expected state itself, so a busy machine only makes the test slower. */
async function waitFor(description, isReached, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs;
    while (!isReached()) {
        if (Date.now() > deadline) assert.fail(`Timed out after ${timeoutMs} ms waiting for: ${description}`);
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
}

/**
 * For "nothing else happened" checks. All waiting promise callbacks run before the next event loop turn,
 * so unwanted work that an event has already triggered is visible afterwards, however slow the machine is.
 */
const finishTriggeredWork = () => new Promise((resolve) => setImmediate(resolve));

/** Fake large-view opener that records every opened file and drawn page. */
function createPreviewSpy(pageCount = 1) {
    const spy = { opened: [], rendered: [], destroyed: 0, canvases: [] };
    spy.openPreview = async (file, { document }) => {
        spy.opened.push(file.name);
        return {
            pageCount,
            async renderPage(pageNumber) {
                spy.rendered.push(pageNumber);
                const canvas = document.createElement('canvas');
                canvas.width = 1600;
                canvas.height = 2200;
                spy.canvases.push(canvas);
                return canvas;
            },
            async destroy() {
                spy.destroyed += 1;
            }
        };
    };
    return spy;
}

function mountList(context, options = {}) {
    const dom = createDom(context);
    const assigned = [];
    const controller = mountBulkDocumentDrop(dom.mount, {
        requirements: REQUIREMENTS,
        locale: 'tr',
        readFileText: async (file) => (file.name === 'belge.pdf' ? STUDENT_CERTIFICATE_TEXT : ''),
        renderThumbnails: async (file, pageNumbers, { onThumbnail }) => {
            pageNumbers.forEach((pageNumber) => onThumbnail(pageNumber, `data:image/jpeg;base64,${file.name}-${pageNumber}`));
        },
        onAssign: async (code, files) => { assigned.push([code, files.map((file) => file.name)]); },
        ...options
    });
    context.after(() => controller.destroy());
    const { mount, window } = dom;
    return {
        ...dom,
        assigned,
        controller,
        dialog: mount.querySelector('[data-bulk-preview]'),
        opener: (name) => [...mount.querySelectorAll('[data-action="preview-file"]')]
            .find((button) => button.getAttribute('aria-label').startsWith(name)),
        isPageShown: (pageNumber) => mount.querySelector('[data-bulk-preview] canvas')
            ?.getAttribute('aria-label').includes(`Sayfa ${pageNumber} `),
        rowSelect: (name) => [...mount.querySelectorAll('.bulk-drop-item')]
            .find((row) => row.querySelector('.bulk-drop-file-name').textContent === name)?.querySelector('[data-bulk-select]'),
        choose(select, value) {
            select.value = value;
            select.dispatchEvent(new window.Event('change', { bubbles: true }));
        }
    };
}

test('every file row shows a picture of the file, and a file without one stays selectable and uploadable', async (context) => {
    let active = 0;
    let maxActive = 0;
    const requests = [];
    const list = mountList(context, {
        renderThumbnails: async (file, pageNumbers, { onThumbnail }) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            requests.push([file.name, pageNumbers]);
            await new Promise((resolve) => setImmediate(resolve));
            active -= 1;
            if (file.name === 'bozuk.jpg') throw new Error('undecodable');
            onThumbnail(1, `data:image/jpeg;base64,${file.name}`);
        }
    });
    await list.controller.addFiles([
        makeFile(list.window, 'IMG_4821.jpg', 'image/jpeg'),
        makeFile(list.window, 'bozuk.jpg', 'image/jpeg'),
        makeFile(list.window, 'scan_0007.pdf')
    ]);
    await waitFor('the picture of the last file', () => list.opener('scan_0007.pdf').querySelector('img'));
    await finishTriggeredWork();

    assert.deepEqual(requests, [['IMG_4821.jpg', [1]], ['bozuk.jpg', [1]], ['scan_0007.pdf', [1]]]);
    assert.equal(maxActive, 1, 'pictures are produced one after another');
    assert.equal(list.opener('IMG_4821.jpg').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,IMG_4821.jpg');
    assert.equal(list.opener('scan_0007.pdf').querySelector('img').getAttribute('src'), 'data:image/jpeg;base64,scan_0007.pdf');
    assert.equal(list.opener('bozuk.jpg').querySelector('img'), null);
    assert.equal(list.opener('bozuk.jpg').querySelector('.bulk-drop-page-thumb-placeholder').textContent, 'JPG');
    assert.deepEqual(list.assigned, [], 'previews never hand a file over for upload');

    list.choose(list.rowSelect('bozuk.jpg'), 'passport');
    list.mount.querySelector('[data-action="confirm-assignments"]').click();
    await waitFor('the confirmed upload to finish', () => !list.rowSelect('bozuk.jpg'));
    assert.deepEqual(list.assigned, [['passport', ['bozuk.jpg']]]);
});

test('files without a type come first with a clear warning that goes away once a type is chosen', async (context) => {
    const list = mountList(context);
    await list.controller.addFiles([makeFile(list.window, 'belge.pdf'), makeFile(list.window, 'IMG_4821.jpg', 'image/jpeg')]);

    const groups = () => [...list.mount.querySelectorAll('.bulk-drop-group')].map((group) => group.dataset.group);
    assert.deepEqual(groups(), ['unmatched', 'matched']);
    const unmatched = list.mount.querySelector('[data-group="unmatched"]');
    assert.equal(unmatched.querySelector('.bulk-drop-group-warning').textContent, BULK_DOCUMENT_DROP_MESSAGES.tr.unmatchedGroupWarning);
    const select = list.rowSelect('IMG_4821.jpg');
    const note = list.document.getElementById(select.getAttribute('aria-describedby'));
    assert.equal(note.textContent, 'Bu belgenin türünü seçmelisiniz');

    list.choose(select, 'passport');
    assert.deepEqual(groups(), ['matched']);
    assert.equal(list.mount.querySelector('.bulk-drop-required-note, .bulk-drop-group-warning'), null);
});

test('the large view shares the type with the row, follows the same one-file-per-box rule, and returns focus on Esc', async (context) => {
    const spy = createPreviewSpy(3);
    const list = mountList(context, { openPreview: spy.openPreview });
    await list.controller.addFiles([makeFile(list.window, 'belge.pdf'), makeFile(list.window, 'scan_0007.pdf')]);
    await waitFor('the row pictures', () => list.opener('scan_0007.pdf').querySelector('img'));
    await finishTriggeredWork();
    assert.deepEqual(spy.opened, [], 'nothing large is drawn before it is asked for');

    list.opener('scan_0007.pdf').click();
    await waitFor('page 1', () => list.isPageShown(1));
    await finishTriggeredWork();
    assert.equal(list.dialog.hasAttribute('open'), true);
    assert.deepEqual(spy.rendered, [1], 'only the visible page is drawn');
    assert.equal(list.dialog.querySelector('.bulk-preview-title').textContent, 'scan_0007.pdf');
    assert.equal(list.dialog.querySelector('.bulk-preview-counter').textContent, 'Sayfa 1 / 3');

    const select = list.dialog.querySelector('[data-preview-select]');
    assert.ok(list.dialog.querySelector(`label[for="${select.id}"]`));
    const optionValues = (node) => [...node.options].map((option) => option.value);
    assert.deepEqual(optionValues(select), ['', 'passport', 'health_insurance'], 'the box held by belge.pdf is not offered');
    assert.deepEqual(optionValues(select), optionValues(list.rowSelect('scan_0007.pdf')));

    list.choose(select, 'health_insurance');
    assert.equal(list.rowSelect('scan_0007.pdf').value, 'health_insurance');
    assert.equal(select.value, 'health_insurance');
    assert.equal(list.dialog.hasAttribute('open'), true, 'choosing a type keeps the large view open');

    const next = list.dialog.querySelector('[data-action="preview-next"]');
    next.focus();
    next.click();
    await waitFor('page 2', () => list.isPageShown(2));
    next.click();
    await waitFor('page 3', () => list.isPageShown(3));
    await finishTriggeredWork();
    assert.deepEqual(spy.rendered, [1, 2, 3]);
    assert.equal(spy.canvases[0].width, 0, 'the previous page is released');
    assert.equal(next.disabled, true);
    assert.equal(list.document.activeElement.dataset.action, 'preview-previous', 'focus is not lost on the last page');

    list.dialog.dispatchEvent(new list.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(list.dialog.hasAttribute('open'), false);
    assert.equal(spy.destroyed, 1);
    assert.ok(spy.canvases.every((canvas) => canvas.width === 0 && canvas.height === 0));
    assert.equal(list.document.activeElement, list.opener('scan_0007.pdf'), 'focus returns although the row was redrawn');
    assert.deepEqual(list.assigned, []);
});

test('pages of a combined PDF open at the chosen page and keep their own type', async (context) => {
    const spy = createPreviewSpy(3);
    const list = mountList(context, {
        openPreview: spy.openPreview,
        readFileText: async () => ({ pageCount: 3, pageTexts: [PASSPORT_TEXT, '', STUDENT_CERTIFICATE_TEXT] })
    });
    await list.controller.addFiles([makeFile(list.window, 'hepsi.pdf')]);

    list.mount.querySelector('[data-action="preview-file"][data-page-number="2"]').click();
    await waitFor('page 2', () => list.isPageShown(2));
    await finishTriggeredWork();
    assert.deepEqual(spy.rendered, [2]);
    const select = list.dialog.querySelector('[data-preview-select]');
    assert.equal(select.options[0].textContent, BULK_DOCUMENT_DROP_MESSAGES.tr.skipPageOption);
    list.choose(select, 'health_insurance');
    const pageValues = () => [...list.mount.querySelectorAll('[data-page-select]')].map((node) => node.value);
    assert.deepEqual(pageValues(), ['passport', 'health_insurance', 'student_certificate']);

    list.dialog.querySelector('[data-action="preview-next"]').click();
    await waitFor('page 3', () => list.isPageShown(3));
    assert.equal(select.value, 'student_certificate', 'the type box follows the visible page');
    assert.match(list.dialog.querySelector('.bulk-preview-type-label').textContent, /^Sayfa 3/);
});

test('a file that cannot be opened explains it and still accepts a type', async (context) => {
    const list = mountList(context, { openPreview: async () => null });
    await list.controller.addFiles([makeFile(list.window, 'kirik.pdf')]);
    list.opener('kirik.pdf').click();
    await waitFor('the explanation', () => list.dialog.querySelector('.bulk-preview-status').textContent
        === BULK_DOCUMENT_DROP_MESSAGES.tr.previewFailed);
    list.choose(list.dialog.querySelector('[data-preview-select]'), 'passport');
    assert.equal(list.rowSelect('kirik.pdf').value, 'passport');
});

test('removing a file or destroying the list stops its picture, and destroying closes the large view', async (context) => {
    const spy = createPreviewSpy();
    const signals = new Map();
    const list = mountList(context, {
        openPreview: spy.openPreview,
        renderThumbnails: (file, _pages, { signal }) => {
            signals.set(file.name, signal);
            return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        }
    });
    await list.controller.addFiles([makeFile(list.window, 'a.jpg', 'image/jpeg'), makeFile(list.window, 'b.jpg', 'image/jpeg')]);
    await waitFor('the first picture to start', () => signals.has('a.jpg'));
    await finishTriggeredWork();
    assert.deepEqual([...signals.keys()], ['a.jpg']);

    list.mount.querySelector('[data-action="remove-file"]').click();
    assert.equal(signals.get('a.jpg').aborted, true);
    await waitFor('the second picture to start', () => signals.has('b.jpg'));
    assert.deepEqual([...signals.keys()], ['a.jpg', 'b.jpg'], 'the next file is not blocked');

    list.opener('b.jpg').click();
    await waitFor('the large view', () => list.isPageShown(1));
    list.controller.destroy();
    assert.equal(signals.get('b.jpg').aborted, true);
    assert.equal(spy.destroyed, 1);
    assert.equal(spy.canvases[0].width, 0);
    assert.equal(list.mount.children.length, 0);
});

/** jsdom does not decode images or draw canvases, so both are replaced with size-reporting fakes. */
function createImageDocument({ width, height, fails = false }) {
    const created = [];
    const revoked = [];
    const canvases = [];
    const fakeDocument = {
        defaultView: {
            URL: {
                createObjectURL: () => { created.push('blob:local'); return 'blob:local'; },
                revokeObjectURL: (url) => revoked.push(url)
            }
        },
        createElement(tag) {
            if (tag === 'img') {
                const image = new EventTarget();
                image.removeAttribute = () => {};
                Object.defineProperty(image, 'src', {
                    set() { queueMicrotask(() => image.dispatchEvent(new Event(fails ? 'error' : 'load'))); }
                });
                return Object.assign(image, { naturalWidth: width, naturalHeight: height });
            }
            const canvas = {
                width: 0,
                height: 0,
                getContext: () => ({ fillRect() {}, drawImage() {} }),
                toDataURL: () => `data:image/jpeg;base64,${canvas.width}x${canvas.height}`
            };
            canvases.push(canvas);
            return canvas;
        }
    };
    return { fakeDocument, created, revoked, canvases };
}

test('photos are reduced on the device and their object URLs and canvases are released', async (context) => {
    const { window } = createDom(context);
    const file = makeFile(window, 'IMG_4821.jpg', 'image/jpeg');
    const photo = createImageDocument({ width: 6000, height: 8000 });

    const loadPdfJs = async () => assert.fail('a photo must not load PDF.js');
    const thumbnails = await createBulkDocumentThumbnailReader({ loadPdfJs })(file, [1], { document: photo.fakeDocument, width: 200 });
    assert.equal(thumbnails.get(1), 'data:image/jpeg;base64,200x267');
    assert.equal(photo.canvases[0].width, 0);
    assert.deepEqual(photo.revoked, photo.created);

    const preview = await openBulkDocumentPreview(file, { document: photo.fakeDocument });
    const canvas = await preview.renderPage(1);
    assert.equal(canvas.width, 1600);
    assert.ok(canvas.width * canvas.height <= 5_000_000);
    assert.deepEqual(photo.revoked, photo.created);

    const broken = createImageDocument({ width: 0, height: 0, fails: true });
    assert.equal((await createBulkDocumentThumbnailReader()(file, [1], { document: broken.fakeDocument })).size, 0);
    assert.deepEqual(broken.revoked, broken.created);
});

test('a large PDF page is limited in size, and closing the view cancels drawing and frees the document', async (context) => {
    const { window } = createDom(context);
    const { fakeDocument, canvases } = createImageDocument({ width: 1, height: 1 });
    let cancelled = 0;
    let destroyed = 0;
    let isSlow = false;
    let isDrawing = false;
    const page = {
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 6000 * scale }),
        render() {
            let rejectRender = null;
            return {
                promise: isSlow ? new Promise((_resolve, reject) => { rejectRender = reject; isDrawing = true; }) : Promise.resolve(),
                cancel() { cancelled += 1; rejectRender?.(new Error('cancelled')); }
            };
        },
        cleanup() {}
    };
    const loadPdfJs = async () => ({
        getDocument: () => ({
            promise: Promise.resolve({ numPages: 2, getPage: async () => page, destroy: async () => { destroyed += 1; } }),
            destroy: async () => {}
        })
    });
    const preview = await openBulkDocumentPreview(makeFile(window, 'uzun.pdf'), { loadPdfJs, document: fakeDocument });
    assert.equal(preview.pageCount, 2);
    const canvas = await preview.renderPage(1);
    assert.ok(canvas.width * canvas.height <= 5_010_000);

    isSlow = true;
    const controller = new AbortController();
    const pending = preview.renderPage(2, { signal: controller.signal });
    await waitFor('page 2 to start drawing', () => isDrawing);
    controller.abort();
    assert.equal(await pending, null);
    assert.equal(cancelled, 1);
    assert.equal(canvases.at(-1).width, 0);
    await preview.destroy();
    assert.equal(destroyed, 1);
});

test('all five languages provide the preview and missing-type texts', () => {
    const keys = [
        'unmatchedGroupWarning', 'selectRequiredLabel', 'previewAction', 'previewFileAria', 'previewPageAria',
        'previewTypeLabel', 'previewClose', 'previewPrevious', 'previewNext', 'previewPageCounter', 'previewLoading',
        'previewFailed', 'previewZoomIn', 'previewZoomOut'
    ];
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        for (const key of keys) assert.ok(BULK_DOCUMENT_DROP_MESSAGES[locale][key], `${locale}.${key}`);
        assert.match(BULK_DOCUMENT_DROP_MESSAGES[locale].previewFileAria, /\{file\}/);
        assert.match(BULK_DOCUMENT_DROP_MESSAGES[locale].previewPageCounter, /\{page\}.*\{total\}/);
    }
});
