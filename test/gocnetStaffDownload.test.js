import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { PDFDocument } from 'pdf-lib';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';

const FORM_NUMBER = '2026-12-1234567';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const APPLICATION = {
    id: 'app-1',
    status: 'approved_for_processing',
    submitted_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    student_number: '20260001',
    first_name: 'Çağrı',
    last_name: 'Yılmaz',
    passport_number: 'P12345',
    phone: '+905321234567'
};

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createSamplePdfBytes() {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    return doc.save();
}

async function waitForSelector(root, selector, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const element = root.querySelector(selector);
        if (element) return element;
        await sleep(10);
    }
    throw new Error(`Timed out waiting for ${selector}`);
}

async function waitForSettledStatus(root, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const status = root.querySelector('.staff-gocnet-transfer-status');
        const button = root.querySelector('[data-action="gocnet-transfer"]');
        if (status && button && !button.disabled) return status.textContent;
        await sleep(10);
    }
    throw new Error('Timed out waiting for GöçNet fast query status');
}

function setupDomEnvironment({ formText }) {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://staff.example.test/applications'
    });
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    Object.defineProperty(dom.window, 'crypto', { value: globalThis.crypto, configurable: true });
    dom.window.scrollTo = () => {};
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({});
    dom.window.pdfjsLib = {
        getDocument: () => ({
            promise: Promise.resolve({
                numPages: 1,
                getPage: async () => ({
                    getTextContent: async () => ({ items: [{ str: formText }] }),
                    getViewport: () => ({ width: 100, height: 100 }),
                    render: () => ({ promise: Promise.resolve() })
                })
            }),
            destroy: async () => {}
        })
    };
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    return {
        dom,
        root: dom.window.document.getElementById('root'),
        cleanup() {
            globalThis.window = prevWindow;
            globalThis.document = prevDocument;
            dom.window.close();
        }
    };
}

function createMockApi(application, pdfBytes, writes) {
    return {
        async queryApplications() {
            return {
                items: [application],
                pagination: { page: 1, total_pages: 1, total_items: 1 }
            };
        },
        async readApplicationDetail() {
            return {
                application,
                documents: [{
                    code: 'residence_application_form',
                    required: true,
                    access_available: true,
                    revision_number: 1,
                    scan_status: 'clean'
                }]
            };
        },
        async createArchiveManifest() {
            return {
                files: [{
                    code: 'residence_application_form',
                    expected_revision_number: 1,
                    object_identity: 'a'.repeat(64),
                    media_type: 'application/pdf',
                    byte_size: pdfBytes.byteLength,
                    entry_name: '01-residence_application_form.pdf'
                }]
            };
        },
        async readArchiveFile() {
            return {
                ok: true,
                body: true,
                blob: async () => new Blob([pdfBytes], { type: 'application/pdf' })
            };
        },
        // Fast query must not reach these write endpoints; any call is recorded for the assertions.
        async createGocnetAttempt(applicationId, body) {
            writes.push({ method: 'createGocnetAttempt', applicationId, body });
            return { attemptId: body.attemptId };
        },
        async recordGocnetEvent(applicationId, attemptId, body) {
            writes.push({ method: 'recordGocnetEvent', applicationId, attemptId, body });
            return { ok: true };
        }
    };
}

/** Answers the extension's CHECK_GOCNET_TRANSFER requests by phase; every other action gets an unknown state. */
function respondWith({ history, form }) {
    return ({ action, phase }) => {
        if (action !== 'CHECK_GOCNET_TRANSFER') return { state: 'unknown' };
        return phase === 'history' ? history : form;
    };
}

const FRESH_RECORD = respondWith({
    history: { state: 'no_match', yoksisTabId: 42 },
    form: { state: 'student_data_filled', yoksisTabId: 42 }
});

function installExtensionStub(env, respond) {
    const requests = [];
    const originalPostMessage = env.dom.window.postMessage.bind(env.dom.window);
    env.dom.window.postMessage = (message, targetOrigin) => {
        if (message?.source === 'WEB_APP' && message.payload) {
            const payload = message.payload;
            requests.push(payload);
            const response = respond(payload);
            queueMicrotask(() => {
                env.dom.window.dispatchEvent(new env.dom.window.MessageEvent('message', {
                    source: env.dom.window,
                    origin: env.dom.window.location.origin,
                    data: { source: 'EXTENSION', type: 'RESPONSE', action: payload.action, requestId: payload.requestId, response }
                }));
            });
            return;
        }
        originalPostMessage(message, targetOrigin);
    };
    return requests;
}

async function createHarness({ application = APPLICATION, formText = `Kayıt Numarası: ${FORM_NUMBER}`, respond = FRESH_RECORD } = {}) {
    const pdfBytes = await createSamplePdfBytes();
    const env = setupDomEnvironment({ formText });
    const requests = installExtensionStub(env, respond);
    const writes = [];
    const downloads = [];
    const objectUrls = [];
    const originalCreateObjectUrl = URL.createObjectURL;
    URL.createObjectURL = (...args) => {
        objectUrls.push(args);
        return 'blob:staff-test';
    };
    initializeStaffApplicationsManager(env.root, createMockApi(application, pdfBytes, writes), {
        downloadPdfFile(file, filename) {
            downloads.push({ file, filename });
        }
    });
    env.dom.window.document.dispatchEvent(new env.dom.window.CustomEvent('workspace:view-changed', {
        detail: { viewName: 'applications' }
    }));
    await waitForSelector(env.root, '[data-action="gocnet-transfer"]');
    return {
        env,
        requests,
        writes,
        downloads,
        objectUrls,
        clickFastQuery() {
            env.root.querySelector('[data-action="gocnet-transfer"]').click();
            return waitForSettledStatus(env.root);
        },
        cleanup() {
            URL.createObjectURL = originalCreateObjectUrl;
            env.cleanup();
        }
    };
}

/** Makes the form look unreadable: no text number, and OCR returns nothing, so the correction dialog opens. */
function stubUnreadableForm(env) {
    env.dom.window.HTMLCanvasElement.prototype.toBlob = function toBlob(callback) {
        callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
    };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify({ responses: [{ textAnnotations: [] }] }), {
        headers: { 'Content-Type': 'application/json' }
    });
    return () => {
        globalThis.fetch = originalFetch;
    };
}

function submitCorrection(env, dialog, value) {
    dialog.querySelector('input').value = value;
    dialog.querySelector('form').dispatchEvent(new env.dom.window.Event('submit', { cancelable: true }));
}

test('GöçNet’e aktar runs fast query only: reads the form number, checks history then the YÖKSİS form, and writes or downloads nothing', async () => {
    const harness = await createHarness();
    try {
        const status = await harness.clickFastQuery();
        assert.equal(status, 'YÖKSİS formu dolduruldu; kontrol edip işlemi tamamlayabilirsiniz.');
        assert.deepEqual(harness.requests.map((request) => [request.action, request.phase]), [
            ['CHECK_GOCNET_TRANSFER', 'history'],
            ['CHECK_GOCNET_TRANSFER', 'form']
        ]);
        assert.deepEqual([...new Set(harness.requests.map((request) => request.applicationNumber))], [FORM_NUMBER]);
        assert.match(harness.requests[0].attemptId, UUID_V4);
        assert.equal(harness.requests[1].attemptId, harness.requests[0].attemptId);
        assert.equal(harness.requests.some((request) => 'pdfBase64' in request), false);
        assert.deepEqual(harness.writes, [], 'fast query must not create an attempt or record events');
        assert.deepEqual(harness.downloads, [], 'fast query must not download any PDF');
        assert.deepEqual(harness.objectUrls, [], 'fast query must not create object URLs');
    } finally {
        harness.cleanup();
    }
});

test('fast query does not need the student name or passport, since it never merges the PDFs', async () => {
    const harness = await createHarness({ application: { ...APPLICATION, first_name: '', passport_number: '' } });
    try {
        const status = await harness.clickFastQuery();
        assert.equal(status, 'YÖKSİS formu dolduruldu; kontrol edip işlemi tamamlayabilirsiniz.');
        assert.equal(harness.requests.length, 2);
        assert.deepEqual(harness.downloads, []);
        assert.deepEqual(harness.writes, []);
    } finally {
        harness.cleanup();
    }
});

test('fast query stops at history when YÖKSİS already has a record for the student', async () => {
    const harness = await createHarness({
        respond: respondWith({
            history: { state: 'existing_record', yoksisTabId: 42 },
            form: { state: 'unknown' }
        })
    });
    try {
        const status = await harness.clickFastQuery();
        assert.equal(status, 'Mevcut GöçNet kaydı bulundu; otomatik işlem durdu.');
        assert.deepEqual(harness.requests.map((request) => request.phase), ['history']);
        assert.deepEqual(harness.writes, []);
        assert.deepEqual(harness.downloads, []);
    } finally {
        harness.cleanup();
    }
});

test('fast query stops after the form check when the YÖKSİS form reports an existing record', async () => {
    const harness = await createHarness({
        respond: respondWith({
            history: { state: 'no_match', yoksisTabId: 42 },
            form: { state: 'existing_record', yoksisTabId: 42 }
        })
    });
    try {
        const status = await harness.clickFastQuery();
        assert.equal(status, 'YÖKSİS kayıt sorgusu mevcut kaydı gösterdi; işlem durdu.');
        assert.deepEqual(harness.requests.map((request) => request.phase), ['history', 'form']);
        assert.deepEqual(harness.writes, []);
    } finally {
        harness.cleanup();
    }
});

test('fast query refuses a form filled in a different YÖKSİS tab than the history check used', async () => {
    const harness = await createHarness({
        respond: respondWith({
            history: { state: 'no_match', yoksisTabId: 42 },
            form: { state: 'student_data_filled', yoksisTabId: 43 }
        })
    });
    try {
        const status = await harness.clickFastQuery();
        assert.equal(status, 'YÖKSİS sekmesi değişti; form doldurma durduruldu. Tekrar deneyin.');
        assert.deepEqual(harness.requests.map((request) => request.phase), ['history', 'form']);
    } finally {
        harness.cleanup();
    }
});

test('fast query asks staff for the number when the form is unreadable, and stops when they cancel', async () => {
    const harness = await createHarness({ formText: 'Başvuru formu' });
    const restoreFetch = stubUnreadableForm(harness.env);
    const doc = harness.env.dom.window.document;
    try {
        const statusPromise = harness.clickFastQuery();
        const dialog = await waitForSelector(doc, '.staff-gocnet-correction-dialog');
        assert.match(dialog.textContent, /Başvuru kayıt numarasını doğrulayın/);
        [...dialog.querySelectorAll('button')].find((button) => button.textContent === 'İptal').click();
        assert.equal(await statusPromise, 'GöçNet sorgusu personel tarafından iptal edildi.');
        assert.equal(harness.requests.length, 0, 'no YÖKSİS request may be sent after cancel');
        assert.deepEqual(harness.writes, []);
        assert.deepEqual(harness.downloads, []);
    } finally {
        restoreFetch();
        harness.cleanup();
    }
});

test('a number typed by staff must be a valid registration number, and that number drives the YÖKSİS checks', async () => {
    const harness = await createHarness({ formText: 'Başvuru formu' });
    const restoreFetch = stubUnreadableForm(harness.env);
    const doc = harness.env.dom.window.document;
    try {
        const statusPromise = harness.clickFastQuery();
        submitCorrection(harness.env, await waitForSelector(doc, '.staff-gocnet-correction-dialog'), '2026-1');
        // The rejected value re-opens the dialog with the validation message instead of querying YÖKSİS.
        const retryDialog = await waitForSelector(doc, '.staff-gocnet-correction-dialog');
        assert.match(retryDialog.querySelector('#gocnet-number-help').textContent, /Geçerli bir kayıt numarası girin/);
        assert.equal(harness.requests.length, 0);
        submitCorrection(harness.env, retryDialog, '2026-05-7654321');
        assert.equal(await statusPromise, 'YÖKSİS formu dolduruldu; kontrol edip işlemi tamamlayabilirsiniz.');
        assert.deepEqual(harness.requests.map((request) => [request.phase, request.applicationNumber]), [
            ['history', '2026-05-7654321'],
            ['form', '2026-05-7654321']
        ]);
        assert.deepEqual(harness.writes, []);
        assert.deepEqual(harness.downloads, []);
    } finally {
        restoreFetch();
        harness.cleanup();
    }
});
