import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { calculateDocumentReadiness, initializeApplicationWizard } from '../src/public/applicationWizard.js';
import { SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import { RESIDENCE_FORM_PREFILL_MESSAGES } from '../src/public/i18n/residence-form-prefill-messages.js';
import { inspectResidenceFormFile } from '../src/public/residenceFormDocument.js';
import { readResidenceForm } from '../src/public/residenceFormReader.js';
import { FORM_RECEIVED_MESSAGES } from '../src/public/residenceFormUpload.js';
import {
    createPasswordProtectedPdf,
    createScannedPdf,
    createSyntheticOtherPdf,
    createSyntheticResidenceForm,
    mergePdfs,
    SYNTHETIC_FINGERPRINT_CODE
} from './helpers/syntheticResidenceForm.js';
import { waitFor } from './helpers/wait-for.js';

const TR = RESIDENCE_FORM_PREFILL_MESSAGES.tr;
const FORM_CODE = 'residence_application_form';
const DRAFT_KEY = 'portal_draft_contact_fields';
const OWN_NUMBER = '20260001';
const OWN_PASSPORT = 'N1234567';
const NOTICE = {
    available: true, version: 'v1', content_by_locale: Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [locale, `Notice ${locale}`]))
};
const loadPdfJs = async () => ({ OPS: pdfjsLib.OPS, getDocument: (options) => pdfjsLib.getDocument({ ...options, verbosity: 0 }) });
// 8x8 grey picture; synthetic.
const TINY_JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALAB/9k=', 'base64'));

const pdfFile = (bytes, name = 'form.pdf') => new File([bytes], name, { type: 'application/pdf' });
const photoFile = (name = 'sayfa.jpg') => new File([TINY_JPEG], name, { type: 'image/jpeg' });
const formFile = async (options, name) => pdfFile(await createSyntheticResidenceForm(options), name);

async function readLabels(file) {
    return (await inspectResidenceFormFile(file, { loadPdfJs })).descriptors.map(({ label }) => label);
}

function createRequirement(code, isUploaded = false) {
    return {
        code, required: true, label_key: code === FORM_CODE ? 'documentResidenceApplicationForm' : 'documentPassport',
        description_key: 'documentPassportHelp', accepted_media_types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'],
        max_byte_size: 10 * 1024 * 1024, cleanup_status: null,
        ...(isUploaded
            ? { filename: `${code}.pdf`, upload_status: 'finalized', revision_number: 1, revision_status: 'submitted', scan_status: 'pending' }
            : { filename: null, upload_status: null, revision_number: null, revision_status: null, scan_status: null })
    };
}

/** The server as the wizard sees it. `stored` is the residence form it holds. */
function createServer({ application = null, stored = null } = {}) {
    const server = {
        application, stored, uploads: [], drafts: [], downloads: 0, submits: 0, acceptedAcknowledgements: 0,
        form: createRequirement(FORM_CODE, Boolean(stored)), passport: createRequirement('passport', true)
    };
    /** The office PCs. Without `scanPages` they are off, so photos are only taken. */
    server.reads = [];
    server.scanPages = null;
    server.answerRead = async (address, { method }) => {
        const path = address.slice('/api/public/residence-form-reads'.length);
        server.reads.push(`${method} ${path}`);
        if (!server.scanPages) return Response.json({ error: { code: 'FORM_READ_UNAVAILABLE' } }, { status: 503 });
        if (path === '') return Response.json({ read: { id: 'r1', estimated_page_seconds: 9, estimated_wait_seconds: server.readWaitSeconds ?? 0 } }, { status: 201 });
        const page = server.scanPages[path.split('/pages/')[1]];
        await server.beforePage?.(path);
        return page ? Response.json({ page }) : Response.json({}, { status: method === 'DELETE' ? 200 : 503 });
    };
    const read = () => structuredClone(server.application);
    server.api = {
        async readApplicationPrivacyNotice() { return NOTICE; },
        async readCurrentApplication() {
            if (!server.application) throw Object.assign(new Error('No session.'), { code: 'APPLICATION_SESSION_REQUIRED' });
            return read();
        },
        async createApplicationDraft(fields) {
            server.drafts.push(fields);
            server.application = {
                id: 'draft-1', status: 'draft', lock_version: 1, final_document_policy: 1, student_number: fields.student_number,
                application_type: fields.application_type, student_email: fields.email, student_phone: fields.phone,
                contact_acknowledgement: { current_version: 'c1', accepted_current: false },
                declaration: { current_version: 'd1', content_key: 'studentInformationAcknowledgement', accepted_current: false }
            };
            return read();
        },
        async updateCurrentApplication(fields) { Object.assign(server.application, fields); return read(); },
        async acceptCurrentContactAcknowledgement() {
            server.acceptedAcknowledgements += 1;
            server.application.contact_acknowledgement.accepted_current = true;
            return read();
        },
        async acceptCurrentApplicationDeclaration() { server.application.declaration.accepted_current = true; return read(); },
        async submitCurrentApplication() { server.submits += 1; server.application.status = 'submitted'; return read(); },
        async readCurrentStudentDocumentRequirements() { return { requirements: structuredClone([server.form, server.passport]) }; },
        async createStudentDocumentUploadIntent(code, file) { server.pending = file; return { upload: { intent_id: `intent-${code}` } }; },
        async putStudentDocumentDirect() {},
        async finalizeStudentDocumentUpload() {
            const revision = (server.form.revision_number || 0) + 1;
            server.uploads.push(server.pending);
            server.stored = server.pending;
            server.form = { ...createRequirement(FORM_CODE, true), revision_number: revision };
        },
        async deleteStudentDocument() { server.stored = null; server.form = createRequirement(FORM_CODE); }
    };
    return server;
}

function createStorage() {
    const values = new Map();
    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
}

function installPhotoCanvas(context, window) {
    const original = globalThis.createImageBitmap;
    globalThis.createImageBitmap = async () => ({ width: 3024, height: 4032, close() {} });
    context.after(() => { globalThis.createImageBitmap = original; });
    window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, drawImage() {} });
    window.HTMLCanvasElement.prototype.toBlob = (callback) => callback(new Blob([TINY_JPEG], { type: 'image/jpeg' }));
}

/** Opens the application page. Pass the storage of another page to open the same browser again. */
async function openPage(context, server, { storage = createStorage(), url = 'https://portal.test/basvuru/', isReload = false, ...options } = {}) {
    const dom = new JSDOM('<!doctype html><html lang="tr"><body><section></section></body></html>', { url });
    context.after(() => dom.window.close());
    const { window } = dom;
    const { document } = window;
    Object.defineProperty(window, 'localStorage', { value: storage });
    window.performance.getEntriesByType = () => [{ type: isReload ? 'reload' : 'navigate' }];
    window.URL.createObjectURL = () => 'blob:test';
    window.URL.revokeObjectURL = () => {};
    installPhotoCanvas(context, window);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (address, init) => {
        if (address.startsWith('/api/public/residence-form-reads')) return server.answerRead(address, init);
        assert.equal(address, `/api/public/applications/current/documents/${FORM_CODE}/preview`);
        assert.equal(init.credentials, 'same-origin');
        server.downloads += 1;
        if (server.beforeDownload) await server.beforeDownload();
        return new Response(await server.stored.arrayBuffer(), { headers: { 'Content-Type': server.stored.type } });
    };
    context.after(() => { globalThis.fetch = originalFetch; });

    const root = document.querySelector('section');
    const composers = [];
    const state = await initializeApplicationWizard(root, server.api, {
        loadPdfJs, residenceFormIntake: { minimumWaitMs: 0 }, openPdfMergerModal: (modal) => composers.push(modal),
        startNewApplication: new URL(url).searchParams.get('new') === '1', ...options
    });
    const page = { window, document, root, state, storage, composers };
    page.find = (selector) => root.querySelector(selector);
    page.field = (name) => root.querySelector(name === 'student_phone' ? '[data-phone-visible]' : `[name="${name}"]`);
    page.badge = (name) => root.querySelector(`[data-prefill-field="${name}"]`)?.dataset.state;
    page.type = (name, value) => {
        const input = page.field(name);
        input.value = value;
        input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    };
    page.check = (selector) => {
        const input = root.querySelector(selector);
        input.checked = true;
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    page.click = (action) => root.querySelector(`[data-action="${action}"]`).click();
    page.choose = (input, files) => {
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
    };
    page.submit = () => page.find('#application-step-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    page.isContinueOpen = () => !page.find('#application-step-form button[type="submit"]').disabled;
    page.formCard = () => page.find(`[data-document-code="${FORM_CODE}"]`);
    page.pagesText = () => page.formCard().querySelector('.residence-pages')?.textContent ?? '';
    page.uploadPdf = async (file) => {
        page.choose(page.find('[data-intake-input="pdf"]'), [file]);
        await waitFor('step 1 after the read', () => page.find('#application-step-form'));
    };
    page.uploadPhotos = async (count) => {
        page.choose(page.find('[data-intake-input="gallery"]'), Array.from({ length: count }, (_, index) => photoFile(`${index}.jpg`)));
        page.click('finish-photos');
        await waitFor('step 1 after the photos', () => page.find('#application-step-form'));
    };
    page.goToDocuments = async () => {
        page.check('[name="contact_acknowledgement_accepted"]');
        page.submit();
        await waitFor('step 2', () => page.find('[name="address_evidence_type"]'));
        if (page.field('fingerprint_status').checked === false) page.check('#fingerprint-status-registered');
        if (!page.find('#field-fingerprint-code').value) page.type('fingerprint_code', 'ELLE123');
        page.check('#address-evidence-own_home');
        page.submit();
        await waitFor('step 3', () => page.find('.application-document-card'));
    };
    page.waitForUpload = (count) => waitFor(`upload ${count}`, () => server.uploads.length === count
        && state.uploads[FORM_CODE]?.state === 'complete');
    return page;
}

function createCompleteApplication(overrides = {}) {
    return {
        id: 'draft-9', status: 'draft', lock_version: 1, final_document_policy: 1, application_type: 'initial', address_evidence_type: 'own_home',
        student_number: '20260001', first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N1', nationality: 'Kazakistan',
        date_of_birth: '2000-01-01', student_email: 'aylin@example.com', student_phone: '+905000000004', is_under_18: 0,
        fingerprint_status: 'registered', fingerprint_code: 'KOD1', contact_acknowledgement: { current_version: 'c1', accepted_current: true },
        declaration: { current_version: 'd1', content_key: 'studentInformationAcknowledgement', accepted_current: false }, ...overrides
    };
}

test('a new application starts with the form upload and cannot pass it', async (context) => {
    const page = await openPage(context, createServer());

    assert.ok(page.find('.residence-intake'));
    assert.equal(page.find('#application-step-form'), null);
    assert.equal(page.root.querySelectorAll('.application-progress li').length, 4);
    assert.equal(page.find('[aria-current="step"]').textContent, 'Kimlik ve iletişim');
    assert.equal(page.find('[data-action="back"]'), null);
    assert.equal(page.find('.residence-intake').compareDocumentPosition(page.find('.application-privacy-notice')) & 4, 4);

    page.click('toggle-chooser');
    page.document.documentElement.lang = 'en';
    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    assert.equal(page.root.querySelectorAll('.residence-intake').length, 1);
    assert.equal(page.find('.residence-intake-title').textContent, RESIDENCE_FORM_PREFILL_MESSAGES.en.title);
    assert.equal(page.find('#residence-intake-options').hidden, false);
});

test('a complete PDF fills all nine details and its document uploads itself once', async (context) => {
    const server = createServer();
    const page = await openPage(context, server, { url: 'https://portal.test/basvuru/?new=1' });
    const file = await formFile();
    await page.uploadPdf(file);

    assert.equal(page.find('.residence-prefill-summary').textContent, TR.summaryAll.replace('{total}', '9'));
    assert.match(page.find('.residence-prefill-name').textContent, /AYLİN ÖRNEK/u);
    const values = Object.fromEntries(['first_name', 'last_name', 'passport_number', 'nationality', 'date_of_birth', 'application_type']
        .map((name) => [name, page.field(name).value]));
    assert.deepEqual(values, {
        first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N12345678', nationality: 'Kazakistan', date_of_birth: '15.03.2004', application_type: 'initial'
    });
    assert.match(page.find('[name="student_phone"]').value, /^\+90/u);
    assert.equal(page.find('[name="phone_country"]').value, 'TR');
    assert.equal(page.find('[name="is_under_18"]').value, 'false');
    assert.equal(page.badge('passport_number'), 'form');
    assert.equal(page.document.activeElement, page.find('.residence-prefill-summary'));

    page.type('last_name', 'ÖRNEKK');
    assert.equal(page.badge('last_name'), 'edited');
    page.type('last_name', 'ÖRNEK');
    assert.equal(page.badge('last_name'), 'form');

    // The confirmation is the student's own: without it nothing is sent.
    assert.equal(page.field('contact_acknowledgement_accepted').checked, false);
    assert.equal(page.isContinueOpen(), true);
    page.submit();
    assert.match(page.find('[data-prefill-missing]').textContent, new RegExp(TR.acknowledgementName, 'u'));
    assert.equal(server.drafts.length, 0);

    page.check('[name="contact_acknowledgement_accepted"]');
    assert.equal(page.find('[data-prefill-missing]'), null);
    page.submit();
    await waitFor('step 2', () => page.find('[name="address_evidence_type"]'));
    assert.equal(server.drafts.length, 1);
    assert.equal(page.window.location.search, '');
    assert.equal(server.application.residence_application_date, '2026-12-20');
    assert.equal(server.application.fingerprint_status, 'registered');

    const code = page.find('#field-fingerprint-code');
    assert.equal(code.value, SYNTHETIC_FINGERPRINT_CODE);
    assert.equal(page.find('.residence-prefill-badge').textContent, TR.badgeFromForm);
    assert.ok(page.find('.residence-code-help'));
    page.type('fingerprint_code', 'GI3401PC000000000');
    assert.equal(page.find('.residence-prefill-badge').textContent, TR.badgeEdited);

    page.check('#address-evidence-own_home');
    page.submit();
    await page.waitForUpload(1);
    assert.equal(server.uploads[0], file);
    assert.match(page.pagesText(), /4\/4/u);
    assert.equal(page.isContinueOpen(), true);

    page.click('previous');
    page.submit();
    await waitFor('step 3 again', () => page.find('.application-document-card'));
    assert.equal(server.uploads.length, 1);
    assert.equal(server.downloads, 0);
});

test('typed details stay and the form only suggests its own', async (context) => {
    const storage = createStorage();
    // A draft of the previous version of the page: it does not know about the form.
    storage.setItem(DRAFT_KEY, JSON.stringify({ first_name: 'AYLIN', nationality: 'Kazakhstan', phone_country: 'TR', contact_acknowledgement_accepted: true }));
    const page = await openPage(context, createServer(), { storage });
    assert.ok(page.find('.residence-intake'));
    await page.uploadPdf(await formFile());

    assert.equal(page.field('first_name').value, 'AYLIN');
    assert.equal(page.badge('first_name'), 'typed');
    assert.equal(page.field('nationality').value, 'Kazakhstan');
    assert.equal(page.badge('nationality'), 'form');
    assert.equal(page.field('contact_acknowledgement_accepted').checked, false);
    assert.equal(page.root.querySelectorAll('.residence-prefill-suggestion').length, 1);
    page.click('use-form-value');
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.badge('first_name'), 'form');
    assert.equal(page.document.activeElement, page.field('first_name'));
    assert.equal(page.find('.residence-prefill-suggestion'), null);
});

test('a missing detail comes first and gets no badge once it is typed', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ values: { passportNumber: '', applicationType: 'Yeni Başvuru' } }));

    assert.equal(page.find('[data-prefill-group="missing"]').querySelectorAll('[data-prefill-field]').length, 2);
    assert.equal(page.document.activeElement, page.field('passport_number'));
    assert.equal(page.field('application_type').value, '');
    page.check('[name="contact_acknowledgement_accepted"]');
    page.submit();
    assert.match(page.find('[data-prefill-missing]').textContent, /Pasaport/u);
    assert.equal(server.drafts.length, 0);
    page.type('passport_number', 'N7');
    assert.equal(page.badge('passport_number'), 'typed');
    assert.ok(page.find('[data-prefill-group="missing"] [name="passport_number"]'));
    page.type('application_type', 'renewal');
    page.submit();
    await waitFor('step 2', () => page.find('[name="address_evidence_type"]'));
    assert.equal(server.drafts[0].application_type, 'renewal');
});

test('all three application types are read, can be changed, and the suggestion names the right one', async (context) => {
    for (const [text, type, label] of [['İlk Başvuru', 'initial', 'İlk başvuru'], ['Uzatma Başvurusu', 'renewal', 'Uzatma / yenileme'], ['Geçiş Başvurusu', 'transition', 'Geçiş başvurusu']]) {
        const server = createServer();
        const page = await openPage(context, server);
        await page.uploadPdf(await formFile({ values: { applicationType: text } }));
        assert.equal(page.field('application_type').value, type);
        assert.equal(page.badge('application_type'), 'form');
        const other = type === 'initial' ? 'renewal' : 'initial';
        page.type('application_type', other);
        assert.equal(page.badge('application_type'), 'edited');
        page.click('residence-form-restart');
        await page.uploadPdf(await formFile({ values: { applicationType: text } }));
        assert.equal(page.field('application_type').value, other, 'the choice of the student stays');
        assert.equal(page.find('[data-prefill-field="application_type"] .residence-prefill-suggestion strong').textContent, label);
        page.check('[name="contact_acknowledgement_accepted"]');
        page.submit();
        await waitFor('step 2', () => page.find('[name="fingerprint_status"]'));
        assert.equal(server.drafts[0].application_type, other);
    }
});

test('a second form replaces only what the first one gave', async (context) => {
    const page = await openPage(context, createServer());
    await page.uploadPdf(await formFile());
    page.type('last_name', 'DÜZELTİLDİ');

    page.click('residence-form-restart');
    assert.equal(page.document.activeElement, page.find('.residence-intake-title'));
    page.click('back');
    assert.equal(page.field('last_name').value, 'DÜZELTİLDİ');
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.document.activeElement.dataset.action, 'residence-form-restart');

    page.click('residence-form-restart');
    await page.uploadPdf(await formFile({ values: { firstName: 'DENİZ', surname: 'BAŞKA', passportNumber: '' }, printedCode: false }));
    assert.equal(page.field('first_name').value, 'DENİZ');
    assert.equal(page.field('passport_number').value, '');
    assert.equal(page.field('last_name').value, 'DÜZELTİLDİ');
    assert.match(page.find('.residence-prefill-suggestion').textContent, /BAŞKA/u);
    // The code of the first form belongs to somebody else's paper now.
    assert.equal(page.state.formValues.fingerprint_code, '');
    assert.notEqual(page.state.formValues.fingerprint_status, 'not_registered');
});

test('the chosen form can be shown, and its window never outlives the step', async (context) => {
    const page = await openPage(context, createServer());
    await page.uploadPdf(await formFile());
    page.click('residence-form-show');
    assert.ok(page.document.querySelector('.residence-form-preview[open]'));
    page.document.documentElement.lang = 'ar';
    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    assert.equal(page.document.querySelector('.residence-form-preview'), null);
    assert.equal(page.field('first_name').value, 'AYLİN');
    page.click('residence-form-show');
    page.click('residence-form-restart');
    assert.equal(page.document.querySelector('.residence-form-preview'), null);
    assert.ok(page.find('[data-action="back"]'));
});

test('the step and the upload screen replace each other softly, a language change does not', async (context) => {
    const page = await openPage(context, createServer());
    const isAnimated = () => page.find('.application-wizard').matches('.is-soft[data-animate="true"]');
    const changeLanguage = () => page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    changeLanguage();
    assert.equal(isAnimated(), false);
    await page.uploadPdf(await formFile());
    assert.equal(isAnimated(), true, 'Topi to the details');
    changeLanguage();
    assert.equal(isAnimated(), false);
    page.click('residence-form-restart');
    assert.equal(isAnimated(), true, 'details to the upload');
    changeLanguage();
    page.click('back');
    assert.equal(isAnimated(), true, 'back to the details');
});

test('a cancelled read leaves nothing behind', async (context) => {
    const page = await openPage(context, createServer());
    page.choose(page.find('[data-intake-input="pdf"]'), [await formFile()]);
    page.click('cancel');
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.ok(page.find('[data-action="toggle-chooser"]'));
    assert.equal(page.state.residenceForm, null);
    assert.equal(page.storage.getItem(DRAFT_KEY), null);
});

test('after a reload the details and badges are back without the upload screen', async (context) => {
    const server = createServer();
    const first = await openPage(context, server);
    await first.uploadPdf(await formFile());
    first.type('last_name', 'DÜZELTİLDİ');

    const page = await openPage(context, server, { storage: first.storage, isReload: true });
    assert.equal(page.find('.residence-intake'), null);
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.field('date_of_birth').value, '15.03.2004');
    assert.equal(page.badge('first_name'), 'form');
    assert.equal(page.badge('last_name'), 'edited');
    assert.equal(page.find('[data-action="residence-form-show"]'), null);
    assert.ok(page.find('[data-action="residence-form-restart"]'));
    assert.equal(page.state.formValues.fingerprint_code, SYNTHETIC_FINGERPRINT_CODE);
    assert.equal(page.state.formValues.residence_application_date, '2026-12-20');

    // The file is gone, so the documents step asks for it.
    await page.goToDocuments();
    assert.equal(page.isContinueOpen(), false);
    assert.equal(server.uploads.length, 0);
});

test('?new=1 keeps the details on a reload and is blank on a visit', async (context) => {
    const server = createServer({ application: { status: 'submitted' } });
    const url = 'https://portal.test/basvuru/?new=1';
    const first = await openPage(context, server, { url });
    await first.uploadPdf(await formFile());

    const reloaded = await openPage(context, server, { url, storage: first.storage, isReload: true });
    assert.equal(reloaded.field('first_name').value, 'AYLİN');
    const withoutParameter = await openPage(context, server, { storage: first.storage, isReload: true });
    assert.equal(withoutParameter.field('first_name').value, 'AYLİN');

    const visit = await openPage(context, server, { url, storage: first.storage });
    assert.ok(visit.find('.residence-intake'));
    assert.equal(first.storage.getItem(DRAFT_KEY), null);
});

test('a damaged local draft never stops the page', async (context) => {
    for (const stored of ['[1]', '"x"', '{', JSON.stringify({ first_name: 5, residence_form: { source: 'other' } }), JSON.stringify({ residence_form: { source: 'pdf', values: 7, applied: 'x' } })]) {
        const storage = createStorage();
        storage.setItem(DRAFT_KEY, stored);
        const page = await openPage(context, createServer(), { storage });
        assert.ok(page.find('.residence-intake') || page.find('[data-prefill-panel]'), stored);
    }
});

test('wrong, encrypted and damaged files are refused with their reason', async (context) => {
    const page = await openPage(context, createServer());
    const cases = [
        [pdfFile(await createSyntheticOtherPdf('passport')), TR.errorNotForm],
        [pdfFile(await createPasswordProtectedPdf()), TR.errorEncrypted],
        [pdfFile('not a pdf'), TR.errorCorrupt]
    ];
    for (const [file, message] of cases) {
        page.choose(page.find('[data-intake-input="pdf"]'), [file]);
        await waitFor(message, () => page.find('.residence-intake-error')?.textContent === message);
        assert.equal(page.find('#application-step-form'), null);
    }
});

test('the read reports the work it does and never refuses a file it is not sure about', async (context) => {
    const server = createServer();
    const { document } = await openPage(context, server);
    const stages = [];
    const { status } = await readResidenceForm(await formFile(), { loadPdfJs, onProgress: (stage) => stages.push(stage) });
    assert.deepEqual({ status, stages }, { status: 'filled', stages: ['opening', 'reading', 'writing'] });
    assert.equal(server.reads.length, 0, 'a PDF with text never uses the office PCs');
    assert.equal((await readResidenceForm(pdfFile(await createScannedPdf(4)), { loadPdfJs, document })).status, 'unreadable');
    assert.deepEqual(server.reads, ['POST ']);
    assert.equal((await readResidenceForm(await formFile(), { loadPdfJs: async () => { throw new Error('offline'); } })).status, 'unreadable');

    const unknownText = await PDFDocument.create();
    const sheet = unknownText.addPage([595, 842]);
    for (let line = 0; line < 8; line += 1) sheet.drawText('lk mt zn bsv frm qw rty plk jhg fds zxc vbn mlk', { x: 40, y: 700 - line * 20, size: 9 });
    assert.equal((await readResidenceForm(pdfFile(await unknownText.save()), { loadPdfJs, document })).status, 'unreadable');
});

test('two pages are enough to start, but the documents step waits for all four', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ pages: [1, 2] }));
    await page.goToDocuments();
    await page.waitForUpload(1);

    assert.match(page.pagesText(), /2\/4 sayfa: 3\. ve 4\. sayfayı ekleyin/u);
    assert.equal(page.find('.document-upload-notice'), null);
    assert.equal(page.isContinueOpen(), false);
    assert.match(page.find('[data-document-readiness] li').textContent, /2\/4 sayfa/u);
    page.submit();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(page.state.step, 2);

    page.click('form-add-pages');
    await waitFor('the composer', () => page.composers.length === 1);
    assert.match(page.composers[0].contextLabel, /3\. ve 4\. sayfayı/u);
    await page.composers[0].onSave(await createSyntheticResidenceForm({ pages: [4, 3] }));
    assert.equal(server.uploads.length, 2);
    assert.deepEqual(await readLabels(server.uploads[1]), [1, 2, 3, 4]);
    assert.match(page.pagesText(), /4\/4/u);
    assert.equal(page.isContinueOpen(), true);
    assert.equal(server.downloads, 0);
});

test('only the missing pages in the normal upload button complete the form; anything else replaces it', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ pages: [1, 2] }));
    await page.goToDocuments();
    await page.waitForUpload(1);

    const input = () => page.formCard().querySelector('input[type="file"]');
    page.choose(input(), [await formFile({ pages: [3] })]);
    await page.waitForUpload(2);
    assert.deepEqual(await readLabels(server.uploads[1]), [1, 2, 3]);

    page.choose(input(), [await formFile({ pages: [3, 1, 2, 2, 4] })]);
    await page.waitForUpload(3);
    assert.deepEqual(await readLabels(server.uploads[2]), [1, 2, 3, 4]);
    assert.match(page.pagesText(), new RegExp(TR.noticeReordered.slice(0, 20), 'u'));
    assert.match(page.pagesText(), new RegExp(TR.noticeDuplicates.slice(0, 20), 'u'));

    page.choose(input(), [pdfFile(await createSyntheticOtherPdf('passport'))]);
    await waitFor('the refusal', () => page.pagesText().includes(TR.errorNotForm));
    assert.equal(server.uploads.length, 3);
});

function readStatusLine(page) {
    const line = page.formCard().querySelector('.document-upload-status');
    return { text: line.textContent, tone: line.dataset.status };
}

function assertAsksForCode(page) {
    assert.ok(page.pagesText().includes(TR.codePageNeeded), page.pagesText());
    assert.equal(page.isContinueOpen(), false);
    assert.deepEqual(readStatusLine(page), { text: FORM_RECEIVED_MESSAGES.tr.incomplete, tone: 'pending' });
}

test('a form without a printed code is uploaded and waits for the photo of page 1, also after a reload', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ printedCode: false }));
    assert.equal(page.state.formValues.fingerprint_status, undefined);
    await page.goToDocuments();
    await page.waitForUpload(1);
    assertAsksForCode(page);
    const isPrimary = (action) => page.formCard().querySelector(`[data-action="${action}"]`).classList.contains('application-button-primary');
    assert.equal(isPrimary('form-add-code-page'), true);
    assert.equal(isPrimary('document-compose'), false, 'the button for the whole form steps back');

    server.application.wizard_step = 2;
    const reloaded = await openPage(context, server, { isReload: true });
    assert.deepEqual(readStatusLine(reloaded), { text: FORM_RECEIVED_MESSAGES.tr.checking, tone: 'pending' });
    await waitFor('the page check', () => reloaded.find('[data-action="form-add-code-page"]'));
    assertAsksForCode(reloaded);

    reloaded.click('form-add-code-page');
    reloaded.choose(reloaded.document.querySelector('[data-form-code-page]'), [await formFile({ printedCode: false, pages: [1] })]);
    await reloaded.waitForUpload(2);
    assertAsksForCode(reloaded);

    reloaded.click('form-add-code-page');
    reloaded.choose(reloaded.document.querySelector('[data-form-code-page]'), [photoFile()]);
    await reloaded.waitForUpload(3);
    assert.deepEqual(await readLabels(server.uploads[2]), [null, 2, 3, 4]);
    assert.match(reloaded.pagesText(), /4\/4/u);
    assert.equal(readStatusLine(reloaded).tone, 'success');
    assert.equal(reloaded.isContinueOpen(), true);
});

test('every way into the document box asks for the code', async (context) => {
    const codeless = await formFile({ printedCode: false });
    const routes = {
        input: (page) => page.choose(page.formCard().querySelector('input[type="file"]'), [codeless]),
        composer: async (page) => {
            page.formCard().querySelector('[data-action="document-compose"]').click();
            await waitFor('the composer', () => page.composers.length === 1);
            await page.composers[0].onSave(await codeless.arrayBuffer());
        },
        drop: async (page) => {
            const event = new page.window.Event('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'dataTransfer', { value: { files: [codeless] } });
            page.find('.bulk-drop-zone').dispatchEvent(event);
            const confirm = () => page.find('.bulk-drop [data-action="confirm-assignments"]');
            await waitFor('the recognised file', () => page.find('.bulk-drop-select')?.value === FORM_CODE && !confirm().disabled);
            confirm().click();
        }
    };
    for (const [name, choose] of Object.entries(routes)) {
        const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }) });
        const page = await openPage(context, server);
        await choose(page);
        await page.waitForUpload(1);
        assertAsksForCode(page);
        assert.equal(server.uploads.length, 1, name);
    }
});

test('missing pages and the missing code are added one after the other', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ printedCode: false, pages: [1, 2] }));
    await page.goToDocuments();
    await page.waitForUpload(1);
    assert.ok(page.pagesText().includes(TR.codePageNeededIncomplete));
    page.click('form-add-pages');
    await waitFor('the composer', () => page.composers.length === 1);
    await page.composers[0].onSave(await createSyntheticResidenceForm({ pages: [3, 4] }));
    assertAsksForCode(page);
    // One page in the normal upload button is the awaited page 1, not a new form.
    page.choose(page.formCard().querySelector('input[type="file"]'), [photoFile()]);
    await page.waitForUpload(3);
    assert.deepEqual(await readLabels(server.uploads[2]), [null, 2, 3, 4]);
    assert.equal(page.isContinueOpen(), true);
});

test('a scan of the whole form replaces the one without a code', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ printedCode: false }));
    await page.goToDocuments();
    await page.waitForUpload(1);
    const scan = pdfFile(await createScannedPdf(4));
    page.choose(page.formCard().querySelector('input[type="file"]'), [scan]);
    await page.waitForUpload(2);
    assert.equal(server.uploads[1], scan);
    assert.equal(page.isContinueOpen(), true);
});

test('a hidden save status is not shown by its own display rule', () => {
    const css = readFileSync(new URL('../src/public/public.css', import.meta.url), 'utf8');
    assert.match(css, /\[data-save-status\]\[hidden\] \{ display: none; \}/u);
});

test('photos: one is one page, three do not pass and a fourth completes them', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPhotos(3);
    assert.equal(page.find('.residence-prefill-summary').textContent, TR.manualInfoPhoto);
    const details = {
        student_number: '20260001', first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N1', nationality: 'Kazakistan',
        date_of_birth: '15.03.2004', student_email: 'aylin@example.com', student_phone: '05000000004', application_type: 'initial'
    };
    Object.entries(details).forEach(([name, value]) => page.type(name, value));
    await page.goToDocuments();
    await page.waitForUpload(1);
    assert.match(page.pagesText(), /3\/4 sayfa: 4\. sayfayı ekleyin/u);
    assert.equal(page.isContinueOpen(), false);

    page.click('form-add-pages');
    await waitFor('the composer', () => page.composers.length === 1);
    await page.composers[0].onSave(await createScannedPdf(1));
    assert.equal((await PDFDocument.load(await server.uploads[1].arrayBuffer())).getPageCount(), 4);
    assert.equal(page.isContinueOpen(), true);
});

const SCAN_PAGES = {
    1: {
        is_form: true, code_is_handwritten: true, fields: {
            first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N12345678', nationality_code: 'KZ', date_of_birth: '2004-03-15',
            application_type: 'initial', residence_application_date: '2026-12-20', fingerprint_code: SYNTHETIC_FINGERPRINT_CODE,
            student_number: null, student_email: null, student_phone: null
        }
    },
    2: { is_form: true, code_is_handwritten: false, fields: { first_name: null, student_number: '27012345678', student_email: 'aylin@example.com', student_phone: null } }
};

test('photos are read on the office PC and fill step 1 like a PDF, with a request to compare the numbers', async (context) => {
    const logs = [];
    for (const method of ['log', 'info', 'warn', 'error']) context.mock.method(console, method, (...values) => logs.push(values.map(String).join(' ')));
    const server = createServer();
    server.scanPages = SCAN_PAGES;
    const page = await openPage(context, server);
    const bubbles = [];
    server.beforePage = async () => {
        await waitFor('the page in the bubble', () => /okuyorum/u.test(page.find('.residence-intake-bubble').textContent));
        bubbles.push([page.find('.residence-intake-bubble').textContent, page.find('.residence-intake-estimate').textContent]);
    };
    await page.uploadPhotos(4);

    // Page 1 was answered at once, so the rest is expected to be quick too.
    assert.deepEqual(bubbles, [[1, 20], [2, 3]].map(([number, seconds]) => [
        TR.bubbleReadingPage.replace('{page}', number), TR.estimateSeconds.replace('{seconds}', seconds)]));
    assert.deepEqual(server.reads, ['POST ', 'POST /r1/pages/1', 'POST /r1/pages/2']);
    assert.equal(page.find('.residence-prefill-summary').textContent,
        TR.summarySome.replace('{total}', 9).replace('{filled}', 8).replace('{missing}', 1));
    assert.equal(page.field('nationality').value, 'Kazakistan');
    assert.equal(page.document.activeElement, page.field('student_phone'));
    const compared = () => [...page.root.querySelectorAll('.residence-prefill-compare')].map((mark) => mark.closest('[data-prefill-field]').dataset.prefillField);
    assert.deepEqual(compared().sort(), ['first_name', 'last_name', 'passport_number', 'student_email', 'student_number']);
    const hint = (name) => page.find(`[data-prefill-field="${name}"] .residence-prefill-compare`).textContent;
    assert.equal(hint('first_name'), TR.badgeDottedI, 'AYLİN may have lost or gained the dot');
    assert.equal(hint('last_name'), TR.badgeCompare, 'ÖRNEK has no such letter');
    page.type('passport_number', 'N12345679');
    assert.equal(compared().includes('passport_number'), false, 'a corrected value was compared');
    assert.equal(compared().length, 4);
    page.type('passport_number', 'N12345678');
    assert.equal(compared().length, 5);

    const reloaded = await openPage(context, server, { storage: page.storage, isReload: true });
    assert.equal(reloaded.field('passport_number').value, 'N12345678');
    assert.equal(reloaded.root.querySelectorAll('.residence-prefill-compare').length, 5);

    page.type('student_phone', '05000000004');
    await page.goToDocuments();
    assert.equal(server.application.fingerprint_code, SYNTHETIC_FINGERPRINT_CODE);
    page.click('previous');
    assert.ok(page.find('[data-prefill-panel]') === null && page.find('#field-fingerprint-code'));
    assert.match(page.find('.residence-prefill-compare').textContent, /karşılaştırın/u);
    await page.waitForUpload(1);
    assert.equal((await PDFDocument.load(await server.uploads[0].arrayBuffer())).getPageCount(), 4);
    assert.doesNotMatch(logs.join('\n'), /AYLİN|N12345678|27012345678|GI3401/u);
});

test('dot-certain names from cell check show the normal compare badge across reload, while old drafts keep the I/İ warning', async (context) => {
    const server = createServer();
    server.scanPages = {
        1: {
            is_form: true,
            code_is_handwritten: false,
            fields: {
                first_name: null,
                last_name: 'İREM',
                passport_number: 'N12345678',
                nationality_code: 'KZ',
                date_of_birth: '2004-03-15',
                application_type: 'initial',
                residence_application_date: '2026-12-20',
                fingerprint_code: SYNTHETIC_FINGERPRINT_CODE
            },
            cells: {
                anchors: [[100, 120, 420, 170], [100, 260, 420, 310], [1200, 120, 1550, 170]],
                items: [{ field: 'first_name', text: 'AYLIN', quad: [[340, 800], [886, 800], [886, 848], [340, 848]] }]
            }
        },
        2: { is_form: true, code_is_handwritten: false, fields: { student_number: '27012345678', student_email: 'aylin@example.com' } }
    };

    const page = await openPage(context, server);
    // Draw synthetic grayscale anchors + 'AYLİN' cell when residenceFormCells inspects the canvas.
    const { CELL, FONT_SIZE, measureCharacter } = await import('../src/shared/residenceFormCells.js');
    const unit = FONT_SIZE / 1000;
    const ink = { A: [14, 654], I: [91, 188], L: [76, 537], N: [76, 646], Y: [14, 653] };
    page.window.HTMLCanvasElement.prototype.getContext = function getContext() {
        const canvas = this;
        return {
            fillStyle: '',
            fillRect() {},
            drawImage() {},
            getImageData(_x, _y, w, h) {
                const data = new Uint8ClampedArray(w * h * 4).fill(235);
                const paint = (px0, py0, px1, py1, val) => {
                    for (let y = Math.max(0, Math.round(py0)); y <= Math.min(h - 1, Math.round(py1)); y += 1) {
                        for (let x = Math.max(0, Math.round(px0)); x <= Math.min(w - 1, Math.round(px1)); x += 1) {
                            const i = (y * w + x) * 4;
                            data[i] = data[i + 1] = data[i + 2] = val;
                        }
                    }
                };
                if (canvas.width <= 480) {
                    // Scaled anchor positions for 1725x2300 sent dimensions -> ~360x480 preview.
                    const scale = canvas.width / 1725;
                    for (const [l, t, r, b] of server.scanPages[1].cells.anchors) {
                        for (let y = Math.floor(t * scale); y < Math.ceil(b * scale); y += 1) {
                            for (let x = Math.floor(l * scale); x < Math.ceil(r * scale); x += 2) paint(x, y, x, y, 40);
                        }
                    }
                } else {
                    // Cell crop for 'AYLİN' at original scale (3024/1725 = 1.753x sent).
                    const k = CELL.scale;
                    const cellW = CELL.width * k;
                    const scaleFromOrig = w / cellW;
                    const ox = (px) => px * scaleFromOrig;
                    const oy = (py) => py * (h / 170);
                    paint(ox(5.6 * k), 0, ox(8.0 * k), h - 1, 70);
                    paint(0, 0, w - 1, oy(1.2 * k), 70);
                    paint(0, oy(170 - 1.4 * k), w - 1, h - 1, 70);
                    const startX = 10 * k;
                    const baseY = Math.round(85 + 5.5 * k);
                    let cursor = startX - ink.A[0] * unit * k;
                    for (const ch of 'AYLİN') {
                        const adv = measureCharacter(ch) * k;
                        const [lB, rB] = ink[ch.normalize('NFD')[0]];
                        const gx0 = cursor + lB * unit * k;
                        const gx1 = cursor + rB * unit * k;
                        const yTop = baseY - 10.6 * k;
                        if (ch === 'İ') {
                            paint(ox(gx0), oy(yTop), ox(gx1), oy(baseY), 70);
                            paint(ox(gx0), oy(baseY - 12.9 * k), ox(gx1), oy(baseY - 11.4 * k), 70);
                        } else {
                            paint(ox(gx0), oy(yTop), ox(gx0 + 1.4 * k), oy(baseY), 70);
                            paint(ox(gx1 - 1.4 * k), oy(yTop), ox(gx1), oy(baseY), 70);
                            paint(ox(gx0), oy(yTop), ox(gx1), oy(yTop + 1.4 * k), 70);
                            paint(ox(gx0), oy(baseY - 1.4 * k), ox(gx1), oy(baseY), 70);
                        }
                        cursor += adv;
                    }
                }
                return { data };
            }
        };
    };

    await page.uploadPhotos(4);
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.find('[data-prefill-field="first_name"] .residence-prefill-compare').textContent, TR.badgeCompare);
    assert.equal(page.find('[data-prefill-field="last_name"] .residence-prefill-compare').textContent, TR.badgeDottedI);

    // Reloading preserves dotCertain for first_name and keeps dotted-i for last_name.
    const reloaded = await openPage(context, server, { storage: page.storage, isReload: true });
    assert.equal(reloaded.find('[data-prefill-field="first_name"] .residence-prefill-compare').textContent, TR.badgeCompare);
    assert.equal(reloaded.find('[data-prefill-field="last_name"] .residence-prefill-compare').textContent, TR.badgeDottedI);

    // Old drafts without dotCertain (or with invalid dotCertain) fall back to today's dotted-i warning.
    for (const badDotCertain of [undefined, 'bad', ['passport_number']]) {
        const legacyStorage = createStorage();
        legacyStorage.setItem(DRAFT_KEY, JSON.stringify({
            first_name: 'AYLİN',
            last_name: 'ÖRNEK',
            residence_form: {
                source: 'photo',
                values: { first_name: 'AYLİN', last_name: 'ÖRNEK' },
                applied: ['first_name', 'last_name'],
                ...(badDotCertain !== undefined ? { dotCertain: badDotCertain } : {})
            }
        }));
        const legacyPage = await openPage(context, server, { storage: legacyStorage, isReload: true });
        assert.equal(legacyPage.find('[data-prefill-field="first_name"] .residence-prefill-compare').textContent, TR.badgeDottedI);
    }
});

test('a scanned PDF is read like photos; Topi keeps the place in the queue', async (context) => {
    const server = createServer();
    server.scanPages = SCAN_PAGES;
    server.readWaitSeconds = 8;
    const page = await openPage(context, server);
    page.window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, drawImage() {} });
    const loadScan = async () => ({
        getDocument: () => ({
            promise: Promise.resolve({
                numPages: 4,
                getPage: async () => ({
                    view: [0, 0, 595, 842], getTextContent: async () => ({ items: [] }),
                    getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }), render: () => ({ promise: Promise.resolve() })
                })
            })
        })
    });
    page.state.cachedPdfJsLoader = loadScan;
    let queue = null;
    server.beforePage = async () => {
        queue ??= [page.find('.residence-intake-bubble').textContent, Boolean(page.find('svg.is-sleepy'))];
    };
    // The view took its loader when it was opened, so the language change hands it the new one.
    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    await page.uploadPdf(pdfFile(await createScannedPdf(4)));
    assert.deepEqual(queue, [TR.bubbleQueue, true]);
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.find('[data-prefill-panel]').dataset.prefillPanel, 'photo');
});

test('cancelling a photo read frees the place and nothing of it arrives', async (context) => {
    const server = createServer();
    server.scanPages = SCAN_PAGES;
    let release;
    server.beforePage = (path) => (path.endsWith('/1') ? new Promise((resolve) => { release = resolve; }) : null);
    const page = await openPage(context, server);
    page.choose(page.find('[data-intake-input="gallery"]'), [photoFile('1.jpg'), photoFile('2.jpg')]);
    page.click('finish-photos');
    await waitFor('page 1', () => release);
    page.click('cancel');
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(server.reads, ['POST ', 'POST /r1/pages/1', 'DELETE /r1']);
    assert.ok(page.find('[data-action="toggle-chooser"]'));
    assert.equal(page.state.residenceForm, null);
});

test('photos that cannot be read: a clear word and the way to write the details', async (context) => {
    const server = createServer();
    server.scanPages = {};
    const page = await openPage(context, server);
    page.choose(page.find('[data-intake-input="gallery"]'), [photoFile('1.jpg'), photoFile('2.jpg')]);
    page.click('finish-photos');
    await waitFor('the way on', () => page.find('[data-action="write"]'));
    assert.equal(page.find('.residence-intake-bubble').textContent, TR.bubblePhotoUnreadable);
    page.click('write');
    assert.equal(page.find('.residence-prefill-summary').textContent, TR.manualInfoPhoto);
    assert.equal(page.find('[data-prefill-group]'), null);
});

test('changing the type later keeps the questions, the saved answers and the documents right', async (context) => {
    const transition = {
        transition_foreign_id: '99123456789', transition_card_serial: 'A12', transition_card_number: '345'
    };
    const server = createServer();
    const { updateCurrentApplication } = server.api;
    // The real server forgets the card answers of any other type.
    server.api.updateCurrentApplication = async (fields) => {
        await updateCurrentApplication(fields);
        if (server.application.application_type !== 'transition') {
            Object.assign(server.application, {
                transition_foreign_id: '', transition_card_serial: '', transition_card_number: '',
                transition_contact_preference: null, transition_change_province: null
            });
        }
        return structuredClone(server.application);
    };
    server.api.readCurrentStudentDocumentRequirements = async () => ({
        requirements: structuredClone([server.form, server.application.application_type === 'initial' ? server.passport : createRequirement('residence_card', true)])
    });
    const page = await openPage(context, server);
    await page.uploadPdf(await formFile({ values: { applicationType: 'Geçiş Başvurusu' } }));
    page.check('[name="contact_acknowledgement_accepted"]');
    page.submit();
    await waitFor('step 2', () => page.state.step === 1);

    const answerTransition = () => {
        Object.entries(transition).forEach(([name, value]) => page.type(name, value));
        page.check('[name="transition_change_province"][value="no"]');
        page.check('[name="transition_contact_preference"][value="email"]');
        page.check('#address-evidence-own_home');
    };
    const goOn = async (step) => {
        page.submit();
        await waitFor(`step ${step + 1}`, () => page.state.step === step && !page.state.isAdvancing);
    };
    const changeType = async (type) => {
        while (page.state.step > 0) page.click('previous');
        page.type('application_type', type);
        await goOn(1);
        assert.equal(server.application.application_type, type);
    };
    const codes = () => page.state.requirements.map(({ code }) => code);

    answerTransition();
    await goOn(2);
    assert.deepEqual(codes(), [FORM_CODE, 'residence_card']);
    for (const type of ['initial', 'renewal']) {
        await changeType(type);
        assert.equal(page.find('[name="transition_foreign_id"]'), null);
        await goOn(2);
        assert.deepEqual(codes(), [FORM_CODE, type === 'initial' ? 'passport' : 'residence_card']);
        assert.equal(server.application.transition_foreign_id, '');
    }
    await changeType('transition');
    assert.equal(page.field('transition_foreign_id').value, '');
    answerTransition();
    await goOn(2);
    assert.deepEqual(Object.fromEntries(Object.keys(transition).map((name) => [name, server.application[name]])), transition,
        'the same answers are sent again');
    assert.equal(server.application.transition_contact_preference, 'email');

    // A wrong choice taken back at once: the page still knows the answers, so the server must get them again.
    while (page.state.step > 0) page.click('previous');
    page.type('application_type', 'initial');
    await waitFor('the wrong type', () => server.application.application_type === 'initial');
    page.type('application_type', 'transition');
    await goOn(1);
    assert.deepEqual(Object.fromEntries(Object.keys(transition).map((name) => [name, page.field(name).value])), transition);
    await goOn(2);
    assert.equal(server.application.transition_foreign_id, '99123456789');
});

test('from a merged PDF only the form pages are taken', async (context) => {
    const server = createServer();
    const page = await openPage(context, server);
    await page.uploadPdf(pdfFile(await mergePdfs([await createSyntheticOtherPdf('passport'), await createSyntheticResidenceForm()])));
    await page.goToDocuments();
    await page.waitForUpload(1);
    assert.deepEqual(await readLabels(server.uploads[0]), [1, 2, 3, 4]);
    assert.match(page.pagesText(), new RegExp(TR.noticeOtherPages.slice(0, 30), 'u'));
});

test('a resumed draft never sees the upload screen and its stored form is checked once', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile({ pages: [1, 2] }) });
    const page = await openPage(context, server);
    assert.equal(page.find('.residence-intake'), null);
    assert.match(page.pagesText(), new RegExp(TR.pagesChecking.slice(0, 15), 'u'));
    assert.equal(page.isContinueOpen(), false);
    await waitFor('the page check', () => page.pagesText().includes('2/4'));

    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    page.click('form-add-pages');
    await waitFor('the composer', () => page.composers.length === 1);
    await page.composers[0].onSave(await createSyntheticResidenceForm({ pages: [3, 4] }));
    assert.deepEqual(await readLabels(server.uploads[0]), [1, 2, 3, 4]);
    assert.equal(server.downloads, 1);
    assert.equal(page.isContinueOpen(), true);
});

test('a failed check can be repeated and a late answer for a deleted form is ignored', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile({ pages: [1, 2] }) });
    server.beforeDownload = async () => { throw new Error('offline'); };
    const page = await openPage(context, server);
    await waitFor('the failure', () => page.find('[data-action="form-pages-retry"]'));
    assert.equal(page.isContinueOpen(), false);

    let release;
    server.beforeDownload = () => new Promise((resolve) => { release = resolve; });
    const lateFile = server.stored;
    page.click('form-pages-retry');
    await waitFor('the second download', () => release);
    page.formCard().querySelector('[data-action="document-delete"]').click();
    await waitFor('the delete', () => !page.formCard().querySelector('[data-action="document-delete"]'));
    server.stored = lateFile;
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(page.pagesText(), '');
});

test('after one failed retry the student goes on, until the pages can be counted', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile({ pages: [1, 2] }) });
    server.beforeDownload = async () => { throw new Error('offline'); };
    const page = await openPage(context, server);
    await waitFor('the first failure', () => page.pagesText().includes(TR.pagesCheckFailed));
    assert.equal(page.isContinueOpen(), false);
    assert.deepEqual(readStatusLine(page), { text: FORM_RECEIVED_MESSAGES.tr.checking, tone: 'pending' });

    page.click('form-pages-retry');
    await waitFor('the second failure', () => page.pagesText().includes(TR.pagesUnchecked));
    assert.equal(page.isContinueOpen(), true);
    assert.equal(page.find('.residence-pages [role="alert"]'), null);

    server.beforeDownload = null;
    page.click('form-pages-retry');
    await waitFor('the count', () => page.pagesText().includes('2/4'));
    assert.equal(page.isContinueOpen(), false);
});

test('a complete PDF still goes through where pages cannot be put together', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile({ printedCode: false }) });
    const page = await openPage(context, server);
    await waitFor('the page check', () => page.find('[data-action="form-add-code-page"]'));
    page.window.HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
    const input = () => page.formCard().querySelector('input[type="file"]');
    page.choose(input(), [photoFile()]);
    await waitFor('the build failure', () => page.state.uploads[FORM_CODE]?.state === 'failed_upload');
    assert.equal(page.isContinueOpen(), false);
    page.choose(input(), [pdfFile(await createScannedPdf(4))]);
    await page.waitForUpload(1);
    assert.equal(page.isContinueOpen(), true);
});

test('the review step repeats a failed check by itself and never keeps the student', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 3 }), stored: await formFile() });
    server.beforeDownload = async () => { throw new Error('offline'); };
    const page = await openPage(context, server);
    page.check('[name="declaration_accepted"]');
    const button = () => page.find('[data-action="submit-application"]');
    assert.equal(button().disabled, true);
    await waitFor('the end of both tries', () => server.downloads === 2 && !button().disabled);
    button().click();
    await waitFor('the submission', () => server.submits === 1);
});

test('the review step names the missing code', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 3 }), stored: await formFile({ printedCode: false }) });
    const page = await openPage(context, server);
    page.check('[name="declaration_accepted"]');
    await waitFor('the page check', () => page.find('.review-readiness-summary').textContent.includes(TR.codePageNeeded));
    assert.equal(page.find('[data-action="submit-application"]').disabled, true);
});

test('without PDF.js the stored pages are still counted', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile() });
    const page = await openPage(context, server, { loadPdfJs: async () => { throw new Error('unsupported'); } });
    await waitFor('the page count', () => page.pagesText().includes('4/4'));
    assert.equal(page.isContinueOpen(), true);
});

test('an approved form is not checked again', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 2 }), stored: await formFile({ pages: [1] }) });
    server.form.revision_status = 'approved';
    const page = await openPage(context, server);
    assert.equal(server.downloads, 0);
    assert.equal(page.isContinueOpen(), true);
});

test('an application with an incomplete form cannot be sent', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 3 }), stored: await formFile({ pages: [1, 2, 3] }) });
    const page = await openPage(context, server);
    page.check('[name="declaration_accepted"]');
    await waitFor('the page check', () => page.find('.review-readiness-summary')?.textContent.includes('3/4 sayfa'));
    const button = page.find('[data-action="submit-application"]');
    assert.equal(button.disabled, true);
    button.disabled = false;
    button.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(server.submits, 0);
});

test('a complete stored form can be sent', async (context) => {
    const server = createServer({ application: createCompleteApplication({ wizard_step: 3 }), stored: await formFile() });
    const page = await openPage(context, server);
    page.check('[name="declaration_accepted"]');
    await waitFor('the page check', () => page.find('[data-action="submit-application"]').disabled === false);
    page.click('submit-application');
    await waitFor('the submission', () => server.submits === 1);
});

test('going back to step 1 with a draft shows it as before, without the panel', async (context) => {
    const page = await openPage(context, createServer());
    await page.uploadPdf(await formFile());
    page.check('[name="contact_acknowledgement_accepted"]');
    page.submit();
    await waitFor('step 2', () => page.find('[name="address_evidence_type"]'));
    page.click('previous');
    assert.equal(page.find('[data-prefill-panel]'), null);
    assert.equal(page.field('first_name').value, 'AYLİN');
    page.type('first_name', '');
    assert.equal(page.isContinueOpen(), false);
});

test('blocked documents are optional for the readiness count', () => {
    const requirements = [createRequirement(FORM_CODE, true)];
    assert.equal(calculateDocumentReadiness(requirements).canContinue, true);
    assert.equal(calculateDocumentReadiness(requirements, {}, {}, { [FORM_CODE]: true }).canContinue, false);
});

// --- Another form for a saved draft ---------------------------------------------------------------------------------

/** A draft in its first step, with an uploaded form. Every save is recorded; `rejectSave` can refuse one. */
async function openSavedDraft(context, { application = {}, ...options } = {}) {
    const saved = { ...createCompleteApplication({ student_number: OWN_NUMBER, passport_number: OWN_PASSPORT, step: 0, ...application }) };
    const server = createServer({ application: saved, stored: await formFile() });
    server.patches = [];
    server.rejectSave = () => null;
    server.api.updateCurrentApplication = async ({ lock_version: version, ...fields }) => {
        server.patches.push(fields);
        if (version !== server.application.lock_version) throw Object.assign(new Error('Stale.'), { code: 'APPLICATION_UPDATE_CONFLICT', status: 409 });
        const code = server.rejectSave(fields);
        if (code) {
            // As the real server: the number is saved before the other values are looked at.
            if (code !== 'APPLICATION_ALREADY_ACTIVE' && fields.student_number) {
                server.application.student_number = fields.student_number;
                server.application.lock_version += 1;
            }
            throw Object.assign(new Error('Refused.'), { code, status: 409 });
        }
        Object.assign(server.application, fields, { lock_version: version + 1 });
        return structuredClone(server.application);
    };
    const page = await openPage(context, server, options);
    assert.equal(page.state.step, 0);
    return { page, server };
}

const otherForm = (values = {}, options = {}) => formFile({
    values: { studentNumber: OWN_NUMBER, passportNumber: OWN_PASSPORT, firstName: 'DENİZ', surname: 'YENİ', ...values }, ...options
}, 'yeni.pdf');

async function chooseOtherForm(page, file) {
    page.click('residence-form-restart');
    page.choose(page.find('[data-intake-input="pdf"]'), [file]);
}

const waitForPanel = (page) => waitFor('the values of the new form', () => page.find('[data-prefill-panel]'));

test('a saved draft takes another form, and nothing is sent before Continue', async (context) => {
    const { page, server } = await openSavedDraft(context);
    assert.equal(page.find('[data-action="residence-form-restart"]').textContent, TR.restartWithOther);
    await chooseOtherForm(page, await otherForm());
    await waitForPanel(page);

    assert.equal(page.field('first_name').value, 'DENİZ');
    assert.equal(page.badge('first_name'), 'form');
    assert.equal(page.badge('student_number'), 'typed', 'a value that stays the same has no mark');
    assert.equal(page.find('.residence-prefill-suggestion'), null);
    assert.equal(page.find('[data-save-status]').dataset.i18n, 'autosave_unsaved');
    page.type('last_name', 'ELLE');
    page.type('application_type', 'renewal');
    page.window.dispatchEvent(new page.window.Event('pagehide'));
    await page.state.autosave.flush();
    assert.deepEqual(server.patches, []);
    assert.equal(server.uploads.length, 0);
    assert.equal(page.storage.getItem(DRAFT_KEY), null, 'a saved draft leaves nothing for a new application');
    page.type('application_type', 'initial');

    page.submit();
    await waitFor('step 2', () => page.state.step === 1);
    assert.equal(server.application.first_name, 'DENİZ');
    assert.equal(server.application.last_name, 'ELLE');
    assert.equal(server.application.fingerprint_code, SYNTHETIC_FINGERPRINT_CODE);
    assert.equal(server.uploads.length, 0, 'the document is replaced in its own step');
    page.submit();
    await waitFor('the new document', () => server.uploads.length === 1 && page.state.uploads[FORM_CODE]?.state === 'complete');
    assert.equal(server.form.revision_number, 2);
    assert.equal(page.state.isFormFileOutdated, false);
});

test('a value that the new form does not have stays as saved, also after one more form', async (context) => {
    const { page, server } = await openSavedDraft(context);
    await chooseOtherForm(page, await otherForm());
    await waitForPanel(page);
    await chooseOtherForm(page, await otherForm({ firstName: '', surname: 'ÜÇÜNCÜ' }, { printedCode: false }));
    await waitFor('the third form', () => page.field('last_name')?.value === 'ÜÇÜNCÜ');
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.state.formValues.fingerprint_code, 'KOD1');
    assert.equal(page.state.formValues.fingerprint_status, 'registered');
    assert.deepEqual(server.patches, []);
});

test('going back, a cancel and a language change leave the draft as it was', async (context) => {
    const { page, server } = await openSavedDraft(context);
    page.click('residence-form-restart');
    page.click('back');
    assert.equal(page.document.activeElement.dataset.action, 'residence-form-restart');
    await chooseOtherForm(page, await otherForm());
    page.document.documentElement.lang = 'ar';
    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    assert.equal(page.find('.residence-intake').dir, 'rtl');
    page.click('back');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.equal(page.find('[data-prefill-panel]'), null);
    assert.deepEqual(server.patches, []);
});

test('a form of another student is only taken after a warning', async (context) => {
    const { page, server } = await openSavedDraft(context);
    const foreign = await otherForm({ studentNumber: '20269999', passportNumber: 'Z9999999' });
    await chooseOtherForm(page, foreign);
    await waitFor('the warning', () => page.find('[data-action="accept-form"]'));
    assert.equal(page.document.activeElement.textContent, TR.mismatchTitle);
    assert.deepEqual([...page.root.querySelectorAll('.residence-intake-differences li')].map((item) => item.textContent),
        [`Öğrenci numarası: ${OWN_NUMBER} ≠ 20269999`, `Pasaport numarası: ${OWN_PASSPORT} ≠ Z9999999`]);
    page.document.documentElement.lang = 'en';
    page.document.dispatchEvent(new page.window.Event('public:locale-changed'));
    assert.equal(page.find('.residence-intake-title').textContent, RESIDENCE_FORM_PREFILL_MESSAGES.en.mismatchTitle);
    page.click('back');
    assert.equal(page.field('student_number').value, OWN_NUMBER);
    assert.equal(page.find('[data-prefill-panel]'), null);

    await chooseOtherForm(page, foreign);
    await waitFor('the warning', () => page.find('[data-action="accept-form"]'));
    page.click('accept-form');
    await waitForPanel(page);
    assert.equal(page.field('student_number').value, '20269999');
    assert.equal(page.badge('student_number'), 'form');
    assert.deepEqual(server.patches, []);
});

for (const [code, key] of [['APPLICATION_ALREADY_ACTIVE', 'applicationAlreadyActive'], ['PASSPORT_IDENTITY_ALREADY_ACTIVE', 'passportIdentityAlreadyActive'],
    ['APPLICATION_TYPE_CHANGE_BLOCKED', 'applicationTypeChangeBlocked']]) {
    test(`${code}: the entries stay on the screen, the draft on the server stays the same and can be saved after a correction`, async (context) => {
        const { page, server } = await openSavedDraft(context);
        await chooseOtherForm(page, await otherForm({ studentNumber: '20269999' }));
        await waitFor('the warning', () => page.find('[data-action="accept-form"]'));
        page.click('accept-form');
        await waitForPanel(page);
        server.rejectSave = ({ first_name: name }) => (name ? code : null);
        page.submit();
        await waitFor('the message', () => page.find(`.application-wizard > [role="alert"][data-i18n="${key}"]`));
        assert.equal(page.state.step, 0);
        assert.equal(page.field('student_number').value, '20269999');
        assert.equal(page.field('first_name').value, 'DENİZ');
        assert.equal(server.application.student_number, OWN_NUMBER);
        assert.equal(server.application.first_name, 'AYLİN');
        const count = server.patches.length;
        page.window.dispatchEvent(new page.window.Event('online'));
        page.window.dispatchEvent(new page.window.Event('pagehide'));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(server.patches.length, count, 'refused values never go out by themselves');

        server.rejectSave = () => null;
        page.type('student_number', OWN_NUMBER);
        page.submit();
        await waitFor('step 2', () => page.state.step === 1);
        assert.equal(server.application.first_name, 'DENİZ');
        assert.equal(server.application.student_number, OWN_NUMBER);
    });
}

test('a draft that changed in another tab is not overwritten', async (context) => {
    const { page, server } = await openSavedDraft(context);
    await chooseOtherForm(page, await otherForm());
    await waitForPanel(page);
    Object.assign(server.application, { first_name: 'DİĞER SEKME', lock_version: 7 });
    page.submit();
    await waitFor('the message', () => page.find('[data-i18n="applicationUpdateConflict"]'));
    assert.equal(server.application.first_name, 'DİĞER SEKME');
    assert.equal(page.field('first_name').value, 'DENİZ');
    assert.equal(server.uploads.length, 0);
});

test('a failed upload keeps the old document, blocks the step and is still known after a reload', async (context) => {
    const { page, server } = await openSavedDraft(context);
    await chooseOtherForm(page, await otherForm());
    await waitForPanel(page);
    server.api.putStudentDocumentDirect = async () => { throw Object.assign(new Error('Offline.'), { code: 'UPLOAD_NETWORK_ERROR' }); };
    page.submit();
    await waitFor('step 2', () => page.state.step === 1);
    page.submit();
    await waitFor('the failure', () => page.state.uploads[FORM_CODE]?.state === 'failed_upload');
    assert.equal(server.form.revision_number, 1);
    assert.ok(page.formCard().querySelector('[data-action="document-retry"]'));
    assert.equal(page.isContinueOpen(), false);

    server.api.putStudentDocumentDirect = async () => {};
    server.application.step = 2;
    const reloaded = await openPage(context, server, { storage: page.storage, isReload: true });
    assert.equal(reloaded.state.step, 2);
    assert.equal(reloaded.state.uploads[FORM_CODE].errorKey, 'reselectFile');
    assert.equal(reloaded.isContinueOpen(), false);
    reloaded.choose(reloaded.formCard().querySelector('input[type="file"]'), [await otherForm()]);
    await reloaded.waitForUpload(1);
    await waitFor('the open step', () => reloaded.isContinueOpen());
    const again = await openPage(context, server, { storage: page.storage, isReload: true });
    assert.equal(again.state.uploads[FORM_CODE], undefined);
});

test('a form that cannot be read changes no value but still replaces the document', async (context) => {
    const { page, server } = await openSavedDraft(context);
    page.click('residence-form-restart');
    page.choose(page.find('[data-intake-input="gallery"]'), Array.from({ length: 4 }, (_, index) => photoFile(`${index}.jpg`)));
    page.click('finish-photos');
    await waitForPanel(page);
    assert.equal(page.find('.residence-prefill-summary').textContent, TR.manualInfoPhoto);
    assert.equal(page.field('first_name').value, 'AYLİN');
    assert.deepEqual(server.patches, []);
    page.submit();
    await waitFor('step 2', () => page.state.step === 1);
    assert.equal(page.state.isFormFileOutdated, true);
});
