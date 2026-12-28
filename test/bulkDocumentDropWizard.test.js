import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { PDFDocument } from 'pdf-lib';
import { initializeApplicationWizard } from '../src/public/applicationWizard.js';
import { createBulkDocumentTextReader, createBulkDocumentThumbnailReader } from '../src/public/bulkDocumentText.js';
import { SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';

const TEST_PRIVACY_NOTICE = Object.freeze({
    available: true,
    version: 'test-approved-v1',
    content_by_locale: Object.freeze(Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Notice (${locale})`])))
});

function createDom(context, lang = 'tr') {
    const dom = new JSDOM(`<!doctype html><html lang="${lang}"><body><section></section></body></html>`, {
        url: 'https://portal.test/'
    });
    context.after(() => dom.window.close());
    return {
        window: dom.window,
        document: dom.window.document,
        root: dom.window.document.querySelector('section')
    };
}

function makeFile(window, name, type = 'application/pdf', bytes = new Uint8Array([37, 80, 68, 70])) {
    return new window.File([bytes], name, { type });
}

async function makeRealPdfFile(window, name, pages = 1) {
    const pdf = await PDFDocument.create();
    for (let index = 0; index < pages; index += 1) {
        pdf.addPage([595, 842]);
    }
    const bytes = await pdf.save();
    return new window.File([bytes], name, { type: 'application/pdf' });
}

async function settle(turns = 8) {
    for (let i = 0; i < turns; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

function dispatchDrop(window, dropZone, files) {
    const dropEvent = new window.Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', { value: { files } });
    dropZone.dispatchEvent(dropEvent);
}

function createSampleRequirements() {
    return [
        {
            code: 'passport',
            required: true,
            label_key: 'documentPassport',
            description_key: 'documentPassportHelp',
            accepted_media_types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
            max_byte_size: 10 * 1024 * 1024,
            filename: null,
            upload_status: null,
            revision_number: null,
            revision_status: null,
            scan_status: null,
            cleanup_status: null
        },
        {
            code: 'student_certificate',
            required: true,
            label_key: 'documentStudentCertificate',
            description_key: 'documentStudentCertificateHelp',
            accepted_media_types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
            max_byte_size: 10 * 1024 * 1024,
            filename: null,
            upload_status: null,
            revision_number: null,
            revision_status: null,
            scan_status: null,
            cleanup_status: null
        },
        {
            code: 'photographs',
            required: true,
            label_key: 'documentPhotographs',
            description_key: 'documentPhotographsHelp',
            accepted_media_types: ['image/jpeg', 'image/png'],
            max_byte_size: 10 * 1024 * 1024,
            filename: null,
            upload_status: null,
            revision_number: null,
            revision_status: null,
            scan_status: null,
            cleanup_status: null
        }
    ];
}

function createDraftApplication(overrides = {}) {
    return {
        status: 'draft',
        wizard_step: 1,
        lock_version: 1,
        application_type: 'initial',
        final_document_policy: 1,
        address_evidence_type: 'rental_contract',
        student_number: '20260001',
        first_name: 'Ayşe',
        last_name: 'Yılmaz',
        passport_number: 'P123456',
        nationality: 'Turkish',
        date_of_birth: '2000-01-01',
        student_email: 'ayse@example.edu',
        student_phone: '+905551112233',
        is_under_18: 0,
        fingerprint_status: 'registered',
        fingerprint_code: 'FP-100',
        contact_acknowledgement: { current_version: 'v1', accepted_current: true },
        declaration: { current_version: 'ack-v1', content_key: 'studentInformationAcknowledgement', accepted_current: false },
        ...overrides
    };
}

function createMockPdfJs(pageMapByFirstByte = new Map()) {
    const calls = { loadCount: 0, pagesRequested: [], destroyCount: 0, pageCleanups: 0, renderedViewports: [] };
    const loadPdfJs = async () => {
        calls.loadCount += 1;
        return {
            getDocument({ data }) {
                const key = data[0];
                const pages = pageMapByFirstByte.get(key) || [];
                const pdf = {
                    numPages: pages.length,
                    async getPage(pageNumber) {
                        calls.pagesRequested.push(pageNumber);
                        const items = pages[pageNumber - 1] || [];
                        return {
                            async getTextContent() {
                                return { items };
                            },
                            getViewport({ scale }) {
                                return { width: 600 * scale, height: 800 * scale };
                            },
                            render({ viewport }) {
                                calls.renderedViewports.push({ pageNumber, width: viewport.width, height: viewport.height });
                                return { promise: Promise.resolve() };
                            },
                            cleanup() {
                                calls.pageCleanups += 1;
                            }
                        };
                    },
                    async destroy() {
                        calls.destroyCount += 1;
                    }
                };
                return { promise: Promise.resolve(pdf), async destroy() {} };
            }
        };
    };
    return { loadPdfJs, calls };
}

test('createBulkDocumentTextReader extracts per-page PDF text up to 60 pages, reconstructs Turkish text, and skips images without loading pdfjs', async (context) => {
    const { window } = createDom(context);
    const largePages = Array.from({ length: 65 }, (_, index) => [{ str: `Page ${index + 1}` }]);
    const { loadPdfJs, calls } = createMockPdfJs(new Map([
        [1, [
            [
                { str: 'YÜKSEKÖ', transform: [10, 0, 0, 10, 10, 700], width: 45 },
                { str: 'ĞRETİM', transform: [10, 0, 0, 10, 55, 700], width: 40 },
                { str: 'KURULU', transform: [10, 0, 0, 10, 102, 700], width: 45 }
            ],
            [{ str: 'İstanbul Topkapı Üniversitesi Öğrenci Belgesi' }],
            [{ str: 'Aktif Öğrenci 2026-2027' }],
            [{ str: 'Page 4 text' }],
            [{ str: 'Page 5 text' }]
        ]],
        [2, largePages]
    ]));
    const readFileText = createBulkDocumentTextReader({ loadPdfJs });

    // Image & non-PDF files must return { text: '' } without loading pdfjs
    const jpgResult = await readFileText(makeFile(window, 'passport.jpg', 'image/jpeg', new Uint8Array([1, 2, 3])));
    const pngResult = await readFileText(makeFile(window, 'scan.png', 'image/png', new Uint8Array([1, 2, 3])));
    const txtResult = await readFileText(makeFile(window, 'notes.txt', 'text/plain', new Uint8Array([1, 2, 3])));
    assert.deepEqual(jpgResult, { text: '' });
    assert.deepEqual(pngResult, { text: '' });
    assert.deepEqual(txtResult, { text: '' });
    assert.equal(calls.loadCount, 0);

    // 5-page PDF: loads pdfjs lazily and returns per-page texts
    const pdfResult = await readFileText(makeFile(window, 'student.pdf', 'application/pdf', new Uint8Array([1, 2, 3])));
    assert.equal(calls.loadCount, 1);
    assert.deepEqual(calls.pagesRequested, [1, 2, 3, 4, 5]);
    assert.equal(calls.destroyCount, 1);
    assert.equal(pdfResult.pageCount, 5);
    assert.equal(pdfResult.truncated, false);
    assert.equal(pdfResult.pageTexts.length, 5);
    assert.match(pdfResult.pageTexts[0], /YÜKSEKÖĞRETİM KURULU/);
    assert.match(pdfResult.text, /İstanbul Topkapı Üniversitesi/);
    assert.match(pdfResult.pageTexts[4], /Page 5 text/);

    // 65-page PDF: capped at 60 pages and marked truncated
    calls.pagesRequested.length = 0;
    const largeResult = await readFileText(makeFile(window, 'large.pdf', 'application/pdf', new Uint8Array([2, 2, 3])));
    assert.equal(calls.loadCount, 1);
    assert.equal(calls.pagesRequested.length, 60);
    assert.equal(calls.destroyCount, 2);
    assert.equal(largeResult.pageCount, 65);
    assert.equal(largeResult.truncated, true);
    assert.equal(largeResult.pageTexts.length, 60);
    assert.doesNotMatch(largeResult.text, /Page 61/);
});

test('createBulkDocumentThumbnailReader renders ~120px thumbnails lazily and releases canvases and pdfjs documents', async (context) => {
    const { window } = createDom(context);
    const { loadPdfJs, calls } = createMockPdfJs(new Map([
        [7, [[{ str: 'p1' }], [{ str: 'p2' }]]]
    ]));
    const createdCanvases = [];
    const fakeDocument = {
        createElement(tag) {
            if (tag !== 'canvas') return null;
            const canvas = {
                width: 0,
                height: 0,
                getContext: () => ({}),
                toDataURL: () => `data:image/jpeg;base64,w-${canvas.width}`
            };
            createdCanvases.push(canvas);
            return canvas;
        }
    };

    const renderThumbnails = createBulkDocumentThumbnailReader({ loadPdfJs });
    const received = [];
    const map = await renderThumbnails(makeFile(window, 'scan.pdf', 'application/pdf', new Uint8Array([7, 1])), [1, 2], {
        document: fakeDocument,
        onThumbnail: (pageNumber, url) => received.push([pageNumber, url])
    });

    assert.equal(calls.loadCount, 1);
    assert.equal(calls.destroyCount, 1);
    assert.equal(calls.pageCleanups, 2);
    assert.deepEqual(calls.renderedViewports, [
        { pageNumber: 1, width: 120, height: 160 },
        { pageNumber: 2, width: 120, height: 160 }
    ]);
    assert.equal(map.get(1), 'data:image/jpeg;base64,w-120');
    assert.equal(received.length, 2);
    // Every temporary canvas is zeroed out after use
    assert.ok(createdCanvases.every((c) => c.width === 0 && c.height === 0));
});

test('mounts bulk drop only on documents step with localized requirements and destroys it on re-render and step change', async (context) => {
    const { window, document, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 1 });
    const requirements = createSampleRequirements();
    const { loadPdfJs, calls } = createMockPdfJs();
    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(patch) { Object.assign(application, patch); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; }
    };

    const state = await initializeApplicationWizard(root, api, { loadPdfJs });
    assert.equal(state.step, 1);
    assert.equal(root.querySelector('.bulk-drop'), null);
    assert.equal(state.bulkDropController, null);
    assert.equal(calls.loadCount, 0);

    // Advance to step 2 (documents)
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    assert.equal(state.step, 2);
    assert.equal(calls.loadCount, 0, 'pdfjs must not load when documents step renders');
    const bulkRoot = root.querySelector('[data-bulk-document-drop] section.bulk-drop');
    assert.ok(bulkRoot);
    assert.equal(bulkRoot.lang, 'tr');
    assert.ok(state.bulkDropController);

    // Add an image so we can verify locale change destroys the previous instance cleanly and re-renders localized options
    const photo = makeFile(window, 'unknown.jpg', 'image/jpeg');
    dispatchDrop(window, bulkRoot.querySelector('[data-drop-zone]'), [photo]);
    await settle();
    assert.equal(calls.loadCount, 0, 'pdfjs must not load when only an image is dropped');
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    assert.equal(root.querySelector('[data-bulk-select]').value, '');

    const selectOptionsTr = [...root.querySelectorAll('[data-bulk-select] option')].map((opt) => ({
        value: opt.value,
        label: opt.textContent
    }));
    assert.deepEqual(selectOptionsTr, [
        { value: '', label: '— Belge kutusu seçin —' },
        { value: 'passport', label: 'Pasaport ve Vize' },
        { value: 'student_certificate', label: 'Öğrenci belgesi' },
        { value: 'photographs', label: 'Biyometrik fotoğraflar (2 adet)' }
    ]);

    // Switch locale to English -> previous controller destroyed, new one mounted in English
    const previousController = state.bulkDropController;
    document.documentElement.lang = 'en';
    document.dispatchEvent(new window.Event('public:locale-changed'));
    assert.notEqual(state.bulkDropController, previousController);
    assert.equal(root.querySelector('section.bulk-drop').lang, 'en');
    assert.equal(root.querySelector('.bulk-drop-title').textContent, 'Drop all your documents here');

    // Leave step 2 via Previous -> bulk drop destroyed
    root.querySelector('[data-action="previous"]').click();
    await settle();
    assert.equal(state.step, 1);
    assert.equal(root.querySelector('.bulk-drop'), null);
    assert.equal(state.bulkDropController, null);

    // Return to step 2 with finalized docs -> mounted, then advance to step 3 (review) -> destroyed
    requirements.forEach((req) => {
        req.filename = `${req.code}.pdf`;
        req.upload_status = 'finalized';
        req.revision_number = 1;
        req.revision_status = 'submitted';
        req.scan_status = 'clean';
    });
    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(state.step, 2);
    assert.ok(root.querySelector('section.bulk-drop'));

    root.querySelector('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(state.step, 3);
    assert.equal(root.querySelector('.bulk-drop'), null);
    assert.equal(state.bulkDropController, null);
});

test('pdfjs lazy-loads only on first PDF drop, images stay unmatched, and onAssign uploads via the per-slot uploader', async (context) => {
    const { window, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 2 });
    const requirements = createSampleRequirements().slice(0, 2); // passport + student_certificate
    const uploadedCalls = [];
    const { loadPdfJs, calls } = createMockPdfJs(new Map([
        [10, [[{ str: 'YÜKSEKÖĞRETİM KURULU ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027' }]]],
        [20, [[{ str: 'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00' }]]]
    ]));

    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async updateCurrentApplication(patch) { Object.assign(application, patch); return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; },
        async createStudentDocumentUploadIntent(code, file) {
            uploadedCalls.push({ code, fileName: file.name, type: file.type });
            return { upload: { intent_id: `intent-${code}`, method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
        },
        async putStudentDocumentDirect(upload, file, options) {
            options.onProgress(100);
            return { ok: true };
        },
        async finalizeStudentDocumentUpload(intentId) {
            const code = intentId.replace('intent-', '');
            const req = requirements.find((entry) => entry.code === code);
            if (req) {
                req.filename = `${code}.pdf`;
                req.upload_status = 'finalized';
                req.revision_number = 1;
                req.revision_status = 'submitted';
                req.scan_status = 'pending';
            }
            return { code, revision_number: 1 };
        }
    };

    const state = await initializeApplicationWizard(root, api, { loadPdfJs });
    assert.equal(state.step, 2);
    assert.equal(calls.loadCount, 0);

    const dropZone = root.querySelector('[data-drop-zone]');
    const imageFile = makeFile(window, 'passport-photo.jpg', 'image/jpeg', new Uint8Array([99, 1]));
    dispatchDrop(window, dropZone, [imageFile]);
    await settle();

    // Image must stay unmatched and never load pdfjs
    assert.equal(calls.loadCount, 0);
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    assert.equal(root.querySelector('[data-group="matched"]'), null);

    // Drop two PDFs -> pdfjs lazy-loads now and matches both requirements
    const studentPdf = makeFile(window, 'doc-a.pdf', 'application/pdf', new Uint8Array([10, 1]));
    const passportPdf = makeFile(window, 'doc-b.pdf', 'application/pdf', new Uint8Array([20, 1]));
    dispatchDrop(window, dropZone, [studentPdf, passportPdf]);
    await settle();

    assert.equal(calls.loadCount, 1);
    assert.equal(root.querySelectorAll('[data-group="matched"] .bulk-drop-item').length, 2);
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    assert.equal(uploadedCalls.length, 0, 'nothing uploaded until user confirms');

    // Confirm assignments -> routed through per-slot uploader
    root.querySelector('[data-action="confirm-assignments"]').click();
    await settle(16);

    assert.deepEqual(uploadedCalls, [
        { code: 'passport', fileName: 'doc-b.pdf', type: 'application/pdf' },
        { code: 'student_certificate', fileName: 'doc-a.pdf', type: 'application/pdf' }
    ]);

    // Slot cards reflect completed upload, readiness & Continue update, unmatched image stays in bulk list
    assert.equal(state.uploads.passport.state, 'complete');
    assert.equal(state.uploads.student_certificate.state, 'complete');
    assert.equal(root.querySelector('[data-document-code="passport"] .document-upload-status').dataset.status, 'success');
    assert.equal(root.querySelector('[data-document-code="student_certificate"] .document-upload-status').dataset.status, 'success');
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);
    assert.equal(root.querySelectorAll('[data-group="unmatched"] .bulk-drop-item').length, 1);
    assert.equal(root.querySelector('.bulk-drop-status').textContent, '2 belge ilgili kutuya aktarıldı.');
});

test('a slot chosen for one dropped file is not offered to the others, so only that file uploads to it', async (context) => {
    const { window, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 2 });
    const requirements = [createSampleRequirements()[0]]; // passport accepts PDF + images
    let uploadedFile = null;
    const { loadPdfJs } = createMockPdfJs();

    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; },
        async createStudentDocumentUploadIntent(code, file) {
            assert.equal(code, 'passport');
            uploadedFile = file;
            return { upload: { intent_id: 'intent-merged', method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
        },
        async putStudentDocumentDirect() { return { ok: true }; },
        async finalizeStudentDocumentUpload() {
            requirements[0].filename = 'combined-document.pdf';
            requirements[0].upload_status = 'finalized';
            requirements[0].revision_number = 1;
            requirements[0].revision_status = 'submitted';
            requirements[0].scan_status = 'pending';
            return { code: 'passport', revision_number: 1 };
        }
    };

    const state = await initializeApplicationWizard(root, api, { loadPdfJs });
    const pdf1 = await makeRealPdfFile(window, 'page1.pdf', 1);
    const pdf2 = await makeRealPdfFile(window, 'page2.pdf', 2);
    dispatchDrop(window, root.querySelector('[data-drop-zone]'), [pdf1, pdf2]);
    await settle();

    // Assign the first PDF to passport; the second file's list no longer offers passport (owner decision 2026-12-09)
    const fileIds = [...root.querySelectorAll('[data-bulk-select]')].map((el) => el.dataset.fileId);
    const firstSelect = root.querySelector(`[data-bulk-select][data-file-id="${fileIds[0]}"]`);
    firstSelect.value = 'passport';
    firstSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
    const secondSelect = root.querySelector(`[data-bulk-select][data-file-id="${fileIds[1]}"]`);
    assert.equal([...secondSelect.options].some((option) => option.value === 'passport'), false);

    root.querySelector('[data-action="confirm-assignments"]').click();
    await settle(20);

    assert.equal(uploadedFile?.type, 'application/pdf');
    assert.equal((await PDFDocument.load(await uploadedFile.arrayBuffer())).getPageCount(), 1);
    assert.equal(state.uploads.passport.state, 'complete');
    const waiting = () => root.querySelector('[data-bulk-select]');
    const isOffered = () => [...waiting().options].some((option) => option.value === 'passport');
    assert.equal(waiting().dataset.fileId, fileIds[1], 'the other file is still there');
    assert.equal(isOffered(), false, 'the uploaded passport is not offered any more');
    api.deleteStudentDocument = async () => {
        Object.assign(requirements[0], { filename: null, upload_status: null, revision_number: null, revision_status: null, scan_status: null });
    };
    root.querySelector('[data-action="document-delete"]').click();
    await settle(20);
    assert.equal(isOffered(), true, 'after a delete it is offered again');
    const input = root.querySelector('.application-document-card input[type="file"]');
    Object.defineProperty(input, 'files', { value: [pdf1], configurable: true });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    await settle(20);
    assert.equal(state.uploads.passport.state, 'complete');
    assert.equal(isOffered(), false, 'an upload in its own box counts too');
});

test('both photos may target the photo slot; an image-only photo slot keeps the first and reports the rest, and per-slot upload keeps working', async (context) => {
    const { window, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 2 });
    const requirements = [
        createSampleRequirements()[0], // passport (multi-file)
        createSampleRequirements()[2]  // photographs (image/jpeg, image/png only -> single-file)
    ];
    const uploadedCalls = [];
    const { loadPdfJs } = createMockPdfJs();

    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; },
        async createStudentDocumentUploadIntent(code, file) {
            uploadedCalls.push({ code, fileName: file.name });
            return { upload: { intent_id: `intent-${code}`, method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
        },
        async putStudentDocumentDirect() { return { ok: true }; },
        async finalizeStudentDocumentUpload(intentId) {
            const code = intentId.replace('intent-', '');
            const req = requirements.find((entry) => entry.code === code);
            if (req) {
                req.filename = `${code}.jpg`;
                req.upload_status = 'finalized';
                req.revision_number = 1;
                req.revision_status = 'submitted';
                req.scan_status = 'pending';
            }
            return { code, revision_number: 1 };
        }
    };

    const state = await initializeApplicationWizard(root, api, { loadPdfJs });
    const img1 = makeFile(window, 'bio1.jpg', 'image/jpeg', new Uint8Array([1, 2, 3]));
    const img2 = makeFile(window, 'bio2.jpg', 'image/jpeg', new Uint8Array([4, 5, 6]));
    dispatchDrop(window, root.querySelector('[data-drop-zone]'), [img1, img2]);
    await settle();

    // The photo slot is exempt from "one slot per file" (owner review 2026-12-09)
    const fileIds = [...root.querySelectorAll('[data-bulk-select]')].map((el) => el.dataset.fileId);
    for (const fileId of fileIds) {
        const select = root.querySelector(`[data-bulk-select][data-file-id="${fileId}"]`);
        select.value = 'photographs';
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
    }

    root.querySelector('[data-action="confirm-assignments"]').click();
    await settle(16);

    assert.deepEqual(uploadedCalls, [{ code: 'photographs', fileName: 'bio1.jpg' }]);
    assert.equal(state.uploads.photographs.state, 'complete');
    // bio1.jpg removed, bio2.jpg retained and reported as not uploaded (this test slot takes images only)
    const remainingNames = [...root.querySelectorAll('.bulk-drop-item .bulk-drop-file-name')].map((el) => el.textContent);
    assert.deepEqual(remainingNames, ['bio2.jpg']);
    const alert = root.querySelector('.bulk-drop-error');
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /tek dosya kabul ediyor.*1 dosya yüklenmedi/);

    // Direct per-slot upload continues to work identically
    const passportInput = root.querySelector('[data-document-code="passport"] input[type="file"]');
    const directPassport = makeFile(window, 'direct-passport.pdf', 'application/pdf');
    Object.defineProperty(passportInput, 'files', { configurable: true, value: [directPassport] });
    passportInput.dispatchEvent(new window.Event('change', { bubbles: true }));
    await settle(16);

    assert.deepEqual(uploadedCalls, [
        { code: 'photographs', fileName: 'bio1.jpg' },
        { code: 'passport', fileName: 'direct-passport.pdf' }
    ]);
    assert.equal(state.uploads.passport.state, 'complete');
});

test('wizard splits a combined multi-page PDF per slot, uploads each through per-slot path, and rejects oversized generated slot PDFs', async (context) => {
    const { window, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 2 });
    const requirements = createSampleRequirements().slice(0, 2); // passport + student_certificate
    const uploadedCalls = [];

    // Combined 3-page PDF: p1 passport, p2 unreadable (forward-fills to passport), p3 student_certificate.
    // Real pdf-lib PDF bytes start with '%' (37).
    const { loadPdfJs, calls } = createMockPdfJs(new Map([
        [37, [
            [{ str: 'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00' }],
            [],
            [{ str: 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027' }]
        ]]
    ]));

    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; },
        async createStudentDocumentUploadIntent(code, file) {
            const pageCount = (await PDFDocument.load(await file.arrayBuffer())).getPageCount();
            uploadedCalls.push({ code, fileName: file.name, pageCount });
            return { upload: { intent_id: `intent-${code}`, method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
        },
        async putStudentDocumentDirect(_upload, _file, options) {
            options.onProgress(100);
            return { ok: true };
        },
        async finalizeStudentDocumentUpload(intentId) {
            const code = intentId.replace('intent-', '');
            const req = requirements.find((entry) => entry.code === code);
            if (req) {
                req.filename = `${code}.pdf`;
                req.upload_status = 'finalized';
                req.revision_number = 1;
                req.revision_status = 'submitted';
                req.scan_status = 'pending';
            }
            return { code, revision_number: 1 };
        }
    };

    const state = await initializeApplicationWizard(root, api, { loadPdfJs });
    const combinedPdf = await makeRealPdfFile(window, 'tek-pdf.pdf', 3);
    dispatchDrop(window, root.querySelector('[data-drop-zone]'), [combinedPdf]);
    await settle(16);

    assert.equal(calls.loadCount, 1, 'pdfjs loads once across text extraction and thumbnail attempt');
    assert.ok(root.querySelector('[data-combined-pdf="true"]'));
    assert.deepEqual(
        [...root.querySelectorAll('[data-page-select]')].map((el) => el.value),
        ['passport', '', 'student_certificate']
    );

    root.querySelector('[data-action="confirm-assignments"]').click();
    await settle(24);

    assert.deepEqual(uploadedCalls, [
        { code: 'passport', fileName: 'tek-pdf-Pasaport-ve-Vize.pdf', pageCount: 1 },
        { code: 'student_certificate', fileName: 'tek-pdf-Ogrenci-belgesi.pdf', pageCount: 1 }
    ]);
    assert.equal(state.uploads.passport.state, 'complete');
    assert.equal(state.uploads.student_certificate.state, 'complete');
    assert.equal(root.querySelector('#application-step-form button[type="submit"]').disabled, false);
});

test('wizard blocks oversized generated split PDF before calling upload intent', async (context) => {
    const { window, root } = createDom(context, 'tr');
    const application = createDraftApplication({ wizard_step: 2 });
    const requirements = createSampleRequirements().slice(0, 2);
    requirements[0].max_byte_size = 150; // smaller than any valid pdf-lib PDF
    const uploadedCalls = [];

    const { loadPdfJs } = createMockPdfJs(new Map([
        [37, [
            [{ str: 'PASAPORT PASSPORT\nP<TURYILMAZ<<AYSE<<<<<<<<<<<<<<<<<<<<<<<<<<<\nU123456789TUR0001011F3001015<<<<<<<<<<<<<<00' }],
            [{ str: 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Aktif 2026-2027' }]
        ]]
    ]));

    const api = {
        async readApplicationPrivacyNotice() { return TEST_PRIVACY_NOTICE; },
        async readCurrentApplication() { return { ...application }; },
        async readCurrentStudentDocumentRequirements() { return { requirements: requirements.map((r) => ({ ...r })) }; },
        async createStudentDocumentUploadIntent(code, file) {
            uploadedCalls.push({ code, fileName: file.name });
            return { upload: { intent_id: `intent-${code}`, method: 'PUT', url: 'https://r2.invalid', required_headers: {} } };
        },
        async putStudentDocumentDirect() { return { ok: true }; },
        async finalizeStudentDocumentUpload(intentId) {
            const code = intentId.replace('intent-', '');
            const req = requirements.find((entry) => entry.code === code);
            if (req) {
                req.filename = `${code}.pdf`;
                req.upload_status = 'finalized';
                req.revision_number = 1;
                req.revision_status = 'submitted';
                req.scan_status = 'pending';
            }
            return { code, revision_number: 1 };
        }
    };

    await initializeApplicationWizard(root, api, { loadPdfJs });
    const combinedPdf = await makeRealPdfFile(window, 'boyut.pdf', 2);
    dispatchDrop(window, root.querySelector('[data-drop-zone]'), [combinedPdf]);
    await settle(16);

    root.querySelector('[data-action="confirm-assignments"]').click();
    await settle(24);

    assert.deepEqual(uploadedCalls, [{ code: 'student_certificate', fileName: 'boyut-Ogrenci-belgesi.pdf' }]);
    const alert = root.querySelector('.bulk-drop-error');
    assert.equal(alert.hidden, false);
    assert.match(alert.textContent, /Pasaport ve Vize/);
});
