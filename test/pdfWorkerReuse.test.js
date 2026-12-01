import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { rolldown } from 'rolldown';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { getSharedPdfWorker, runTwoStageApplicationPreReview } from '../src/staff/preReviewRunner.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');
const STAFF_MAIN_SOURCE = readFileSync(new URL('../src/staff/main.js', import.meta.url), 'utf8');

function setGlobal(name, value) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    return () => {
        if (original) Object.defineProperty(globalThis, name, original);
        else delete globalThis[name];
    };
}

function createFakeCanvas(width, height) {
    const context = {
        getImageData(_x, _y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            data.fill(0);
            return { data };
        }
    };
    return {
        width,
        height,
        getContext: () => context,
        toBlob(callback) {
            callback(new Blob([`jpeg-${width}x${height}`], { type: 'image/jpeg' }));
        }
    };
}

function createFakePdfWorkerClass() {
    let createdCount = 0;
    class FakePDFWorker {
        constructor() {
            createdCount += 1;
            this.id = createdCount;
            this.destroyed = false;
        }
        destroy() {
            this.destroyed = true;
        }
    }
    return {
        FakePDFWorker,
        getCreatedCount: () => createdCount
    };
}

async function loadPdfJsBootstrapWithStubs() {
    const bootstrapPath = fileURLToPath(new URL('../src/staff/pdfjs-bootstrap.js', import.meta.url));
    const bundle = await rolldown({
        platform: 'browser',
        input: bootstrapPath,
        plugins: [{
            name: 'stub-pdfjs-dist',
            resolveId(source) {
                if (source === 'pdfjs-dist/legacy/build/pdf.mjs') return 'virtual:pdfjs-lib';
                if (source === 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url') return 'virtual:pdfjs-worker-url';
                return null;
            },
            load(id) {
                if (id === 'virtual:pdfjs-worker-url') {
                    return 'export default "/assets/pdf.worker.min-test.mjs";';
                }
                if (id === 'virtual:pdfjs-lib') {
                    return `
                        export const GlobalWorkerOptions = { workerSrc: '' };
                        export const createdWorkers = [];
                        export class PDFWorker {
                            constructor() {
                                this.id = createdWorkers.length + 1;
                                this.destroyed = false;
                                createdWorkers.push(this);
                            }
                            destroy() {
                                this.destroyed = true;
                            }
                        }
                        export function getDocument() {
                            return { promise: Promise.resolve({ numPages: 1 }) };
                        }
                    `;
                }
                return null;
            }
        }]
    });
    try {
        const { output } = await bundle.generate({ format: 'esm' });
        const directory = mkdtempSync(join(tmpdir(), 'pdfjs-bootstrap-test-'));
        const modulePath = join(directory, 'bootstrap.mjs');
        try {
            writeFileSync(modulePath, output[0].code);
            return await import(`${pathToFileURL(modulePath).href}?t=${Date.now()}`);
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    } finally {
        await bundle.close();
    }
}

test('pdfjs-bootstrap exports getSharedPdfWorker that lazily creates, reuses, and recreates only if destroyed', async (context) => {
    const fakeWindow = {};
    const restoreWindow = setGlobal('window', fakeWindow);
    context.after(restoreWindow);

    const bootstrap = await loadPdfJsBootstrapWithStubs();
    const lib = await bootstrap.pdfjsReady;

    assert.equal(fakeWindow.pdfjsLib, lib);
    assert.equal(lib.GlobalWorkerOptions.workerSrc, '/assets/pdf.worker.min-test.mjs');
    assert.equal(fakeWindow.__getSharedPdfWorker, bootstrap.getSharedPdfWorker);
    // Worker must be created lazily, not eagerly at module evaluation time.
    assert.equal(lib.createdWorkers.length, 0);

    const first = bootstrap.getSharedPdfWorker();
    const second = bootstrap.getSharedPdfWorker();
    assert.ok(first instanceof lib.PDFWorker);
    assert.equal(first, second);
    assert.equal(lib.createdWorkers.length, 1);

    first.destroyed = true;
    const third = bootstrap.getSharedPdfWorker();
    assert.notEqual(third, first);
    assert.equal(third.destroyed, false);
    assert.equal(lib.createdWorkers.length, 2);

    assert.equal(bootstrap.getSharedPdfWorker({ getDocument() {} }), undefined);
});

test('getSharedPdfWorker from preReviewRunner reuses one PDFWorker per library and recreates when destroyed', () => {
    const { FakePDFWorker, getCreatedCount } = createFakePdfWorkerClass();
    const lib = { PDFWorker: FakePDFWorker };

    const first = getSharedPdfWorker(lib);
    const second = getSharedPdfWorker(lib);
    assert.equal(first, second);
    assert.equal(getCreatedCount(), 1);

    first.destroyed = true;
    const recreated = getSharedPdfWorker(lib);
    assert.notEqual(recreated, first);
    assert.equal(getCreatedCount(), 2);

    assert.equal(getSharedPdfWorker({ getDocument() {} }), undefined);
    assert.equal(getSharedPdfWorker(null), undefined);
});

test('preReviewRunner passes a single shared PDFWorker across multiple PDFs and OCR reopen when PDFWorker exists', async () => {
    const { FakePDFWorker, getCreatedCount } = createFakePdfWorkerClass();
    const capturedOptions = [];
    const bytesByCode = new Map([
        ['passport', new TextEncoder().encode('PDF:passport')],
        ['student_certificate', new TextEncoder().encode('PDF:student_certificate')],
        ['residence_application_form', new TextEncoder().encode('PDF:residence_application_form')]
    ]);
    const pdfjsLib = {
        PDFWorker: FakePDFWorker,
        getDocument(options) {
            capturedOptions.push(options);
            const label = new TextDecoder().decode(options.data);
            // residence_application_form has no text layer so Stage 2 OCR reopens it too.
            const text = label.includes('residence_application_form')
                ? ''
                : 'İstanbul Topkapı Üniversitesi Öğrenci Belgesi Pasaport Metni 2026';
            return {
                promise: Promise.resolve({
                    numPages: 1,
                    getMetadata: async () => ({ info: { Creator: 'Scanner' }, metadata: null }),
                    getPage: async () => ({
                        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
                        getTextContent: async () => ({ items: text ? [{ str: text }] : [] }),
                        render: () => ({ promise: Promise.resolve() }),
                        cleanup() {}
                    }),
                    destroy: async () => {}
                })
            };
        }
    };
    const documents = [...bytesByCode.keys()].map((code) => ({
        code,
        revision_number: 1,
        scan_status: 'clean'
    }));
    const api = {
        async createArchiveManifest() {
            return {
                files: documents.map((doc) => ({
                    code: doc.code,
                    entry_name: `${doc.code}.pdf`,
                    media_type: 'application/pdf',
                    byte_size: bytesByCode.get(doc.code).byteLength
                }))
            };
        },
        async readArchiveFile(_applicationId, file) {
            return {
                ok: true,
                arrayBuffer: async () => bytesByCode.get(file.code).slice().buffer
            };
        }
    };

    const result = await runTwoStageApplicationPreReview({
        application: { id: 'app-worker-reuse-1', first_name: 'Ali', last_name: 'Yilmaz', passport_number: 'P123456' },
        documents,
        api,
        pdfjsLib,
        createCanvas: createFakeCanvas,
        ocrFetch: async () => '2026-11-1234567'
    });

    assert.equal(result.ocr_pages_used, 1);
    // 3 Stage-1 inspections + 1 Stage-2 OCR reopen = 4 getDocument calls, all sharing 1 PDFWorker.
    assert.equal(capturedOptions.length, 4);
    assert.equal(getCreatedCount(), 1);
    const sharedWorker = capturedOptions[0].worker;
    assert.ok(sharedWorker instanceof FakePDFWorker);
    assert.equal(sharedWorker.destroyed, false);
    for (const options of capturedOptions) {
        assert.equal(options.worker, sharedWorker);
    }
});

test('preReviewRunner still works cleanly when pdfjsLib mock has no PDFWorker', async () => {
    const capturedOptions = [];
    const bytes = new TextEncoder().encode('PDF:passport');
    const pdfjsLib = {
        getDocument(options) {
            capturedOptions.push(options);
            return {
                promise: Promise.resolve({
                    numPages: 1,
                    getMetadata: async () => ({ info: {}, metadata: null }),
                    getPage: async () => ({
                        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
                        getTextContent: async () => ({ items: [{ str: 'Pasaport numarası P123456 Ali Yilmaz 2026' }] }),
                        render: () => ({ promise: Promise.resolve() }),
                        cleanup() {}
                    }),
                    destroy: async () => {}
                })
            };
        }
    };
    const api = {
        async createArchiveManifest() {
            return {
                files: [{
                    code: 'passport',
                    entry_name: 'passport.pdf',
                    media_type: 'application/pdf',
                    byte_size: bytes.byteLength
                }]
            };
        },
        async readArchiveFile() {
            return { ok: true, arrayBuffer: async () => bytes.slice().buffer };
        }
    };

    await runTwoStageApplicationPreReview({
        application: { id: 'app-no-worker-1', first_name: 'Ali', last_name: 'Yilmaz', passport_number: 'P123456' },
        documents: [{ code: 'passport', revision_number: 1, scan_status: 'clean' }],
        api,
        pdfjsLib,
        createCanvas: createFakeCanvas
    });

    assert.equal(capturedOptions.length, 1);
    assert.equal('worker' in capturedOptions[0], false);
});

test('staff applicationsManager openPreview reuses one shared PDFWorker across PDF previews', async (context) => {
    const dom = new JSDOM(STAFF_HTML, { url: 'https://portal.test/yetkili/' });
    const document = dom.window.document;
    const root = document.getElementById('staff-applications-manager');
    const restoreDocument = setGlobal('document', document);
    context.after(() => {
        restoreDocument();
        dom.window.close();
    });

    const { FakePDFWorker, getCreatedCount } = createFakePdfWorkerClass();
    const capturedOptions = [];
    let taskDestroyCalls = 0;

    document.defaultView.HTMLCanvasElement.prototype.getContext = function getContext() {
        return { clearRect() {}, fillRect() {} };
    };
    document.defaultView.pdfjsLib = {
        PDFWorker: FakePDFWorker,
        getDocument(options) {
            capturedOptions.push(options);
            return {
                promise: Promise.resolve({
                    numPages: 1,
                    getPage: async () => ({
                        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
                        render: () => ({ promise: Promise.resolve(), cancel() {} })
                    })
                }),
                destroy: async () => {
                    taskDestroyCalls += 1;
                }
            };
        }
    };

    const queueItem = {
        id: 'app-preview-1',
        reference_number: 'ITU-1111-2222',
        student_number: '20260001',
        first_name: 'Test',
        last_name: 'Student',
        application_type: 'initial',
        status: 'under_review',
        created_at: '2026-10-01T10:00:00.000Z',
        updated_at: '2026-10-01T10:00:00.000Z'
    };
    const api = {
        async queryApplications() {
            return { items: [queueItem], pagination: { page: 1, page_size: 25, total_items: 1, total_pages: 1 } };
        },
        async readApplicationDetail() {
            return {
                application: queueItem,
                assignment: null,
                documents: [
                    { code: 'passport', label_key: 'documentPassport', required: true, revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean',
                        cleanup_status: null, filename: 'passport.pdf', access_available: true },
                    { code: 'student_certificate', label_key: 'documentStudentCertificate', required: true, revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean',
                        cleanup_status: null, filename: 'student-certificate.pdf', access_available: true }
                ]
            };
        },
        async createPreviewCapability(_applicationId, code) {
            return {
                blob: new Blob([`pdf-${code}`], { type: 'application/pdf' }),
                url: `blob:https://portal.test/${code}`,
                expires_at: new Date(Date.now() + 60_000).toISOString(),
                media_type: 'application/pdf',
                filename: `${code}.pdf`
            };
        }
    };

    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const previewButtons = root.querySelectorAll('[data-action="preview-document"]');
    assert.equal(previewButtons.length, 2);

    previewButtons[0].click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="close-document-preview"]').click();

    root.querySelectorAll('[data-action="preview-document"]')[1].click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="close-document-preview"]').click();

    assert.equal(capturedOptions.length, 2);
    assert.equal(taskDestroyCalls, 2);
    assert.equal(getCreatedCount(), 1);
    assert.ok(capturedOptions[0].worker instanceof FakePDFWorker);
    assert.equal(capturedOptions[0].worker, capturedOptions[1].worker);
    assert.equal(capturedOptions[0].worker.destroyed, false);
});

test('src/staff/main.js does not block DOMContentLoaded initialization with await import(./pdfjs-bootstrap.js)', () => {
    assert.doesNotMatch(
        STAFF_MAIN_SOURCE,
        /await\s+import\s*\(\s*['"]\.\/pdfjs-bootstrap\.js['"]\s*\)/,
        'src/staff/main.js must not block startup by awaiting ./pdfjs-bootstrap.js'
    );
    const domReadyIndex = STAFF_MAIN_SOURCE.indexOf("document.addEventListener('DOMContentLoaded'");
    const navIndex = STAFF_MAIN_SOURCE.indexOf('initWorkspaceNavigation()', domReadyIndex);
    const appsIndex = STAFF_MAIN_SOURCE.indexOf('initializeStaffApplicationsManager(', domReadyIndex);
    const warmUpIndex = STAFF_MAIN_SOURCE.indexOf('schedulePdfReaderWarmUp()', domReadyIndex);

    assert.ok(domReadyIndex !== -1, 'DOMContentLoaded handler must exist');
    assert.ok(navIndex > domReadyIndex, 'initWorkspaceNavigation must run inside DOMContentLoaded');
    assert.ok(appsIndex > navIndex, 'initializeStaffApplicationsManager must run inside DOMContentLoaded');
    assert.ok(warmUpIndex > appsIndex, 'PDF.js background warmup must be scheduled after core workspace initializers');
    assert.match(STAFF_MAIN_SOURCE, /import\(['"]\.\/pdfjs-bootstrap\.js['"]\)/);
    assert.match(STAFF_MAIN_SOURCE, /PDF okuyucu yüklenemedi\. PDF belgeleri için sayfayı yenileyip tekrar deneyin\./);
});
