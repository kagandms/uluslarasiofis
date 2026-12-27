import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { createApplicationQueueFilters, PRE_REVIEW_FILTER_OPTIONS } from '../src/staff/application-queue-filters.js';
import {
    createApplicationQueueTable,
    createPreReviewBadge,
    createStatusWithPreReviewBadge
} from '../src/staff/application-queue-table.js';
import {
    MAX_OCR_PAGES_PER_RUN,
    OCR_PRIORITY_CODES,
    recognizePageText,
    runApplicationPreReview,
    runTwoStageApplicationPreReview
} from '../src/staff/preReviewRunner.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');
const RESIDENCE_NUMBER_MISSING = 'e-İkamet başvuru numarası okunamadı.';

function createDom(context) {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://portal.test/yetkili/' });
    context.after(() => dom.window.close());
    return dom.window.document;
}

function createStaffDom() {
    const dom = new JSDOM(STAFF_HTML, { url: 'https://portal.test/yetkili/' });
    return { dom, document: dom.window.document, root: dom.window.document.getElementById('staff-applications-manager') };
}

function installDocument(context, document) {
    const previousDocument = globalThis.document;
    globalThis.document = document;
    context.after(() => {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        document.defaultView.close();
    });
}

function createQueuePayload(items) {
    return {
        items,
        pagination: { page: 1, page_size: 25, total_items: items.length, total_pages: 1 }
    };
}

const encode = (text) => new TextEncoder().encode(text);

/** Polls until the predicate is truthy (queue and detail renders are async); fails the test on timeout. */
async function waitUntil(predicate, message) {
    const deadline = Date.now() + 3000;
    while (!predicate() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.ok(predicate(), message);
}

/** Fake canvas whose pixels are white when the page was rendered blank, dark otherwise. */
function createFakeCanvas(width, height) {
    const context = {
        blank: false,
        getImageData(_x, _y, w, h) {
            const data = new Uint8ClampedArray(w * h * 4);
            data.fill(this.blank ? 255 : 0);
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

function createPage(spec, pageNumber) {
    return {
        getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
        getTextContent: async () => ({ items: spec.text ? [{ str: spec.text }] : [] }),
        render({ canvasContext }) {
            canvasContext.blank = spec.blank === true;
            return { promise: Promise.resolve(pageNumber) };
        },
        cleanup() {}
    };
}

/** pdf.js stand-in: the fixture key is written into the bytes, so getDocument can pick the page spec. */
function createPdfJsMock(fixtures) {
    return {
        getDocument(options) {
            const key = new TextDecoder().decode(options.data).replace(/^FIXTURE:/, '');
            const fixture = fixtures[key];
            if (!fixture) return { promise: Promise.reject(new Error('unknown fixture')) };
            return {
                promise: Promise.resolve({
                    numPages: fixture.pages.length,
                    getMetadata: async () => ({ info: { Creator: fixture.creator || 'Scanner' }, metadata: null }),
                    getPage: async (pageNumber) => createPage(fixture.pages[pageNumber - 1], pageNumber),
                    destroy: async () => {}
                })
            };
        }
    };
}

function createRunnerInput({ codes, fixtures, ocrFetch, extraDocuments = [] }) {
    const bytesByCode = new Map();
    const files = [];
    for (const code of codes) {
        const bytes = encode(`FIXTURE:${code}`);
        bytesByCode.set(code, bytes);
        files.push({
            code, entry_name: `${code}.pdf`, media_type: 'application/pdf', byte_size: bytes.byteLength,
            expected_revision_number: 1, object_identity: `identity-${code}`
        });
    }
    const readCalls = [];
    const api = {
        async createArchiveManifest(applicationId) {
            readCalls.push(['manifest', applicationId]);
            return { files };
        },
        async readArchiveFile(applicationId, file) {
            readCalls.push(['file', file.code]);
            return new Response(bytesByCode.get(file.code));
        }
    };
    const documents = [
        ...codes.map((code) => ({ code, revision_number: 1, scan_status: 'clean' })),
        ...extraDocuments
    ];
    return {
        input: {
            application: { id: 'app-001', first_name: 'Ayşe', last_name: 'Yılmaz', passport_number: 'P123456', application_type: 'renewal' },
            documents,
            api,
            pdfjsLib: createPdfJsMock(fixtures),
            ocrFetch,
            createCanvas: createFakeCanvas
        },
        readCalls
    };
}

test('queue filter renders a separate Ön Kontrol dropdown and submits the selected pre_review', (context) => {
    const document = createDom(context);
    const submitted = [];
    const form = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '', pre_review: 'all' },
        statusOptions: [['all', 'Tüm durumlar']],
        preReviewOptions: PRE_REVIEW_FILTER_OPTIONS,
        idPrefix: 'staff-application',
        onSubmit: (query) => submitted.push(query)
    });

    const select = form.querySelector('select[name="pre_review"]');
    assert.ok(select);
    assert.equal(select.id, 'staff-application-pre-review');
    assert.equal(form.querySelector('label[for="staff-application-pre-review"]').textContent, 'Ön Kontrol');
    assert.deepEqual(
        [...select.options].map((option) => [option.value, option.textContent]),
        [['all', 'Tümü'], ['clean', 'Temiz'], ['warning', 'Uyarı'], ['high_risk', 'Riskli']]
    );
    assert.equal(select.value, 'all');

    select.value = 'high_risk';
    form.dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    assert.deepEqual(submitted, [{ q: '', status: 'all', from_date: '', to_date: '', pre_review: 'high_risk' }]);
});

test('queue filter keeps its original submit payload when preReviewOptions is omitted', (context) => {
    const document = createDom(context);
    const submitted = [];
    const form = createApplicationQueueFilters(document, {
        query: { q: 'Ayşe', status: 'all', from_date: '', to_date: '' },
        statusOptions: [['all', 'Tüm durumlar']],
        idPrefix: 'physical',
        onSubmit: (query) => submitted.push(query)
    });

    assert.equal(form.querySelector('select[name="pre_review"]'), null);
    form.dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    assert.deepEqual(submitted, [{ q: 'Ayşe', status: 'all', from_date: '', to_date: '' }]);
});

test('createPreReviewBadge renders clean, warning and high-risk labels with plain textContent', (context) => {
    const document = createDom(context);

    const clean = createPreReviewBadge(document, 'clean', { flags: [] });
    assert.equal(clean.tagName, 'SPAN');
    assert.equal(clean.className, 'pre-review-badge pre-review-badge-clean');
    assert.equal(clean.textContent, 'Temiz');

    const warning = createPreReviewBadge(document, 'warning', { flags: [{ code: 'low_quality_image', level: 'warning', message: 'x' }] });
    assert.equal(warning.className, 'pre-review-badge pre-review-badge-warning');
    assert.equal(warning.textContent, 'Uyarı (1)');

    const risky = createPreReviewBadge(document, 'high_risk', {
        by_code: {
            passport: { level: 'high_risk', flags: [{ code: 'a', level: 'high_risk', message: 'a' }] },
            student_certificate: { level: 'high_risk', flags: [{ code: 'b', level: 'high_risk', message: 'b' }] }
        }
    });
    assert.equal(risky.className, 'pre-review-badge pre-review-badge-high_risk');
    assert.equal(risky.textContent, 'Riskli (2)');

    assert.equal(createPreReviewBadge(document, 'high_risk').textContent, 'Riskli');
    assert.equal(createPreReviewBadge(document, 'unknown'), null);

    const markup = createPreReviewBadge(document, 'warning', { flags: [] });
    assert.equal(markup.textContent, 'Uyarı');
    assert.equal(markup.children.length, 0);
});

test('queue status cell carries the risk badge only when the row has a pre-review level', (context) => {
    const document = createDom(context);
    const item = {
        id: 'app-001', student_number: 'STU-001', first_name: 'Ayşe', last_name: 'Yılmaz', application_type: 'renewal',
        status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z', updated_at: '2026-09-30T10:00:00.000Z',
        pre_review_level: 'high_risk',
        pre_review_summary: { by_code: { passport: { level: 'high_risk', flags: [{ code: 'a', level: 'high_risk', message: 'a' }, { code: 'b', level: 'high_risk', message: 'b' }] } } }
    };
    const table = createApplicationQueueTable(document, [item, { ...item, id: 'app-002', pre_review_level: undefined }], {
        statusLabel: () => 'İncelemede',
        actions: () => []
    });
    const statusCells = [...table.querySelectorAll('tbody tr td[data-label="Durum"]')];
    assert.equal(statusCells[0].querySelector('.pre-review-badge-high_risk').textContent, 'Riskli (2)');
    assert.ok(statusCells[0].textContent.includes('İncelemede'));
    assert.equal(statusCells[1].querySelector('.pre-review-badge'), null);
    assert.equal(statusCells[1].textContent, 'İncelemede');

    const plain = createStatusWithPreReviewBadge(document, 'Taslak', { pre_review_level: 'clean' });
    assert.equal(plain.querySelector('.pre-review-badge').textContent, 'Temiz');
    assert.equal(plain.className, 'staff-pre-review-status-wrap');
    assert.equal(plain.firstElementChild.textContent, 'Taslak');
    assert.equal(createStatusWithPreReviewBadge(document, 'Taslak', {}), 'Taslak');
});

test('runApplicationPreReview caps OCR calls at MAX_OCR_PAGES_PER_RUN and returns overall_level, by_code and ocr_pages_used', async () => {
    assert.equal(MAX_OCR_PAGES_PER_RUN, 5);
    assert.deepEqual([...OCR_PRIORITY_CODES], ['residence_application_form', 'passport', 'student_certificate', 'residence_permit_fee', 'health_insurance']);
    const fixtures = Object.fromEntries(OCR_PRIORITY_CODES.map((code) => [code, { pages: [{ text: '' }] }]));
    const ocrBlobs = [];
    const ocrProgressCodes = [];
    const { input, readCalls } = createRunnerInput({
        codes: OCR_PRIORITY_CODES,
        fixtures,
        ocrFetch: async (blob) => {
            ocrBlobs.push(blob);
            return 'Metin okundu';
        }
    });

    const result = await runApplicationPreReview({
        ...input,
        onProgress: (progress) => { if (progress.stage === 'ocr') ocrProgressCodes.push(progress.code); }
    });

    assert.equal(ocrBlobs.length, MAX_OCR_PAGES_PER_RUN);
    assert.equal(result.ocr_pages_used, MAX_OCR_PAGES_PER_RUN);
    assert.deepEqual(ocrProgressCodes, OCR_PRIORITY_CODES.slice(0, MAX_OCR_PAGES_PER_RUN));
    assert.ok(ocrBlobs.every((blob) => blob.type === 'image/jpeg'));
    assert.deepEqual(Object.keys(result).sort(), ['by_code', 'ocr_pages_used', 'overall_level']);
    assert.deepEqual(Object.keys(result.by_code).sort(), [...OCR_PRIORITY_CODES].sort());
    assert.ok(['clean', 'warning', 'high_risk'].includes(result.overall_level));
    for (const entry of Object.values(result.by_code)) {
        assert.ok(['clean', 'warning', 'high_risk'].includes(entry.level));
        assert.ok(Array.isArray(entry.flags));
    }
    assert.equal(readCalls[0][0], 'manifest');
    assert.equal(readCalls.filter(([kind]) => kind === 'file').length, OCR_PRIORITY_CODES.length);
});

test('runApplicationPreReview skips OCR when a text layer exists or the code is not a priority code', async () => {
    const longText = 'Topkapı Üniversitesi öğrenci belgesi 2026-2027 eğitim öğretim yılı aktif kayıt';
    const fixtures = {
        student_certificate: { pages: [{ text: longText }] },
        uets: { pages: [{ text: '' }] }
    };
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['student_certificate', 'uets'],
        fixtures,
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runApplicationPreReview(input);

    assert.equal(ocrCalls.length, 0);
    assert.equal(result.ocr_pages_used, 0);
});

test('the 30-day form limit runs until today only while the application is still in the office', async () => {
    const day = (ago) => new Date(Date.now() - ago * 86_400_000);
    const [year, month, date] = day(60).toISOString().slice(0, 10).split('-');
    const text = `Başvuru No: ${year}-${month}-12345 Ayşe Yılmaz P123456 Granting Country / Authority ${date}.${month}.${year}`;
    const pages = [{ text }, { text }, { text }, { text }];
    const hasDeadlineFlag = async (status, submittedAgo) => {
        const { input } = createRunnerInput({ codes: ['residence_application_form'], fixtures: { residence_application_form: { pages } }, ocrFetch: async () => '' });
        const application = { ...input.application, status, submitted_at: day(submittedAgo).toISOString() };
        const result = await runApplicationPreReview({ ...input, application });
        return result.by_code.residence_application_form.flags.some(({ code }) => code === 'form_deadline');
    };
    for (const status of ['submitted', 'under_review', 'resubmission_required']) assert.equal(await hasDeadlineFlag(status, 55), true, status);
    for (const status of ['sent_to_migration', 'migration_approved', 'completed']) assert.equal(await hasDeadlineFlag(status, 55), false, status);
    assert.equal(await hasDeadlineFlag('sent_to_migration', 20), true, 'sent 40 days after the form');
});

test('runApplicationPreReview flags a blank current page as high risk and does not spend OCR on it', async () => {
    const fixtures = { student_certificate: { pages: [{ text: '', blank: true }] } };
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['student_certificate'],
        fixtures,
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runApplicationPreReview(input);

    assert.equal(ocrCalls.length, 0);
    assert.equal(result.ocr_pages_used, 0);
    assert.equal(result.overall_level, 'high_risk');
    assert.equal(result.by_code.student_certificate.level, 'high_risk');
    assert.ok(result.by_code.student_certificate.flags.some((flag) => flag.code === 'blank_page'));
});

test('runApplicationPreReview refuses to run while a current document is still being scanned', async () => {
    const calls = [];
    const api = {
        async createArchiveManifest() { calls.push('manifest'); return { files: [] }; },
        async readArchiveFile() { calls.push('file'); return new Response(new Uint8Array(0)); }
    };

    await assert.rejects(
        runApplicationPreReview({
            application: { id: 'app-001' },
            documents: [{ code: 'passport', revision_number: 1, scan_status: 'pending' }],
            api,
            pdfjsLib: createPdfJsMock({}),
            createCanvas: createFakeCanvas
        }),
        (error) => error.code === 'DOCUMENT_SCAN_PENDING'
    );
    assert.deepEqual(calls, []);
});

test('detail view runs Ön Kontrol, saves the result and shows flags and badges inside the document card', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const canvasPrototype = document.defaultView.HTMLCanvasElement.prototype;
    const originalGetContext = canvasPrototype.getContext;
    const originalToBlob = canvasPrototype.toBlob;
    const originalFetch = globalThis.fetch;
    try {
        canvasPrototype.getContext = () => ({});
        canvasPrototype.toBlob = (callback) => callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
        globalThis.fetch = (url) => {
            if (String(url).startsWith('/api/ocr')) {
                return Promise.resolve(new Response(JSON.stringify({
                    responses: [{ textAnnotations: [{ description: 'Başvuru formu içeriği bu sayfada okunabilir metin olarak duruyor.' }] }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.reject(new Error(`Unexpected fetch in test: ${url}`));
        };
        const pdfMock = createPdfJsMock({
            residence_application_form: { pages: [{ text: 'Başvuru formu içeriği bu sayfada okunabilir metin olarak duruyor.' }] }
        });
        document.defaultView.pdfjsLib = pdfMock;
        const application = {
            id: 'app-001', student_number: 'STU-001', passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
            application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
            updated_at: '2026-09-30T10:00:00.000Z'
        };
        const documentItem = {
            code: 'residence_application_form', label_key: 'documentResidenceApplicationForm', revision_number: 1,
            revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: false,
            can_request_resubmission: false
        };
        const bytes = encode('FIXTURE:residence_application_form');
        const saved = [];
        const queries = [];
        const api = {
            async queryApplications(query) {
                queries.push(query);
                return createQueuePayload([application]);
            },
            async readApplicationDetail() { return { application: { ...application }, documents: [documentItem] }; },
            async createArchiveManifest() {
                return { files: [{
                    code: 'residence_application_form', entry_name: '01-residence_application_form.pdf',
                    media_type: 'application/pdf', byte_size: bytes.byteLength, expected_revision_number: 1,
                    object_identity: 'identity-1'
                }] };
            },
            async readArchiveFile() { return new Response(bytes); },
            async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
        };
        initWorkspaceNavigation();
        initializeStaffApplicationsManager(root, api);
        document.querySelector('.home-actions [data-workspace-view="applications"]').click();
        await new Promise((resolve) => setImmediate(resolve));

        const queueSelect = root.querySelector('select[name="pre_review"]');
        assert.ok(queueSelect, 'queue renders the Ön Kontrol dropdown');
        assert.equal(queueSelect.options.length, 4);
        queueSelect.value = 'high_risk';
        root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(queries.at(-1).pre_review, 'high_risk');
        // The queue re-renders after each search, so the select must be read again from the live DOM.
        root.querySelector('select[name="pre_review"]').value = 'all';
        root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal('pre_review' in queries.at(-1), false);

        root.querySelector('[data-action="open-detail"]').click();
        await new Promise((resolve) => setImmediate(resolve));

        // No manual run button: the check starts by itself because the application has no saved level yet.
        assert.equal(root.querySelector('[data-staff-pre-review-run]'), null);
        assert.equal([...root.querySelectorAll('button')].some((button) => button.textContent.includes('Ön Kontrolü Çalıştır')), false);

        const deadline = Date.now() + 3000;
        while (!root.querySelector('.staff-pre-review-status')?.textContent.startsWith('Ön kontrol tamamlandı') && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }

        assert.equal(saved.length, 1);
        assert.equal(saved[0][0], 'app-001');
        assert.equal(saved[0][1].overall_level, 'high_risk');
        assert.equal(saved[0][1].ocr_pages_used, 1);
        assert.equal(root.querySelector('.staff-pre-review-status').textContent, 'Ön kontrol tamamlandı (1 sayfa OCR kullanıldı).');
        const savedFlags = saved[0][1].by_code.residence_application_form.flags;
        assert.ok(savedFlags.some((flag) => flag.message === RESIDENCE_NUMBER_MISSING));
        assert.equal(root.querySelector('.staff-pre-review-bar .pre-review-badge-high_risk').textContent, `Riskli (${savedFlags.length})`);

        const card = root.querySelector('.staff-application-document-card');
        const badge = card.querySelector('.doc-pre-review .pre-review-badge-high_risk');
        assert.ok(badge);
        assert.equal(badge.textContent, `Riskli (${savedFlags.length})`);
        const flagItems = [...card.querySelectorAll('.doc-pre-review-flags li')];
        assert.deepEqual(flagItems.map((item) => item.textContent), savedFlags.map((flag) => flag.message));
        assert.ok(flagItems.some((item) => item.textContent === RESIDENCE_NUMBER_MISSING));
    } finally {
        canvasPrototype.getContext = originalGetContext;
        canvasPrototype.toBlob = originalToBlob;
        globalThis.fetch = originalFetch;
    }
});

test('runApplicationPreReview with maxOcrPages: 0 makes no OCR call and no OCR-scale render, even for scanned priority PDFs', async () => {
    const fixtures = Object.fromEntries(OCR_PRIORITY_CODES.map((code) => [code, { pages: [{ text: '' }] }]));
    const ocrCalls = [];
    const progressStages = [];
    const canvasWidths = [];
    const { input } = createRunnerInput({
        codes: OCR_PRIORITY_CODES,
        fixtures,
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runApplicationPreReview({
        ...input,
        maxOcrPages: 0,
        onProgress: (progress) => progressStages.push(progress.stage),
        createCanvas: (width, height) => { canvasWidths.push(width); return createFakeCanvas(width, height); }
    });

    assert.equal(ocrCalls.length, 0);
    assert.equal(result.ocr_pages_used, 0);
    assert.equal(progressStages.includes('ocr'), false);
    // Only the 0.5-scale blank check renders each document (612 * 0.5 = 306px wide); an OCR render would be wider.
    assert.equal(canvasWidths.length, OCR_PRIORITY_CODES.length);
    assert.ok(canvasWidths.every((width) => width === 306));
    assert.deepEqual(Object.keys(result.by_code).sort(), [...OCR_PRIORITY_CODES].sort());
});

test('runApplicationPreReview rejects a negative, fractional or non-numeric maxOcrPages before reading any file', async () => {
    const calls = [];
    const api = {
        async createArchiveManifest() { calls.push('manifest'); return { files: [] }; },
        async readArchiveFile() { calls.push('file'); return new Response(new Uint8Array(0)); }
    };
    for (const maxOcrPages of [-1, 1.5, '3']) {
        await assert.rejects(
            runApplicationPreReview({
                application: { id: 'app-001' },
                documents: [{ code: 'passport', revision_number: 1, scan_status: 'clean' }],
                api,
                pdfjsLib: createPdfJsMock({}),
                createCanvas: createFakeCanvas,
                maxOcrPages
            }),
            TypeError
        );
    }
    assert.deepEqual(calls, []);
});

test('runTwoStageApplicationPreReview returns a clean Stage 1 result with 0 OCR calls', async () => {
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['photographs'],
        fixtures: { photographs: { pages: [{ text: '' }] } },
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(result.overall_level, 'clean');
    assert.equal(result.ocr_pages_used, 0);
    assert.equal(ocrCalls.length, 0);
});

test('runTwoStageApplicationPreReview runs OCR Stage 2 on a scanned PDF when Stage 1 is high_risk and returns Stage 2', async () => {
    // A one-page residence form is high_risk on page count alone; its unreadable first page is the scanned OCR candidate.
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: { residence_application_form: { pages: [{ text: '' }] } },
        ocrFetch: async (blob) => { ocrCalls.push(blob); return 'Başvuru No: 2026-09-123456'; }
    });

    const stage1 = await runApplicationPreReview({ ...input, maxOcrPages: 0 });
    assert.equal(stage1.overall_level, 'high_risk');
    assert.equal(stage1.ocr_pages_used, 0);
    assert.equal(ocrCalls.length, 0);

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(ocrCalls.length, 1);
    assert.equal(ocrCalls[0].type, 'image/jpeg');
    assert.equal(result.ocr_pages_used, 1);
    assert.notEqual(result.ocr_pages_used, stage1.ocr_pages_used);
    // The final result is exactly the Stage 2 run (budget MAX_OCR_PAGES_PER_RUN), not the browser-only Stage 1.
    const stage2 = await runApplicationPreReview({ ...input });
    assert.deepEqual(result, stage2);
});

test('scanned documents are read even when the browser-side stage is clean', async () => {
    const readings = {
        other: 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI Unvan (Name-Surname / Firm Name) 9207-İKM.TEZDEF.B 0000000000 KEREM ÖRNEKSOY 12/2026 1,00 TL',
        own: 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI Unvan (Name-Surname / Firm Name) 9207-İKM.TEZDEF.B 0000000000 DENİZ ÇINARÖRNEK 12/2026 1,00 TL'
    };
    for (const [owner, expectedFlags] of [['other', ['fee_receipt_name_mismatch']], ['own', []]]) {
        const ocrCalls = [];
        const { input } = createRunnerInput({
            codes: ['residence_permit_fee', 'student_certificate'],
            fixtures: { residence_permit_fee: { pages: [{ text: '' }] }, student_certificate: { pages: [{ text: '' }] } },
            ocrFetch: async (blob) => { ocrCalls.push(blob); return ocrCalls.length === 1 ? readings[owner] : ''; }
        });
        input.application = { ...input.application, first_name: 'Deniz', last_name: 'Çınarörnek' };
        const stage1 = await runApplicationPreReview({ ...input, maxOcrPages: 0 });
        assert.equal(stage1.overall_level, 'clean');

        const result = await runTwoStageApplicationPreReview(input);
        assert.equal(ocrCalls.length, 2);
        assert.equal(result.ocr_failed, undefined);
        assert.deepEqual(result.by_code.residence_permit_fee.flags.map((flag) => flag.code), expectedFlags);
    }
});

test('runTwoStageApplicationPreReview keeps the Stage 1 result when the Stage 2 OCR call fails', async () => {
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: { residence_application_form: { pages: [{ text: '' }] } },
        ocrFetch: async () => { throw new Error('OCR geçici olarak kullanılamıyor'); }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(result.overall_level, 'high_risk');
    assert.equal(result.ocr_failed, true);
    assert.equal(result.ocr_pages_used, 0);
});

test('runTwoStageApplicationPreReview with maxOcrPages: 0 never runs Stage 2', async () => {
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: { residence_application_form: { pages: [{ text: '' }] } },
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runTwoStageApplicationPreReview({ ...input, maxOcrPages: 0 });

    assert.equal(result.overall_level, 'high_risk');
    assert.equal(ocrCalls.length, 0);
});

test('runTwoStageApplicationPreReview retries page 1 with OCR when a residence form has a garbled embedded text layer', async () => {
    const garbledPages = Array.from({ length: 4 }, () => ({
        text: 'Kayıt Numaİasl (Registration Number) 2026al124558tl. ReferaıısNo: GCGM03-920260l'
    }));
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: { residence_application_form: { pages: garbledPages } },
        ocrFetch: async (blob) => {
            ocrCalls.push(blob);
            return 'İKAMET İZNİ ÖĞRENCİ KAYIT FORMU Kayıt Numarası: 2026-01-1245580';
        }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(ocrCalls.length, 1);
    assert.equal(result.ocr_pages_used, 1);
    assert.equal(result.overall_level, 'clean');
    assert.deepEqual(result.by_code.residence_application_form, { level: 'clean', flags: [] });
});

test('runTwoStageApplicationPreReview retries page 1 with OCR when a student certificate has a garbled embedded text layer', async () => {
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['student_certificate'],
        fixtures: {
            student_certificate: { pages: [{ text: 'lstanbuI T0pkapl Üniverstesi ögrenci beIgesi 2026-2027' }] }
        },
        ocrFetch: async (blob) => {
            ocrCalls.push(blob);
            return 'İstanbul Topkapı Üniversitesi Öğrenci Belgesi 2026-2027 Aktif';
        }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(ocrCalls.length, 1);
    assert.equal(result.ocr_pages_used, 1);
    assert.equal(result.overall_level, 'clean');
    assert.deepEqual(result.by_code.student_certificate, { level: 'clean', flags: [] });
});

test('runTwoStageApplicationPreReview prioritizes text-flagged PDFs ahead of unflagged textless PDFs within the page budget', async () => {
    const ocrProgressCodes = [];
    const { input } = createRunnerInput({
        codes: ['student_certificate', 'residence_permit_fee', 'health_insurance', 'residence_application_form'],
        fixtures: {
            student_certificate: { pages: [{ text: '' }] },
            residence_permit_fee: { pages: [{ text: '' }] },
            health_insurance: { pages: Array.from({ length: 4 }, () => ({ text: '' })) },
            residence_application_form: {
                pages: Array.from({ length: 4 }, () => ({ text: 'Kayıt Numaİasl 2026al124558tl. okunamayan tarama metni' }))
            }
        },
        ocrFetch: async () => 'Kayıt Numarası: 2026-01-1245580 İstanbul Topkapı Üniversitesi 2026-2027 Ödeme Alındısı'
    });

    const result = await runTwoStageApplicationPreReview({
        ...input,
        maxOcrPages: 3,
        onProgress: (progress) => { if (progress.stage === 'ocr') ocrProgressCodes.push(progress.code); }
    });

    assert.equal(result.ocr_pages_used, 3);
    assert.equal(ocrProgressCodes[0], 'residence_application_form');
    assert.equal(result.overall_level, 'clean');
    assert.deepEqual(result.by_code.residence_application_form, { level: 'clean', flags: [] });
});

test('runTwoStageApplicationPreReview keeps high_risk when Stage 2 OCR confirms no application number on a garbled-text residence form', async () => {
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: {
            residence_application_form: {
                pages: Array.from({ length: 4 }, () => ({ text: 'Alakasız belge metni burada numara yok.' }))
            }
        },
        ocrFetch: async (blob) => {
            ocrCalls.push(blob);
            return 'Alakasız belge görüntüsü, başvuru numarası bulunmuyor.';
        }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(ocrCalls.length, 1);
    assert.equal(result.ocr_pages_used, 1);
    assert.equal(result.overall_level, 'high_risk');
    assert.deepEqual(result.by_code.residence_application_form.flags.map((flag) => flag.code), ['registration_number_missing']);
});

test('runTwoStageApplicationPreReview falls back to Stage 1 when OCR retry fails on a garbled-text residence form', async () => {
    const { input } = createRunnerInput({
        codes: ['residence_application_form'],
        fixtures: {
            residence_application_form: {
                pages: Array.from({ length: 4 }, () => ({ text: 'Kayıt Numaİasl 2026al124558tl. bozuk metin katmanı' }))
            }
        },
        ocrFetch: async () => { throw new Error('OCR geçici olarak kullanılamıyor'); }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(result.overall_level, 'high_risk');
    assert.equal(result.ocr_pages_used, 0);
    assert.deepEqual(result.by_code.residence_application_form.flags.map((flag) => flag.code), ['registration_number_missing']);
});

test('runTwoStageApplicationPreReview accepts a current page-1 student certificate even when pages 2-3 contain a prior-year transcript', async () => {
    const ocrCalls = [];
    const { input } = createRunnerInput({
        codes: ['student_certificate'],
        fixtures: {
            student_certificate: {
                pages: [
                    { text: 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi Belge Tarihi: 12.10.2026 Kayıt Tarihi: 10.10.2025' },
                    { text: 'NOT DÖKÜM BELGESİ 2025-2026 Güz Yarıyılı Dersleri 2025-2026 Bahar Yarıyılı 12.10.2026' },
                    { text: 'NOT DÖKÜM BELGESİ Devam 12.10.2026' }
                ]
            }
        },
        ocrFetch: async () => { ocrCalls.push(true); return 'unused'; }
    });

    const result = await runTwoStageApplicationPreReview(input);

    assert.equal(ocrCalls.length, 0);
    assert.equal(result.ocr_pages_used, 0);
    assert.equal(result.overall_level, 'clean');
    assert.deepEqual(result.by_code.student_certificate, { level: 'clean', flags: [] });
});

test('runTwoStageApplicationPreReview reconstructs PDF.js text items split around Turkish İ on a UETS document without injecting spaces', async () => {
    const bytes = encode('FIXTURE:uets-split-glyphs');
    const splitItems = [
        { str: 'ULUSAL ELEKTRON', hasEOL: false, transform: [10, 0, 0, 10, 164, 714], width: 134 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 297, 714], width: 4 },
        { str: 'K TEBL', hasEOL: false, transform: [10, 0, 0, 10, 301, 714], width: 49 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 350, 714], width: 4 },
        { str: 'GAT S', hasEOL: false, transform: [10, 0, 0, 10, 354, 714], width: 41 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 394, 714], width: 4 },
        { str: 'STEM', hasEOL: false, transform: [10, 0, 0, 10, 398, 714], width: 38 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 436, 714], width: 4 },
        { str: '', hasEOL: true, transform: [10, 0, 0, 10, 254, 695], width: 0 },
        { str: 'HESAP B', hasEOL: false, transform: [10, 0, 0, 10, 254, 695], width: 48 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 303, 695], width: 3 },
        { str: 'LG', hasEOL: false, transform: [10, 0, 0, 10, 306, 695], width: 15 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 321, 695], width: 3 },
        { str: 'LER', hasEOL: false, transform: [10, 0, 0, 10, 324, 695], width: 22 },
        { str: 'İ', hasEOL: false, transform: [10, 0, 0, 10, 346, 695], width: 3 }
    ];
    const pdfjsLib = {
        getDocument() {
            return {
                promise: Promise.resolve({
                    numPages: 1,
                    getMetadata: async () => ({ info: {}, metadata: null }),
                    getPage: async () => ({
                        getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
                        getTextContent: async () => ({ items: splitItems }),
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
            return { files: [{ code: 'uets', entry_name: '07-uets.pdf', media_type: 'application/pdf', byte_size: bytes.byteLength }] };
        },
        async readArchiveFile() { return new Response(bytes); }
    };

    const result = await runTwoStageApplicationPreReview({
        application: { id: 'app-uets-split' },
        documents: [{ code: 'uets', revision_number: 1, scan_status: 'clean' }],
        api,
        pdfjsLib,
        createCanvas: createFakeCanvas
    });

    assert.equal(result.overall_level, 'clean');
    assert.deepEqual(result.by_code.uets, { level: 'clean', flags: [] });
});

test('queue auto-starts two-stage batch Ön Kontrol on unscanned rows without a click, saves results and shows green, yellow and red badges', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const canvasPrototype = document.defaultView.HTMLCanvasElement.prototype;
    const originalGetContext = canvasPrototype.getContext;
    const originalToBlob = canvasPrototype.toBlob;
    const originalFetch = globalThis.fetch;
    try {
        // Stage 1 reads the canvas pixels for the blank-page check and Stage 2 encodes the page with toBlob.
        // JSDOM implements neither (toBlob never calls back), so both are stubbed for this test only.
        // Zeroed pixels are black, so no page is flagged as blank.
        canvasPrototype.getContext = () => ({
            getImageData(_x, _y, width, height) {
                return { width, height, data: new Uint8ClampedArray(width * height * 4) };
            }
        });
        canvasPrototype.toBlob = (callback) => callback(new Blob(['jpeg'], { type: 'image/jpeg' }));

        // health_insurance has 5 pages and a text layer without circular wording (warning); no OCR is needed for it.
        document.defaultView.pdfjsLib = createPdfJsMock({
            residence_application_form: { pages: [{ text: '' }] },
            photographs: { pages: [{ text: '' }] },
            health_insurance: { pages: Array.from({ length: 5 }, () => ({ text: 'Kapsam ve poliçe bilgileri özeti.' })) }
        });
        // The OCR transport is fetch('/api/ocr'); answer it with one page of text and record each call.
        // Any other URL fails loudly instead of reaching the network.
        const ocrCalls = [];
        globalThis.fetch = (url) => {
            if (String(url).startsWith('/api/ocr')) {
                ocrCalls.push(String(url));
                return Promise.resolve(new Response(JSON.stringify({
                    responses: [{ textAnnotations: [{ description: 'Başvuru No: 2026-09-123456' }] }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.reject(new Error(`Unexpected fetch in test: ${url}`));
        };

        const baseApplication = {
            passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
            application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
            updated_at: '2026-09-30T10:00:00.000Z'
        };
        const queueItems = [
            { ...baseApplication, id: 'app-001', student_number: 'STU-001' },
            { ...baseApplication, id: 'app-002', student_number: 'STU-002' },
            { ...baseApplication, id: 'app-003', student_number: 'STU-003' },
            { ...baseApplication, id: 'app-004', student_number: 'STU-004', pre_review_level: 'clean', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } }
        ];
        const codesByApplication = {
            'app-001': ['residence_application_form'],
            'app-002': ['photographs'],
            'app-003': ['health_insurance'],
            'app-004': []
        };
        const bytesFor = (code) => encode(`FIXTURE:${code}`);
        const fetchedIds = [];
        const saved = [];
        const api = {
            async queryApplications() {
                return createQueuePayload(queueItems.map((item) => ({ ...item })));
            },
            async getApplication(applicationId) {
                fetchedIds.push(applicationId);
                return {
                    application: { ...baseApplication, id: applicationId },
                    documents: codesByApplication[applicationId].map((code) => ({
                        code, label_key: 'documentResidenceApplicationForm', revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: false,
                        can_request_resubmission: false
                    }))
                };
            },
            async createArchiveManifest(applicationId) {
                return { files: codesByApplication[applicationId].map((code) => ({
                    code, entry_name: `01-${code}.pdf`, media_type: 'application/pdf', byte_size: bytesFor(code).byteLength,
                    expected_revision_number: 1, object_identity: `identity-${applicationId}-${code}`
                })) };
            },
            async readArchiveFile(_applicationId, file) { return new Response(bytesFor(file.code)); },
            async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
        };
        initWorkspaceNavigation();
        initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
        document.querySelector('.home-actions [data-workspace-view="applications"]').click();

        // No button click: the run starts by itself once the queue has loaded.
        const deadline = Date.now() + 3000;
        while (!root.querySelector('.staff-batch-pre-review-status')?.textContent.startsWith('Toplu ön kontrol tamamlandı') && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }

        // Only the three unscanned rows are read; the already-scanned row is left alone.
        // The rows run one at a time in queue order; results are still compared per application id.
        assert.deepEqual(fetchedIds, ['app-001', 'app-002', 'app-003']);
        assert.equal(saved.length, 3);
        const savedById = Object.fromEntries(saved);
        assert.deepEqual(Object.keys(savedById).sort(), ['app-001', 'app-002', 'app-003']);
        // Stage 2 OCR runs only for the high_risk residence form; the clean photographs and the text-layer insurance file make no call.
        assert.equal(ocrCalls.length, 1);
        assert.deepEqual(
            Object.fromEntries(Object.entries(savedById).map(([id, payload]) => [id, payload.ocr_pages_used])),
            { 'app-001': 1, 'app-002': 0, 'app-003': 0 }
        );
        assert.deepEqual(
            Object.fromEntries(Object.entries(savedById).map(([id, payload]) => [id, payload.overall_level])),
            { 'app-001': 'high_risk', 'app-002': 'clean', 'app-003': 'warning' }
        );
        assert.equal(
            root.querySelector('.staff-batch-pre-review-status').textContent,
            'Toplu ön kontrol tamamlandı: 3 / 3 · Temiz: 1 · Uyarı: 1 · Riskli: 1'
        );
        assert.ok(root.querySelector('.pre-review-badge-clean'), 'green badge rendered');
        assert.ok(root.querySelector('.pre-review-badge-warning'), 'yellow badge rendered');
        assert.ok(root.querySelector('.pre-review-badge-high_risk'), 'red badge rendered');
        // Idle after a finished run: the result message stays, and the bar has no buttons at all.
        assert.equal(root.querySelector('[data-action="batch-pre-review"]'), null);
        assert.equal(root.querySelector('.staff-batch-pre-review button'), null);
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.deepEqual(fetchedIds, ['app-001', 'app-002', 'app-003']);
    } finally {
        canvasPrototype.getContext = originalGetContext;
        canvasPrototype.toBlob = originalToBlob;
        globalThis.fetch = originalFetch;
    }
});

test('queue high-risk badge opens a reason card with Turkish titles and flag messages; Önizle previews on the queue and closing keeps the card open', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const flaggedMessage = 'Belge yanlış alana yüklenmiş.';
    const warningMessage = 'Form kısmen okunabiliyor.';
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz', application_type: 'renewal',
        status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z', updated_at: '2026-09-30T10:00:00.000Z'
    };
    const flaggedApplication = {
        ...baseApplication, id: 'app-001', student_number: 'STU-001', pre_review_level: 'high_risk',
        pre_review_summary: {
            by_code: {
                passport: { level: 'high_risk', flags: [{ code: 'wrong_document_slot', level: 'high_risk', message: flaggedMessage }] },
                photographs: { level: 'clean', flags: [] },
                residence_application_form: { level: 'warning', flags: [{ code: 'partial_read', level: 'warning', message: warningMessage }] }
            },
            ocr_pages_used: 0
        }
    };
    const cleanApplication = {
        ...baseApplication, id: 'app-002', student_number: 'STU-002', pre_review_level: 'clean',
        pre_review_summary: { by_code: {}, ocr_pages_used: 0 }
    };
    const documentItems = [
        { code: 'passport', label_key: 'documentPassport', filename: 'passport.pdf', revision_number: 1, revision_status: 'submitted',
            upload_status: 'finalized', scan_status: 'clean', access_available: true, can_request_resubmission: false },
        { code: 'residence_application_form', label_key: 'documentResidenceApplicationForm', filename: 'form.pdf', revision_number: 1,
            revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: true, can_request_resubmission: false }
    ];
    const previewRequests = [];
    const saved = [];
    const api = {
        async queryApplications() { return createQueuePayload([{ ...flaggedApplication }, { ...cleanApplication }]); },
        async readApplicationDetail() { return { application: { ...flaggedApplication }, documents: documentItems.map((item) => ({ ...item })) }; },
        async createPreviewCapability(applicationId, code) {
            previewRequests.push([applicationId, code]);
            return {
                url: 'blob:https://portal.test/00000000-0000-4000-8000-000000000001',
                expires_at: new Date(Date.now() + 60_000).toISOString(),
                media_type: 'image/png',
                blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
            };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await waitUntil(() => root.querySelector('.pre-review-badge-clickable'), 'the queue renders the clickable risk badge');

    // Only the warning/high_risk row gets the button; the clean row keeps a plain badge.
    assert.equal(root.querySelectorAll('.pre-review-badge-clickable').length, 1);
    assert.equal(root.querySelector('tr[data-application-id="app-002"] .pre-review-badge-clean').tagName, 'SPAN');
    const toggleSelector = 'tr[data-application-id="app-001"] [data-action="toggle-pre-review-card"]';
    assert.equal(root.querySelector(toggleSelector).textContent, 'Riskli (2)');
    assert.equal(root.querySelector(toggleSelector).getAttribute('aria-expanded'), 'false');
    assert.equal(root.querySelector('.staff-pre-review-popover'), null);

    root.querySelector(toggleSelector).click();
    const card = root.querySelector('.staff-pre-review-popover');
    assert.ok(card, 'clicking the badge opens the reason card');
    assert.equal(card.getAttribute('role'), 'region');
    assert.equal(card.getAttribute('aria-label'), 'Ön kontrol nedenleri');
    assert.equal(card.querySelector('.staff-pre-review-popover-head strong').textContent, 'Ön Kontrol Nedenleri');
    assert.equal(root.querySelector(toggleSelector).getAttribute('aria-expanded'), 'true');
    // Clean documents are left out; titles come from PRE_REVIEW_DOCUMENT_LABELS.
    assert.deepEqual(
        [...card.querySelectorAll('.staff-pre-review-popover-doc')].map((node) => node.textContent),
        ['Pasaport ve Vize', 'İkamet İzni Başvuru Formu']
    );
    assert.deepEqual(
        [...card.querySelectorAll('.staff-pre-review-popover-flags li')].map((node) => node.textContent),
        [flaggedMessage, warningMessage]
    );
    assert.equal(card.querySelector('.staff-pre-review-popover-empty'), null);

    root.querySelector('[data-action="close-pre-review-card"]').click();
    assert.equal(root.querySelector('.staff-pre-review-popover'), null);
    root.querySelector(toggleSelector).click();
    assert.ok(root.querySelector('.staff-pre-review-popover'), 'the badge reopens the card');

    const previewButton = root.querySelector('.staff-pre-review-popover-preview[data-document-code="passport"]');
    assert.equal(previewButton.textContent, 'Önizle');
    previewButton.click();
    await waitUntil(() => {
        const preview = root.querySelector('.staff-document-preview');
        return previewRequests.length === 1 && preview && !preview.textContent.includes('hazırlanıyor');
    }, 'Önizle opens the flagged document preview on the queue');
    // Önizle stays on the queue: no detail view is opened, and the reason card remains open behind the preview.
    assert.equal(root.dataset.staffView, 'queue');
    assert.equal(root.querySelector('.staff-application-detail-view'), null);
    assert.deepEqual(previewRequests, [['app-001', 'passport']]);
    assert.equal(root.querySelector('.staff-document-preview').getAttribute('aria-label'), 'Belge önizlemesi: passport.pdf');
    assert.equal(root.querySelector('.staff-document-preview').textContent.includes('açılamadı'), false);
    assert.ok(root.querySelector('.staff-pre-review-popover'), 'the reason card stays open while the preview is shown');

    root.querySelector('[data-action="close-document-preview"]').click();
    assert.equal(root.dataset.staffView, 'queue');
    assert.equal(root.querySelector('.staff-document-preview'), null);
    // Closing the preview returns to the same reason card, still open, and focuses its Önizle button.
    assert.ok(root.querySelector('.staff-pre-review-popover'), 'closing the preview keeps the reason card open');
    assert.equal(root.querySelector(toggleSelector).getAttribute('aria-expanded'), 'true');
    assert.equal(root.querySelector('.staff-application-detail-view'), null);
    assert.equal(
        document.activeElement,
        root.querySelector('.staff-pre-review-popover-preview[data-document-code="passport"]')
    );
    // The application already has a saved level, so previewing a flagged document does not re-run Ön Kontrol.
    assert.deepEqual(saved, []);
});

test('batch Ön Kontrol bar shows the system-wide pre_review_progress and advances as each unscanned row finishes', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const canvasPrototype = document.defaultView.HTMLCanvasElement.prototype;
    const originalGetContext = canvasPrototype.getContext;
    const originalToBlob = canvasPrototype.toBlob;
    const originalFetch = globalThis.fetch;
    try {
        // Same stubs and fixtures as the auto-start batch test: app-001 high_risk, app-002 clean, app-003 warning.
        canvasPrototype.getContext = () => ({
            getImageData(_x, _y, width, height) {
                return { width, height, data: new Uint8ClampedArray(width * height * 4) };
            }
        });
        canvasPrototype.toBlob = (callback) => callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
        document.defaultView.pdfjsLib = createPdfJsMock({
            residence_application_form: { pages: [{ text: '' }] },
            photographs: { pages: [{ text: '' }] },
            health_insurance: { pages: Array.from({ length: 5 }, () => ({ text: 'Kapsam ve poliçe bilgileri özeti.' })) }
        });
        globalThis.fetch = (url) => {
            if (String(url).startsWith('/api/ocr')) {
                return Promise.resolve(new Response(JSON.stringify({
                    responses: [{ textAnnotations: [{ description: 'Başvuru No: 2026-09-123456' }] }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.reject(new Error(`Unexpected fetch in test: ${url}`));
        };

        const baseApplication = {
            passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
            application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
            updated_at: '2026-09-30T10:00:00.000Z'
        };
        const queueItems = [
            { ...baseApplication, id: 'app-001', student_number: 'STU-001' },
            { ...baseApplication, id: 'app-002', student_number: 'STU-002' },
            { ...baseApplication, id: 'app-003', student_number: 'STU-003' },
            { ...baseApplication, id: 'app-004', student_number: 'STU-004', pre_review_level: 'clean', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } }
        ];
        const codesByApplication = {
            'app-001': ['residence_application_form'],
            'app-002': ['photographs'],
            'app-003': ['health_insurance'],
            'app-004': []
        };
        const bytesFor = (code) => encode(`FIXTURE:${code}`);
        const readStatus = () => root.querySelector('.staff-batch-pre-review-status')?.textContent ?? null;
        // The bar text read just before each row starts: it shows the counter after every row that finished before it.
        const statusBeforeRow = [];
        const saved = [];
        const api = {
            async queryApplications() {
                // The system-wide counter covers all online applications (12 of 50 have a level), not just this page.
                return { ...createQueuePayload(queueItems.map((item) => ({ ...item }))), pre_review_progress: { scanned: 12, total: 50 } };
            },
            async getApplication(applicationId) {
                statusBeforeRow.push(readStatus());
                return {
                    application: { ...baseApplication, id: applicationId },
                    documents: codesByApplication[applicationId].map((code) => ({
                        code, label_key: 'documentResidenceApplicationForm', revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: false,
                        can_request_resubmission: false
                    }))
                };
            },
            async createArchiveManifest(applicationId) {
                return { files: codesByApplication[applicationId].map((code) => ({
                    code, entry_name: `01-${code}.pdf`, media_type: 'application/pdf', byte_size: bytesFor(code).byteLength,
                    expected_revision_number: 1, object_identity: `identity-${applicationId}-${code}`
                })) };
            },
            async readArchiveFile(_applicationId, file) { return new Response(bytesFor(file.code)); },
            async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
        };
        initWorkspaceNavigation();
        initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
        document.querySelector('.home-actions [data-workspace-view="applications"]').click();

        // Finished state: 12 + 3 first-time reviews = 15 of 50, with this run's counts; the run stops on its own.
        await waitUntil(() => readStatus() === 'Ön kontrol: 15 / 50 · Temiz: 1 · Uyarı: 1 · Riskli: 1'
            && root.querySelector('[data-action="stop-batch-pre-review"]') === null,
        'the finished run shows the advanced system-wide counter');
        assert.equal(saved.length, 3);
        // The rows run one at a time: each detail request starts after the previous row finished, so it reads the counter
        // that row left behind (the run's counts show once a row is done). The final counter proves each first-time review moved it once.
        assert.deepEqual(statusBeforeRow, [
            'Ön kontrol: 12 / 50',
            'Ön kontrol: 13 / 50 · Temiz: 0 · Uyarı: 0 · Riskli: 1',
            'Ön kontrol: 14 / 50 · Temiz: 1 · Uyarı: 0 · Riskli: 1'
        ]);
        // The counter is the global one; the already-scanned row is not a target and adds nothing.
        assert.equal(root.querySelector('.staff-batch-pre-review button'), null);
    } finally {
        canvasPrototype.getContext = originalGetContext;
        canvasPrototype.toBlob = originalToBlob;
        globalThis.fetch = originalFetch;
    }
});

test('batch Ön Kontrol bar renders clean, warning and high_risk from pre_review_progress and advances the matching counter as each row is saved', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const canvasPrototype = document.defaultView.HTMLCanvasElement.prototype;
    const originalGetContext = canvasPrototype.getContext;
    const originalToBlob = canvasPrototype.toBlob;
    const originalFetch = globalThis.fetch;
    try {
        // Same stubs and fixtures as the batch test above: its three rows finish as one clean, one warning and one high_risk.
        canvasPrototype.getContext = () => ({
            getImageData(_x, _y, width, height) {
                return { width, height, data: new Uint8ClampedArray(width * height * 4) };
            }
        });
        canvasPrototype.toBlob = (callback) => callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
        document.defaultView.pdfjsLib = createPdfJsMock({
            residence_application_form: { pages: [{ text: '' }] },
            photographs: { pages: [{ text: '' }] },
            health_insurance: { pages: Array.from({ length: 5 }, () => ({ text: 'Kapsam ve poliçe bilgileri özeti.' })) }
        });
        globalThis.fetch = (url) => {
            if (String(url).startsWith('/api/ocr')) {
                return Promise.resolve(new Response(JSON.stringify({
                    responses: [{ textAnnotations: [{ description: 'Başvuru No: 2026-09-123456' }] }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.reject(new Error(`Unexpected fetch in test: ${url}`));
        };

        const baseApplication = {
            passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
            application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
            updated_at: '2026-09-30T10:00:00.000Z'
        };
        const queueItems = [
            { ...baseApplication, id: 'app-001', student_number: 'STU-001' },
            { ...baseApplication, id: 'app-002', student_number: 'STU-002' },
            { ...baseApplication, id: 'app-003', student_number: 'STU-003' }
        ];
        const codesByApplication = {
            'app-001': ['residence_application_form'],
            'app-002': ['photographs'],
            'app-003': ['health_insurance']
        };
        const bytesFor = (code) => encode(`FIXTURE:${code}`);
        const readStatus = () => root.querySelector('.staff-batch-pre-review-status')?.textContent ?? null;
        // Each save waits until the test releases it, so the bar can be read after every single finished row.
        const savedLevels = new Map();
        const releases = new Map();
        const api = {
            async queryApplications() {
                // Server counter: 12 of 50 applications scanned, with 5 clean, 2 warning and 5 high_risk among them.
                return {
                    ...createQueuePayload(queueItems.map((item) => ({ ...item }))),
                    pre_review_progress: { scanned: 12, total: 50, clean: 5, warning: 2, high_risk: 5 }
                };
            },
            async getApplication(applicationId) {
                return {
                    application: { ...baseApplication, id: applicationId },
                    documents: codesByApplication[applicationId].map((code) => ({
                        code, label_key: 'documentResidenceApplicationForm', revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: false,
                        can_request_resubmission: false
                    }))
                };
            },
            async createArchiveManifest(applicationId) {
                return { files: codesByApplication[applicationId].map((code) => ({
                    code, entry_name: `01-${code}.pdf`, media_type: 'application/pdf', byte_size: bytesFor(code).byteLength,
                    expected_revision_number: 1, object_identity: `identity-${applicationId}-${code}`
                })) };
            },
            async readArchiveFile(_applicationId, file) { return new Response(bytesFor(file.code)); },
            savePreReview(applicationId, payload) {
                savedLevels.set(applicationId, payload.overall_level);
                return new Promise((resolve) => releases.set(applicationId, () => resolve({})));
            }
        };
        initWorkspaceNavigation();
        initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
        document.querySelector('.home-actions [data-workspace-view="applications"]').click();

        const counterText = (scanned, levels) =>`Ön kontrol: ${scanned} / 50 · Temiz: ${levels.clean} · Uyarı: ${levels.warning} · Riskli: ${levels.high_risk}`;
        const levels = { clean: 5, warning: 2, high_risk: 5 };
        let scanned = 12;
        await waitUntil(() => readStatus() === counterText(scanned, levels),
            'the bar renders the global counter with all three level counts');
        // Rows run one at a time: each one waits at its save, and the counter moves only once that save is released.
        for (const applicationId of ['app-001', 'app-002', 'app-003']) {
            await waitUntil(() => releases.has(applicationId), `${applicationId} waits at its save`);
            assert.equal(readStatus(), counterText(scanned, levels), `the counter is unchanged while ${applicationId} is saving`);
            // A save with no prior level is a first-time review: scanned and the counter of its own level move by one.
            releases.get(applicationId)();
            releases.delete(applicationId);
            const level = savedLevels.get(applicationId);
            scanned += 1;
            levels[level] += 1;
            await waitUntil(() => readStatus() === counterText(scanned, levels),
                `the ${level} counter advances as ${applicationId} finishes`);
        }
        // The three rows covered every level, and the bar ends where the three first-time reviews put it.
        assert.deepEqual([...savedLevels.values()], ['high_risk', 'clean', 'warning']);
        assert.equal(readStatus(), 'Ön kontrol: 15 / 50 · Temiz: 6 · Uyarı: 3 · Riskli: 6');
        await waitUntil(() => root.querySelector('[data-action="stop-batch-pre-review"]') === null,
            'the run stops once no unscanned row is left');
        assert.equal(readStatus(), 'Ön kontrol: 15 / 50 · Temiz: 6 · Uyarı: 3 · Riskli: 6');
        assert.equal(root.querySelector('.staff-batch-pre-review button'), null);
    } finally {
        canvasPrototype.getContext = originalGetContext;
        canvasPrototype.toBlob = originalToBlob;
        globalThis.fetch = originalFetch;
    }
});

test('batch Ön Kontrol bar stays visible when every row on the page is already scanned, showing the global counter with no buttons', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const queueItems = [
        { ...baseApplication, id: 'app-001', student_number: 'STU-001', pre_review_level: 'clean', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } },
        { ...baseApplication, id: 'app-002', student_number: 'STU-002', pre_review_level: 'warning', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } }
    ];
    const detailRequests = [];
    const api = {
        async queryApplications() {
            return { ...createQueuePayload(queueItems.map((item) => ({ ...item }))), pre_review_progress: { scanned: 12, total: 50 } };
        },
        async getApplication(applicationId) {
            detailRequests.push(applicationId);
            return { application: { ...baseApplication, id: applicationId }, documents: [] };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview() { return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    await waitUntil(() => root.querySelector('.staff-batch-pre-review-status')?.textContent === 'Ön kontrol: 12 / 50',
        'the idle bar shows the global counter when every page row is already scanned');
    const status = root.querySelector('.staff-batch-pre-review-status');
    assert.equal(status.getAttribute('role'), 'status');
    assert.equal(root.querySelector('.staff-batch-pre-review').querySelectorAll('button').length, 0);
    // Nothing is unscanned, so no batch run starts and no application detail is fetched.
    assert.deepEqual(detailRequests, []);
    assert.equal(root.querySelector('[data-action="stop-batch-pre-review"]'), null);
    assert.equal(root.querySelector('[data-action="resume-batch-pre-review"]'), null);
});

test('continuous Ön Kontrol pages through every unscanned application with pre_review unscanned and follows server progress', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    // Documents are empty, so no PDF is read and no OCR runs: the rules give every application a clean level.
    document.defaultView.pdfjsLib = createPdfJsMock({});
    const ids = Array.from({ length: 30 }, (_, index) => `app-${String(index + 1).padStart(3, '0')}`);
    const visibleIds = ['app-001', 'app-002'];
    // Server-side state: the level of every application (null = unscanned).
    const levels = new Map(ids.map((id) => [id, null]));
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const toQueueItem = (id) => ({ ...baseApplication, id, student_number: `STU-${id}`, pre_review_level: levels.get(id) });
    const progressNow = () => ({ scanned: ids.filter((id) => levels.get(id)).length, total: ids.length });
    const readStatus = () => root.querySelector('.staff-batch-pre-review-status')?.textContent ?? null;
    const unscannedQueries = [];
    const detailRequests = [];
    const saved = [];
    let otherPcReviewed = false;
    const api = {
        async queryApplications(query) {
            if (query.pre_review !== 'unscanned') {
                return { ...createQueuePayload(visibleIds.map(toQueueItem)), pre_review_progress: progressNow() };
            }
            unscannedQueries.push(query);
            // Another PC reviews app-030 while this PC is scanning; the server reports it in the progress and no longer lists it.
            if (!otherPcReviewed) {
                otherPcReviewed = true;
                levels.set('app-030', 'clean');
            }
            const unscanned = ids.filter((id) => !levels.get(id));
            const start = (query.page - 1) * query.page_size;
            const pageIds = unscanned.slice(start, start + query.page_size);
            return { ...createQueuePayload(pageIds.map(toQueueItem)), pre_review_progress: progressNow() };
        },
        async getApplication(applicationId) {
            detailRequests.push(applicationId);
            return {
                application: { ...baseApplication, id: applicationId, pre_review_level: levels.get(applicationId), pre_review_summary: null },
                documents: []
            };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) {
            saved.push([applicationId, payload]);
            levels.set(applicationId, payload.overall_level);
            return {};
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    // Finished when the system-wide counter reaches the total and the run has stopped on its own.
    await waitUntil(() => readStatus()?.startsWith('Ön kontrol: 30 / 30')
        && root.querySelector('[data-action="stop-batch-pre-review"]') === null,
    'the continuous scan drains the backlog and the counter reaches the total');

    // Every server request for the backlog asks for unscanned applications with the queue's page size.
    assert.ok(unscannedQueries.length >= 2, 'the backlog beyond the visible page is read from the server');
    for (const query of unscannedQueries) {
        assert.equal(query.pre_review, 'unscanned');
        assert.equal(query.status, 'all');
        assert.equal(query.page_size, 25);
        assert.equal('limit' in query, false);
        // With 27 unscanned applications at most two pages exist.
        assert.ok(query.page >= 1 && query.page <= 2, `page ${query.page} is within the backlog`);
    }
    // Each unscanned application is reviewed exactly once; the one another PC reviewed is never fetched or saved.
    assert.deepEqual(saved.map(([applicationId]) => applicationId).sort(), ids.filter((id) => id !== 'app-030'));
    assert.equal(new Set(detailRequests).size, detailRequests.length);
    assert.equal(detailRequests.includes('app-030'), false);
    // 30 / 30 is only reached because the server's progress (which counts app-030) is taken into the counter.
    assert.ok(readStatus().startsWith('Ön kontrol: 30 / 30'));
});

test('batch Ön Kontrol skips an application another PC already reviewed: no OCR, no save, and the row shows that level', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const originalFetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = originalFetch; });
    document.defaultView.pdfjsLib = createPdfJsMock({ residence_application_form: { pages: [{ text: '' }] } });
    const ocrCalls = [];
    globalThis.fetch = (url) => {
        if (String(url).startsWith('/api/ocr')) ocrCalls.push(String(url));
        return Promise.reject(new Error(`Unexpected fetch in test: ${url}`));
    };
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const queryCalls = [];
    const fileReads = [];
    const saved = [];
    const api = {
        async queryApplications(query) {
            queryCalls.push(query);
            return createQueuePayload([{ ...baseApplication, id: 'app-001', student_number: 'STU-001' }]);
        },
        async getApplication(applicationId) {
            // Another PC saved this application a moment ago; this PC's queue snapshot still shows it unscanned.
            return {
                application: {
                    ...baseApplication, id: applicationId, pre_review_level: 'warning',
                    pre_review_summary: { by_code: {}, ocr_pages_used: 0 }
                },
                documents: [{
                    code: 'residence_application_form', label_key: 'documentResidenceApplicationForm', revision_number: 1,
                    revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', access_available: false,
                    can_request_resubmission: false
                }]
            };
        },
        async createArchiveManifest(applicationId) { fileReads.push(['manifest', applicationId]); return { files: [] }; },
        async readArchiveFile() { fileReads.push(['file']); return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    await waitUntil(() => root.querySelector('.staff-batch-pre-review-status')?.textContent.startsWith('Toplu ön kontrol tamamlandı'),
        'the one-row run finishes');
    assert.deepEqual(saved, []);
    assert.deepEqual(fileReads, []);
    assert.deepEqual(ocrCalls, []);
    assert.ok(root.querySelector('tr[data-application-id="app-001"] .pre-review-badge-warning'), 'the row shows the level the other PC saved');
    assert.equal(
        root.querySelector('.staff-batch-pre-review-status').textContent,
        'Toplu ön kontrol tamamlandı: 1 / 1 · Temiz: 0 · Uyarı: 0 · Riskli: 0'
    );
    // Without a pre_review_progress counter the queue never asks for the unscanned backlog.
    assert.equal(queryCalls.some((query) => query.pre_review === 'unscanned'), false);
});

test('background Ön Kontrol starts on any staff screen without opening the queue and scans every unscanned application', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    // Documents are empty, so no PDF is read and every application gets a clean level.
    document.defaultView.pdfjsLib = createPdfJsMock({});
    const ids = ['app-001', 'app-002', 'app-003'];
    const levels = new Map(ids.map((id) => [id, null]));
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const queryCalls = [];
    const saved = [];
    const viewEvents = [];
    document.addEventListener('workspace:view-changed', (event) => viewEvents.push(event.detail?.viewName));
    const api = {
        async queryApplications(query) {
            queryCalls.push(query);
            const unscanned = ids.filter((id) => !levels.get(id));
            const start = (query.page - 1) * query.page_size;
            const pageIds = unscanned.slice(start, start + query.page_size);
            return {
                ...createQueuePayload(pageIds.map((id) => ({ ...baseApplication, id, student_number: `STU-${id}` }))),
                pre_review_progress: { scanned: ids.length - unscanned.length, total: ids.length }
            };
        },
        async getApplication(applicationId) {
            return { application: { ...baseApplication, id: applicationId, pre_review_summary: null }, documents: [] };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) {
            saved.push([applicationId, payload.overall_level]);
            levels.set(applicationId, payload.overall_level);
            return {};
        }
    };
    // No view change is dispatched: the staff member never opens the applications queue.
    initializeStaffApplicationsManager(root, api, { autoStartBackground: true, backgroundStartDelayMs: 0, batchPreReviewItemDelayMs: 0 });

    await waitUntil(() => saved.length === ids.length, 'the background scanner saves a result for every unscanned application');
    // The probe asks for one unscanned application; the backlog is then read as unscanned pages only.
    assert.deepEqual(queryCalls[0], { status: 'all', pre_review: 'unscanned', page: 1, page_size: 1 });
    assert.ok(queryCalls.every((query) => query.pre_review === 'unscanned'), 'every server request is an unscanned probe or page');
    assert.deepEqual(saved.map(([applicationId]) => applicationId).sort(), ids);
    assert.deepEqual(viewEvents, []);
    // The queue is not loaded, so the batch bar is not drawn on this (hidden) queue.
    assert.equal(root.querySelector('.staff-batch-pre-review-status'), null);
});

test('recognizePageText queues OCR calls one at a time and retries a 429 answer once', async (context) => {
    const originalFetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = originalFetch; });
    const script = new Map([['page-a', [429, 200]], ['page-b', [200]]]);
    const calls = [];
    let inFlight = 0;
    let maxInFlight = 0;
    globalThis.fetch = async (_url, init) => {
        const label = await init.body.text();
        calls.push(label);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight -= 1;
        const status = script.get(label).shift();
        const body = status === 200 ? JSON.stringify({ responses: [{ textAnnotations: [{ description: label }] }] }) : '{}';
        return new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
    };
    const [first, second] = await Promise.all([
        recognizePageText(new Blob(['page-a']), { retryDelayMs: 1 }),
        recognizePageText(new Blob(['page-b']), { retryDelayMs: 1 })
    ]);
    assert.equal(first, 'page-a');
    assert.equal(second, 'page-b');
    // The retry of page-a happens before page-b starts, and no two OCR calls overlap.
    assert.deepEqual(calls, ['page-a', 'page-a', 'page-b']);
    assert.equal(maxInFlight, 1);
});

test('recognizePageText fails with PRE_REVIEW_OCR_FAILED when the single 503 retry is also refused', async (context) => {
    const originalFetch = globalThis.fetch;
    context.after(() => { globalThis.fetch = originalFetch; });
    let calls = 0;
    globalThis.fetch = async () => {
        calls += 1;
        return new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
    };
    await assert.rejects(
        () => recognizePageText(new Blob(['page-c']), { retryDelayMs: 1 }),
        { code: 'PRE_REVIEW_OCR_FAILED' }
    );
    assert.equal(calls, 2);
});

test('runTwoStageApplicationPreReview downloads each PDF only once, even when Stage 2 runs OCR on it', async () => {
    const codes = ['residence_application_form', 'student_certificate', 'photographs'];
    const fixtures = Object.fromEntries(codes.map((code) => [code, { pages: [{ text: '' }] }]));
    const ocrCalls = [];
    const { input, readCalls } = createRunnerInput({
        codes,
        fixtures,
        ocrFetch: async (blob) => { ocrCalls.push(blob); return 'Başvuru No: 2026-09-123456'; }
    });

    const result = await runTwoStageApplicationPreReview(input);

    // Stage 2 OCRs the two priority scans; photographs is not a priority code.
    assert.equal(ocrCalls.length, 2);
    assert.equal(result.ocr_pages_used, 2);
    // Every archive file is read exactly once: Stage 2 reopens the retained bytes instead of downloading again.
    const fileReads = readCalls.filter(([kind]) => kind === 'file');
    assert.equal(fileReads.length, codes.length);
    for (const code of codes) {
        assert.equal(fileReads.filter(([, readCode]) => readCode === code).length, 1, `${code} is downloaded once`);
    }
    // The single-pass entry point reaches the same result for the same documents.
    assert.deepEqual(await runApplicationPreReview(input), result);
});

test('off-screen batch completions update the status text in place and do not re-render the queue table', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    // The applications carry no documents, so the rules give each one a clean level without reading any PDF.
    document.defaultView.pdfjsLib = createPdfJsMock({});
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    // The visible page is fully scanned; the two unscanned applications are only reachable through the continuous scan.
    const visibleItems = [
        { ...baseApplication, id: 'app-001', student_number: 'STU-001', pre_review_level: 'clean', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } },
        { ...baseApplication, id: 'app-002', student_number: 'STU-002', pre_review_level: 'warning', pre_review_summary: { by_code: {}, ocr_pages_used: 0 } }
    ];
    const offScreenIds = ['app-010', 'app-011'];
    const levels = new Map(offScreenIds.map((id) => [id, null]));
    const releases = new Map();
    const saved = [];
    const progressNow = () => ({ scanned: 10 + offScreenIds.filter((id) => levels.get(id)).length, total: 12 });
    const readStatus = () => root.querySelector('.staff-batch-pre-review-status')?.textContent ?? null;
    const api = {
        async queryApplications(query) {
            if (query.pre_review === 'unscanned') {
                const unscanned = offScreenIds.filter((id) => !levels.get(id));
                return {
                    ...createQueuePayload(unscanned.map((id) => ({ ...baseApplication, id, student_number: `STU-${id}`, pre_review_level: null }))),
                    pre_review_progress: progressNow()
                };
            }
            return { ...createQueuePayload(visibleItems.map((item) => ({ ...item }))), pre_review_progress: progressNow() };
        },
        async getApplication(applicationId) {
            return { application: { ...baseApplication, id: applicationId, pre_review_level: null, pre_review_summary: null }, documents: [] };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        savePreReview(applicationId, payload) {
            saved.push([applicationId, payload.overall_level]);
            levels.set(applicationId, payload.overall_level);
            // Each save waits until the test releases it, so the live run can be inspected between completions.
            return new Promise((resolve) => releases.set(applicationId, () => { releases.delete(applicationId); resolve({}); }));
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    // Once an off-screen application waits at its save, the live run has rendered its bar (Durdur included).
    // The two applications are shuffled into a round, so the test takes whichever one is waiting rather than a fixed id.
    await waitUntil(() => releases.size === 1, 'one off-screen application waits at its save');
    assert.equal(readStatus(), 'Ön kontrol: 10 / 12');
    assert.ok(root.querySelector('[data-action="stop-batch-pre-review"]'), 'the live run shows Durdur');
    const panel = root.querySelector('.staff-applications-queue');
    const statusNode = root.querySelector('.staff-batch-pre-review-status');

    const [firstId] = releases.keys();
    releases.get(firstId)();
    await waitUntil(() => readStatus() === 'Ön kontrol: 11 / 12 · Temiz: 1 · Uyarı: 0 · Riskli: 0',
        'the off-screen completion moves the counter in the status line');
    assert.equal(root.querySelector('.staff-batch-pre-review-status'), statusNode, 'the status element is updated in place');
    assert.equal(root.querySelector('.staff-applications-queue'), panel, 'the queue table is not rebuilt for an off-screen completion');
    assert.ok(root.querySelector('tr[data-application-id="app-001"] .pre-review-badge-clean'), 'the visible rows keep their badges');

    await waitUntil(() => releases.size === 1, 'the other off-screen application waits at its save');
    const [secondId] = releases.keys();
    releases.get(secondId)();
    await waitUntil(() => readStatus() === 'Ön kontrol: 12 / 12 · Temiz: 2 · Uyarı: 0 · Riskli: 0'
        && root.querySelector('[data-action="stop-batch-pre-review"]') === null,
    'the run finishes and the bar drops its Durdur button');
    assert.deepEqual(saved.map(([applicationId]) => applicationId).sort(), ['app-010', 'app-011']);
    assert.ok(saved.every(([, level]) => level === 'clean'));
    assert.equal(root.querySelector('.staff-batch-pre-review button'), null);
});

test('an open PDF preview keeps its drawn page while a batch pre-review finishes a visible row and the run ends', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    // jsdom canvases have no 2D context; this stand-in lets the page render draw into a real-sized canvas.
    document.defaultView.HTMLCanvasElement.prototype.getContext = () => ({});
    document.defaultView.pdfjsLib = createPdfJsMock({ passport: { pages: [{ text: '' }] } });
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz', application_type: 'renewal',
        status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z', updated_at: '2026-09-30T10:00:00.000Z'
    };
    const flaggedApplication = {
        ...baseApplication, id: 'app-001', student_number: 'STU-001', pre_review_level: 'high_risk',
        pre_review_summary: {
            by_code: { passport: { level: 'high_risk', flags: [{ code: 'wrong_document_slot', level: 'high_risk', message: 'Belge yanlış alana yüklenmiş.' }] } },
            ocr_pages_used: 0
        }
    };
    const documentItems = [
        { code: 'passport', label_key: 'documentPassport', filename: 'passport.pdf', revision_number: 1, revision_status: 'submitted',
            upload_status: 'finalized', scan_status: 'clean', access_available: true, can_request_resubmission: false }
    ];
    // The unscanned row is on the visible page, so its completion updates a visible badge; the save waits for the test.
    let unscannedSaved = false;
    const releases = new Map();
    const unscannedRow = () => ({
        ...baseApplication, id: 'app-002', student_number: 'STU-002',
        pre_review_level: unscannedSaved ? 'clean' : null,
        pre_review_summary: unscannedSaved ? { by_code: {}, ocr_pages_used: 0 } : null
    });
    const progress = () => ({ scanned: unscannedSaved ? 2 : 1, total: 2 });
    const readStatus = () => root.querySelector('.staff-batch-pre-review-status')?.textContent ?? null;
    const api = {
        async queryApplications(query) {
            const items = query.pre_review === 'unscanned'
                ? (unscannedSaved ? [] : [unscannedRow()])
                : [{ ...flaggedApplication }, unscannedRow()];
            return { ...createQueuePayload(items), pre_review_progress: progress() };
        },
        async readApplicationDetail() {
            return { application: { ...flaggedApplication }, documents: documentItems.map((item) => ({ ...item })) };
        },
        async getApplication() {
            return { application: unscannedRow(), documents: [] };
        },
        async createPreviewCapability(applicationId, code) {
            return {
                url: 'blob:https://portal.test/00000000-0000-4000-8000-000000000002',
                expires_at: new Date(Date.now() + 60_000).toISOString(),
                media_type: 'application/pdf',
                blob: new Blob([encode(`FIXTURE:${code}`)], { type: 'application/pdf' })
            };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        savePreReview(applicationId) {
            return new Promise((resolve) => releases.set(applicationId, () => {
                releases.delete(applicationId);
                unscannedSaved = true;
                resolve({});
            }));
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    await waitUntil(() => releases.size === 1, 'the unscanned row waits at its save while the batch runs');
    assert.deepEqual([...releases.keys()], ['app-002']);
    root.querySelector('tr[data-application-id="app-001"] [data-action="toggle-pre-review-card"]').click();
    root.querySelector('.staff-pre-review-popover-preview[data-document-code="passport"]').click();
    await waitUntil(() => root.querySelector('#staff-document-preview .staff-preview-pdf-page')?.dataset.renderedPageNumber === '1',
        'the preview page is drawn before the batch completes');
    const previewCanvas = root.querySelector('#staff-document-preview .staff-preview-pdf-page');
    assert.ok(previewCanvas.width > 0 && previewCanvas.height > 0, 'the drawn page has a real size');
    assert.equal(readStatus(), 'Ön kontrol: 1 / 2', 'the batch bar is on screen behind the preview');

    // The visible row finishes while the preview is open, and the run then ends.
    releases.get('app-002')();
    await waitUntil(() => readStatus() === 'Ön kontrol: 2 / 2 · Temiz: 1 · Uyarı: 0 · Riskli: 0',
        'the visible completion updates the status line in place');
    await new Promise((resolve) => setTimeout(resolve, 20));

    assert.equal(root.querySelector('#staff-document-preview .staff-preview-pdf-page'), previewCanvas,
        'the same drawn canvas stays in the preview panel');
    assert.equal(previewCanvas.dataset.renderedPageNumber, '1');
    assert.ok(previewCanvas.width > 0 && previewCanvas.height > 0, 'the preview page was not blanked');

    // Closing the preview re-renders the queue, so the finished row shows its new badge.
    root.querySelector('[data-action="close-document-preview"]').click();
    assert.equal(root.querySelector('#staff-document-preview'), null);
    assert.ok(root.querySelector('tr[data-application-id="app-002"] .pre-review-badge-clean'),
        'closing the preview shows the badge the run finished');
});

test('a second tab does not start a duplicate batch run while another tab holds the pre-review Web Lock', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    document.defaultView.pdfjsLib = createPdfJsMock({});
    // Another tab of this browser already holds the batch lock: a non-blocking request is answered with null.
    const lockRequests = [];
    Object.defineProperty(document.defaultView.navigator, 'locks', {
        configurable: true,
        value: {
            request(name, options, callback) {
                lockRequests.push([name, options]);
                return Promise.resolve(callback(null));
            }
        }
    });
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const queueItems = [
        { ...baseApplication, id: 'app-001', student_number: 'STU-001' },
        { ...baseApplication, id: 'app-002', student_number: 'STU-002' }
    ];
    const fetchedIds = [];
    const saved = [];
    const api = {
        async queryApplications() { return createQueuePayload(queueItems.map((item) => ({ ...item }))); },
        async getApplication(applicationId) {
            fetchedIds.push(applicationId);
            return { application: { ...baseApplication, id: applicationId }, documents: [] };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) { saved.push([applicationId, payload]); return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    await waitUntil(() => lockRequests.length === 1, 'the queue asks for the batch lock once it loads');
    // Give a would-be run time to start; it must not fetch, save or draw a bar.
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(lockRequests, [['itu-staff-pre-review-batch', { ifAvailable: true }]]);
    assert.deepEqual(fetchedIds, []);
    assert.deepEqual(saved, []);
    assert.equal(root.querySelector('.staff-batch-pre-review'), null);
});

test('a tab that is granted the pre-review Web Lock runs the batch and holds the lock until the run ends', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    document.defaultView.pdfjsLib = createPdfJsMock({});
    const lockRequests = [];
    let holding = false;
    Object.defineProperty(document.defaultView.navigator, 'locks', {
        configurable: true,
        value: {
            request(name, options, callback) {
                lockRequests.push([name, options]);
                holding = true;
                return Promise.resolve(callback({ name })).finally(() => { holding = false; });
            }
        }
    });
    const baseApplication = {
        passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
        application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
        updated_at: '2026-09-30T10:00:00.000Z'
    };
    const queueItems = [{ ...baseApplication, id: 'app-001', student_number: 'STU-001' }];
    const saved = [];
    let heldDuringRun = null;
    const api = {
        async queryApplications() { return createQueuePayload(queueItems.map((item) => ({ ...item }))); },
        async getApplication(applicationId) {
            heldDuringRun = holding;
            return { application: { ...baseApplication, id: applicationId }, documents: [] };
        },
        async createArchiveManifest() { return { files: [] }; },
        async readArchiveFile() { return new Response(new Uint8Array(0)); },
        async savePreReview(applicationId, payload) { saved.push([applicationId, payload.overall_level]); return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api, { batchPreReviewItemDelayMs: 0 });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();

    await waitUntil(() => root.querySelector('.staff-batch-pre-review-status')?.textContent.startsWith('Toplu ön kontrol tamamlandı'),
        'the granted tab finishes its run');
    assert.deepEqual(lockRequests, [['itu-staff-pre-review-batch', { ifAvailable: true }]]);
    assert.equal(heldDuringRun, true, 'the lock is held while the run reads applications');
    assert.deepEqual(saved, [['app-001', 'clean']]);
});

test('runApplicationPreReview sets detectedKind only when confident (text layer and OCR) and skips uncertain guesses', async () => {
    const { input: mismatchTextInput } = createRunnerInput({
        codes: ['passport'],
        fixtures: {
            passport: {
                pages: [{ text: 'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ İstanbul Topkapı Üniversitesi 2026-2027 Aktif' }]
            }
        }
    });
    const textMismatch = await runApplicationPreReview({ ...mismatchTextInput, maxOcrPages: 0 });
    assert.equal(textMismatch.overall_level, 'warning');
    assert.deepEqual(textMismatch.by_code.passport.flags.map((flag) => flag.code), ['wrong_document_slot']);

    const { input: uncertainInput } = createRunnerInput({
        codes: ['passport'],
        fixtures: {
            passport: {
                pages: [{ text: 'Bu sayfada yeterli uzunlukta fakat belirsiz bir metin yer almaktadır.' }]
            }
        }
    });
    const uncertain = await runApplicationPreReview({ ...uncertainInput, maxOcrPages: 0 });
    assert.equal(uncertain.overall_level, 'clean');
    assert.deepEqual(uncertain.by_code.passport, { level: 'clean', flags: [] });

    const { input: ocrMismatchInput } = createRunnerInput({
        codes: ['student_certificate'],
        fixtures: { student_certificate: { pages: [{ text: '' }] } },
        ocrFetch: async () => 'İNTERNET VERGİ DAİRESİ ÖDEME ALINDISI 9207-İKM.TEZDEF.B dijital.gib.gov.tr'
    });
    const ocrMismatch = await runApplicationPreReview(ocrMismatchInput);
    assert.equal(ocrMismatch.overall_level, 'high_risk');
    assert.ok(ocrMismatch.by_code.student_certificate.flags.some((flag) => flag.code === 'wrong_document_slot'));

    const { input: hostResidenceInput } = createRunnerInput({
        codes: ['host_residence_certificate'],
        fixtures: {
            host_residence_certificate: {
                pages: [{ text: 'NÜFUS VE VATANDAŞLIK İŞLERİ GENEL MÜDÜRLÜĞÜ YERLEŞİM YERİ VE DİĞER ADRES BELGESİ e-Devlet Kapısı turkiye.gov.tr' }]
            }
        }
    });
    const hostResidence = await runApplicationPreReview({ ...hostResidenceInput, maxOcrPages: 0 });
    assert.equal(hostResidence.overall_level, 'clean');
    assert.deepEqual(hostResidence.by_code.host_residence_certificate, { level: 'clean', flags: [] });
});
