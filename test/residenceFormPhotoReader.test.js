import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { readResidenceFormPhotos } from '../src/public/residenceFormPhotoReader.js';

const READS_URL = '/api/public/residence-form-reads';
const PAGES = {
    1: { is_form: true, fields: { first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N12345678', student_email: null }, code_is_handwritten: false,
        cells: { anchors: [], items: [{ field: 'first_name', text: 'AYLİN' }, { field: 'last_name', text: 'ÖRNEK' }] } },
    2: { is_form: true, fields: { first_name: null, student_email: 'ornek@example.com', student_number: '27012345678' }, code_is_handwritten: false,
        cells: { anchors: [], items: [{ field: 'student_email', text: 'ornek@example.com' }] } }
};
/** The picture confirms what the engine read. */
const confirmCells = async (_source, { items }) => Object.fromEntries(items.map(({ field, text }) => [field, { value: text, isDotCertain: true }]));
const photo = (name = 'sayfa.jpg') => new File(['x'], name, { type: 'image/jpeg' });
const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve)); };

/** A browser with a canvas that writes JPEGs of `sizeFor(canvas, quality)` bytes, and a server whose answers the test gives. */
function createBrowser(context, { width = 3024, height = 4032, sizeFor = () => 900_000 } = {}) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://portal.test/' });
    const { window } = dom;
    const browser = { window, document: window.document, requests: [], canvases: [], encoded: [], openBitmaps: 0, decodeOptions: [], logs: [] };
    window.HTMLCanvasElement.prototype.getContext = function getContext() {
        browser.canvases.push(this);
        return { fillRect: () => { this.isWhite = true; }, drawImage: () => { assert.ok(this.isWhite, 'white before the photo'); } };
    };
    window.HTMLCanvasElement.prototype.toBlob = function toBlob(callback, type, quality) {
        browser.encoded.push({ width: this.width, height: this.height, type, quality });
        callback(new Blob([new Uint8Array(sizeFor(this, quality))], { type }));
    };
    const originals = { fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap };
    globalThis.createImageBitmap = async (_file, options) => {
        browser.decodeOptions.push(options);
        browser.openBitmaps += 1;
        return { width, height, close() { browser.openBitmaps -= 1; } };
    };
    globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
        const request = {
            method: options.method, path: url.slice(READS_URL.length), options,
            answer: (status, body = {}) => resolve(Response.json(body, { status })),
            fail: () => reject(new TypeError('network'))
        };
        options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        browser.requests.push(request);
        if (request.method === 'DELETE') request.answer(200, { cancelled: true });
    });
    for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
        context.mock.method(console, method, (...values) => browser.logs.push(values));
    }
    context.after(() => {
        Object.assign(globalThis, originals);
        window.close();
    });
    browser.list = () => browser.requests.map(({ method, path }) => `${method} ${path}`);
    browser.grant = (read = {}) => browser.requests[0].answer(201, {
        read: { id: 'r1', expires_in_seconds: 180, estimated_page_seconds: 9, estimated_wait_seconds: 0, ...read }
    });
    browser.answerPage = (number, page = PAGES[number]) => browser.requests.find(({ path }) => path === `/r1/pages/${number}`).answer(200, { page });
    browser.start = (options = {}, files = [photo('1.jpg'), photo('2.jpg')]) => {
        const stages = [];
        const result = { value: null };
        const promise = readResidenceFormPhotos(files, {
            document: browser.document, checkCells: confirmCells, onProgress: (stage, details) => stages.push(details ? [stage, details] : [stage]), ...options
        }).then((value) => { result.value = value; return value; });
        return { promise, stages, result };
    };
    return browser;
}

test('both pages are read one after the other and their fields are put together', async (context) => {
    const browser = createBrowser(context);
    const { promise, stages } = browser.start({}, ['1', '2', '3', '4'].map((name) => photo(`${name}.jpg`)));
    await settle();
    assert.deepEqual(browser.list(), ['POST ']);
    browser.grant({ estimated_wait_seconds: 3 });
    await settle();
    assert.deepEqual(browser.list(), ['POST ', 'POST /r1/pages/1']);
    browser.answerPage(1);
    await settle();
    assert.deepEqual(browser.list(), ['POST ', 'POST /r1/pages/1', 'POST /r1/pages/2'], 'pages 3 and 4 are never sent');
    browser.answerPage(2);
    assert.deepEqual(await promise, {
        status: 'filled', source: 'photo',
        fields: { first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N12345678', student_email: 'ornek@example.com', student_number: '27012345678' },
        dotCertainFields: ['first_name', 'last_name']
    });
    assert.deepEqual(stages, [['received'], ['granted', { waitSeconds: 3, pageSeconds: 9, estimateSeconds: 30, pageCount: 2 }], ['page', { page: 1 }], ['page', { page: 2 }], ['writing']]);
    for (const { options } of browser.requests) assert.equal(options.credentials, 'same-origin');
    assert.equal(browser.requests[1].options.headers['Content-Type'], 'image/jpeg');
    assert.deepEqual(browser.decodeOptions[0], { imageOrientation: 'from-image' });
    assert.deepEqual(browser.logs, []);
});

test('pages are made small enough, never larger than needed, and nothing stays in memory', async (context) => {
    const run = async (options) => {
        const browser = createBrowser(context, options);
        const { promise } = browser.start();
        browser.grant();
        await settle();
        browser.requests.find(({ path }) => path === '/r1/pages/1')?.answer(503);
        await promise;
        await settle();
        assert.equal(browser.openBitmaps, 0);
        assert.ok(browser.canvases.every((canvas) => canvas.width === 0 && canvas.height === 0));
        return browser;
    };
    const large = await run({ sizeFor: (canvas, quality) => (canvas.height > 2000 && quality > 0.7 ? 4_000_000 : 1_400_000) });
    assert.deepEqual(large.encoded.slice(0, 2), [
        { width: 1725, height: 2300, type: 'image/jpeg', quality: 0.85 }, { width: 1725, height: 2300, type: 'image/jpeg', quality: 0.7 }
    ]);
    const small = await run({ width: 900, height: 1200 });
    assert.deepEqual([small.encoded[0].width, small.encoded[0].height], [900, 1200]);
    const tiny = await run({ width: 300, height: 400 });
    assert.deepEqual([tiny.encoded[0].width, tiny.encoded[0].height], [600, 800]);
    const tooHeavy = await run({ sizeFor: () => 3_000_001 });
    assert.equal(tooHeavy.list().some((entry) => entry.includes('pages')), false);
});

test('when page 2 fails, page 1 is kept', async (context) => {
    for (const status of [401, 409, 413, 422, 429, 503, 'network']) {
        const browser = createBrowser(context);
        const { promise } = browser.start();
        browser.grant();
        await settle();
        browser.answerPage(1);
        await settle();
        const second = browser.requests.at(-1);
        if (status === 'network') second.fail();
        else second.answer(status, { error: { code: 'X' } });
        const outcome = await promise;
        assert.deepEqual([outcome.status, outcome.fields.first_name, outcome.fields.student_email], ['filled', 'AYLİN', null], String(status));
        assert.equal(browser.list().filter((entry) => entry.startsWith('POST /r1/pages')).length, 2, 'no page is sent twice');
    }
});

test('a page that is not the form gives nothing, and two different answers are not certain', async (context) => {
    const read = async (first, second) => {
        const browser = createBrowser(context);
        const { promise } = browser.start();
        browser.grant();
        await settle();
        browser.answerPage(1, first);
        await settle();
        browser.answerPage(2, second);
        return promise;
    };
    assert.deepEqual(await read({ ...PAGES[1], is_form: false }, { ...PAGES[2], is_form: false }), { status: 'unreadable' });
    const swapped = await read(PAGES[2], PAGES[1]);
    assert.deepEqual([swapped.fields.first_name, swapped.fields.student_number], ['AYLİN', '27012345678']);
    const different = await read(PAGES[1], { is_form: true, fields: { first_name: 'DENİZ', last_name: 'ÖRNEK' },
        cells: { anchors: [], items: [{ field: 'first_name', text: 'DENİZ' }, { field: 'last_name', text: 'ÖRNEK' }] } });
    assert.deepEqual([different.fields.first_name, different.fields.last_name], [null, 'ÖRNEK']);
});

test('when the PCs cannot read, the student goes on at once', async (context) => {
    for (const status of [503, 429, 'network']) {
        const browser = createBrowser(context);
        const { promise } = browser.start();
        await settle();
        if (status === 'network') browser.requests[0].fail();
        else browser.requests[0].answer(status, { error: { code: 'X' } });
        assert.deepEqual(await promise, { status: 'unavailable' });
        assert.deepEqual(browser.list(), ['POST ']);
    }
    const busy = createBrowser(context);
    const { promise } = busy.start();
    busy.grant({ estimated_wait_seconds: 40 });
    assert.deepEqual(await promise, { status: 'unavailable' }, 'a queue longer than the limit is not waited for');
    assert.deepEqual(busy.list(), ['POST ', 'DELETE /r1']);
});

test('after 45 seconds the read stops, frees its place and keeps what it has', async (context) => {
    const browser = createBrowser(context);
    context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { promise, result } = browser.start();
    browser.grant({ estimated_wait_seconds: null, estimated_page_seconds: null });
    await settle();
    context.mock.timers.tick(30_000);
    browser.answerPage(1);
    await settle();
    context.mock.timers.tick(14_999);
    await settle();
    assert.equal(result.value, null);
    context.mock.timers.tick(1);
    const outcome = await promise;
    assert.deepEqual([outcome.status, outcome.fields.first_name], ['filled', 'AYLİN']);
    assert.equal(browser.requests.find(({ path }) => path === '/r1/pages/2').options.signal.aborted, true);
    assert.equal(browser.list().filter((entry) => entry === 'DELETE /r1').length, 1);
});

test('a cancel or leaving the page frees the place in every phase and ignores late answers', async (context) => {
    const phases = {
        grant: async () => {},
        page1: async (browser) => { browser.grant(); },
        page2: async (browser) => { browser.grant(); await settle(); browser.answerPage(1); }
    };
    for (const [phase, advance] of Object.entries(phases)) {
        for (const isLeaving of [false, true]) {
            const browser = createBrowser(context);
            const controller = new AbortController();
            const { promise, stages } = browser.start({ signal: controller.signal });
            await settle();
            await advance(browser);
            await settle();
            const stagesBefore = stages.length;
            if (isLeaving) browser.window.dispatchEvent(new browser.window.Event('pagehide'));
            else controller.abort();
            const outcome = await promise;
            if (phase === 'grant') browser.grant();
            else browser.requests.at(-2).answer(200, { page: PAGES[1] });
            await settle();
            const ends = browser.requests.filter(({ method }) => method === 'DELETE');
            assert.deepEqual(ends.map(({ path, options }) => [path, options.keepalive]), [['/r1', true]], `${phase} ${isLeaving}`);
            if (!isLeaving) assert.deepEqual([outcome, stages.length], [{ status: 'unreadable' }, stagesBefore]);
        }
    }
});

test('page.cells verification runs while the next page is read, works for scanned PDFs, and falls back safely on errors', async (context) => {
    const dummyCells = {
        anchors: [[20, 20, 120, 40]],
        items: [{ field: 'first_name', text: 'AYLIN', quad: [[50, 100], [450, 100], [450, 140], [50, 140]] }]
    };

    // 1. Background execution on page 1 starts before page 2 finishes; an error leaves the address unconfirmed.
    const browser = createBrowser(context);
    const events = [];
    const { promise } = browser.start({
        checkCells: async (_src, cells) => {
            events.push(`check:${cells.tag}`);
            if (cells.tag === 'p2') throw new Error('decode failed');
            return { first_name: { value: 'AYLİN', isDotCertain: true } };
        }
    });
    await settle();
    browser.grant();
    await settle();
    browser.answerPage(1, { is_form: true, fields: { first_name: null, passport_number: 'N12345678' }, cells: { ...dummyCells, tag: 'p1' } });
    await settle();
    assert.deepEqual(events, ['check:p1']);
    browser.answerPage(2, { is_form: true, fields: { student_email: 'ornek@example.com' }, cells: { ...dummyCells, tag: 'p2' } });
    const photoOutcome = await promise;
    assert.deepEqual(photoOutcome, {
        status: 'filled',
        source: 'photo',
        fields: { first_name: 'AYLİN', passport_number: 'N12345678', student_email: null },
        dotCertainFields: ['first_name']
    });

    // 2. Scanned PDFs also pass a rendered page canvas to checkCells and destroy PDF resources cleanly.
    const pdfBrowser = createBrowser(context);
    let destroyed = 0;
    let renderedSources = 0;
    const pdfFile = new File(['%PDF-1.4'], 'scan.pdf', { type: 'application/pdf' });
    const loadPdfJs = async () => ({
        getDocument: () => ({
            promise: Promise.resolve({
                numPages: 2,
                getPage: async () => ({
                    view: [0, 0, 595, 842],
                    getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
                    render: () => ({ promise: Promise.resolve() })
                }),
                destroy: async () => { destroyed += 1; }
            })
        })
    });
    const pdfRun = pdfBrowser.start({
        loadPdfJs,
        checkCells: async (src) => {
            if (src.canvas && src.sentWidth > 0 && src.sentHeight > 0) renderedSources += 1;
            return {
                first_name: { value: 'AYLİN', isDotCertain: true },
                last_name: { value: null, isDotCertain: false }
            };
        }
    }, [pdfFile]);
    await settle();
    pdfBrowser.grant();
    await settle();
    pdfBrowser.answerPage(1, { is_form: true, fields: { first_name: null, last_name: 'YANLIŞ', passport_number: 'N12345678' }, cells: dummyCells });
    await settle();
    pdfBrowser.answerPage(2, { is_form: true, fields: { student_email: 'ornek@example.com' } });
    const pdfOutcome = await pdfRun.promise;
    await settle();
    assert.equal(renderedSources, 1);
    assert.equal(destroyed, 1);
    assert.deepEqual(pdfOutcome, {
        status: 'filled',
        source: 'photo',
        fields: { first_name: 'AYLİN', last_name: null, passport_number: 'N12345678', student_email: null },
        dotCertainFields: ['first_name']
    });
});

test('photo-path cell checks run on the serialized page queue without overlapping page preparation', async (context) => {
    const browser = createBrowser(context);
    let decodeCount = 0;
    let releasePage2 = null;
    const baseDecode = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async (file, options) => {
        decodeCount += 1;
        if (decodeCount === 2) {
            await new Promise((resolve) => { releasePage2 = resolve; });
        }
        return baseDecode(file, options);
    };
    let checkStarted = false;
    const dummyCells = {
        anchors: [[10, 10, 90, 30]],
        items: [{ field: 'first_name', text: 'İREM', quad: [[100, 10], [200, 10], [200, 30], [100, 30]] }]
    };
    const run = browser.start({
        checkCells: async () => {
            checkStarted = true;
            return { first_name: { value: 'İREM', isDotCertain: true } };
        }
    });
    await settle();
    browser.grant();
    await settle();
    // Page 2 preparation is now paused inside createImageBitmap; page 1's cell check must wait behind it.
    browser.answerPage(1, { is_form: true, fields: { first_name: null, passport_number: 'N12345678' }, cells: dummyCells });
    await settle();
    assert.equal(typeof releasePage2, 'function');
    assert.equal(checkStarted, false);
    releasePage2();
    await settle();
    assert.equal(checkStarted, true);
    browser.answerPage(2, { is_form: true, fields: { student_email: 'ornek@example.com' } });
    const outcome = await run.promise;
    assert.equal(outcome.fields.first_name, 'İREM');
    assert.deepEqual(outcome.dotCertainFields, ['first_name']);
});

test('names and the address need the picture\'s word for every dot and mark; numbers do not', async (context) => {
    const cells = { anchors: [], items: [{ field: 'first_name', text: 'AYLIN' }] };
    const fields = { first_name: 'AYLIN', last_name: 'ÖRNEK', student_email: 'ornek@example.com', passport_number: 'N12345678' };
    const read = async (outcome, pageFields = fields) => {
        const browser = createBrowser(context);
        const { promise } = browser.start({ checkCells: async () => outcome });
        browser.grant();
        await settle();
        browser.answerPage(1, { is_form: true, fields: pageFields, cells });
        await settle();
        browser.answerPage(2, { is_form: true, fields: {} });
        const result = await promise;
        return {
            fields: Object.fromEntries(Object.entries(result.fields).filter(([, value]) => value)),
            dotCertainFields: result.dotCertainFields ?? []
        };
    };
    assert.deepEqual(await read({}), { fields: { passport_number: 'N12345678' }, dotCertainFields: [] });
    assert.deepEqual(await read({ first_name: { value: 'AYLIN', isDotCertain: false } }), { fields: { passport_number: 'N12345678' }, dotCertainFields: [] });
    assert.deepEqual(await read({ first_name: { value: 'AYLİN', isDotCertain: true } }), { fields: { first_name: 'AYLİN', passport_number: 'N12345678' }, dotCertainFields: ['first_name'] });

    // Undecided names without Turkish dot/diacritic-sensitive characters are kept without dotCertain.
    const plainNames = { first_name: 'AHMET', last_name: 'MURAT', student_email: 'ornek@example.com', passport_number: 'N12345678' };
    assert.deepEqual(await read({}, plainNames), {
        fields: { first_name: 'AHMET', last_name: 'MURAT', passport_number: 'N12345678' },
        dotCertainFields: []
    });
    assert.deepEqual(await read({ first_name: { value: 'AHMET', isDotCertain: false } }, plainNames), {
        fields: { first_name: 'AHMET', last_name: 'MURAT', passport_number: 'N12345678' },
        dotCertainFields: []
    });

    // Explicit cell rejection (value: null) clears even a plain name; Turkish-sensitive names stay cleared when undecided.
    assert.deepEqual(await read({ first_name: { value: null, isDotCertain: false } }, plainNames), {
        fields: { last_name: 'MURAT', passport_number: 'N12345678' },
        dotCertainFields: []
    });
    for (const sensitive of ['AYLİN', 'DENIZ', 'ÖZLEM', 'ŞAHİN']) {
        assert.deepEqual(await read({}, { first_name: sensitive, student_email: 'ornek@example.com', passport_number: 'N12345678' }), {
            fields: { passport_number: 'N12345678' },
            dotCertainFields: []
        }, sensitive);
    }

    // E-mail still strictly requires isDotCertain === true.
    assert.deepEqual(await read({ student_email: { value: 'ornek@example.com', isDotCertain: false } }, plainNames), {
        fields: { first_name: 'AHMET', last_name: 'MURAT', passport_number: 'N12345678' },
        dotCertainFields: []
    });
});
