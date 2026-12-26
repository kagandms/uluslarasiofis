import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { renderStudentDocumentRequirements } from '../src/public/applicationWizard.js';
import { createDocumentCard, readUploadCardMessages } from '../src/public/documentUploadCard.js';
import { initializeResubmissionUpload } from '../src/public/resubmissionUpload.js';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES } from '../src/public/i18n/messages.js';

test('wizard still renders document cards with title, description, badge, status, preview, and delete', () => {
    const dom = new JSDOM('<!doctype html><html lang="tr" dir="ltr"><body><div id="root"></div></body></html>');
    const { document } = dom.window;
    const root = document.querySelector('#root');

    const requirement = {
        code: 'passport',
        label_key: 'documentPassport',
        description_key: 'documentPassportHelp',
        required: true,
        accepted_media_types: ['application/pdf'],
        max_byte_size: 5 * 1024 * 1024,
        filename: 'passport.pdf',
        upload_status: 'finalized',
        scan_status: 'pending'
    };

    renderStudentDocumentRequirements(root, [requirement]);
    const readonlyCard = root.querySelector('.application-document-card');
    assert.ok(readonlyCard);
    assert.equal(readonlyCard.tagName, 'ARTICLE');
    assert.equal(readonlyCard.dataset.documentCode, 'passport');
    assert.equal(readonlyCard.querySelector('h3').textContent, PUBLIC_MESSAGES.tr.documentPassport);
    assert.equal(readonlyCard.querySelector('p').textContent, SESSION3_MESSAGES.tr.documentPassportHelp);
    assert.equal(readonlyCard.querySelector('.requirement-badge.is-required').textContent, PUBLIC_MESSAGES.tr.required);
    assert.equal(readonlyCard.querySelector('.document-preview-link').getAttribute('href'), '/api/public/applications/current/documents/passport/preview');
    assert.equal(readonlyCard.querySelector('.application-upload-control'), null);

    const editableCard = createDocumentCard(document, requirement, {
        uploads: {},
        deleting: {}
    }, { allowUpload: true });
    assert.ok(editableCard.querySelector('.application-upload-control button[data-action="document-compose"]'));
    assert.ok(editableCard.querySelector('button[data-action="document-delete"]'));
    dom.window.close();
});

test('eligible resubmission card reuses shared upload card structure without duplicating fields', () => {
    const dom = new JSDOM('<!doctype html><html lang="tr" dir="ltr"><body><ul><li></li></ul></body></html>');
    const { document } = dom.window;
    const card = document.querySelector('li');

    initializeResubmissionUpload(card, {
        code: 'passport',
        label_key: 'documentPassport',
        description_key: 'documentPassportHelp',
        required: true,
        status: 'resubmission_required',
        filename: 'old-passport.pdf',
        student_message: 'Lütfen net fotoğraf yükleyin.',
        accepted_media_types: ['application/pdf'],
        max_byte_size: 5 * 1024 * 1024
    }, {});

    assert.equal(card.tagName, 'LI');
    assert.ok(card.classList.contains('tracking-document-card'));
    assert.ok(card.classList.contains('application-document-card'));
    assert.equal(card.querySelectorAll('h3').length, 1);
    assert.equal(card.querySelectorAll('.requirement-badge').length, 1);
    assert.equal(card.querySelectorAll('.document-upload-status').length, 1);
    assert.equal(card.querySelectorAll('.application-document-filename').length, 1);
    assert.equal(card.querySelectorAll('.document-preview-link').length, 1);
    assert.equal(card.querySelector('.tracking-document-message').textContent, 'Lütfen net fotoğraf yükleyin.');
    assert.ok(card.querySelector('.application-upload-control button[data-action="document-compose"]'));
    assert.equal(card.querySelector('button[data-action="document-delete"]'), null);
    dom.window.close();
});

function createFormReupload(locale = 'tr', overrides = {}) {
    const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body><ul><li></li></ul></body></html>`);
    const { document } = dom.window;
    const card = document.querySelector('li');
    const calls = { intents: [], completed: 0, composer: null };
    initializeResubmissionUpload(card, {
        code: 'residence_application_form', label_key: 'documentResidenceApplicationForm',
        description_key: 'documentResidenceApplicationFormHelp', required: true, status: 'resubmission_required',
        accepted_media_types: ['application/pdf', 'image/jpeg'], max_byte_size: 1024
    }, {
        createResubmissionUploadIntent: async (code, file) => {
            calls.intents.push(file.name);
            return { upload: { intent_id: 'intent-form' } };
        },
        finalizeResubmissionUpload: async () => ({ document: { scan_status: 'pending' } })
    }, {
        putStudentDocumentDirect: async () => {},
        onComplete: async () => { calls.completed += 1; },
        openPdfMergerModal: (options) => { calls.composer = options; },
        loadPdfJs: async () => ({
            getDocument: ({ data }) => ({
                promise: Promise.resolve({
                    numPages: data[0],
                    getPage: async () => ({ getTextContent: async () => ({ items: [] }), cleanup() {} }),
                    destroy: async () => {}
                }),
                destroy: async () => {}
            })
        }),
        ...overrides
    });
    const settle = async () => { for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
    // The fake PDF.js reads the page count from the first byte.
    const choose = async (pages, name) => {
        const input = card.querySelector('input[type="file"]');
        Object.defineProperty(input, 'files', { value: [new File([new Uint8Array([pages])], name, { type: 'application/pdf' })] });
        input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        await settle();
    };
    return { dom, card, calls, choose, settle };
}

test('an incomplete re-uploaded form is held with its warning until the student decides', async () => {
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        const { dom, card, calls, choose, settle } = createFormReupload(locale);
        await choose(2, 'iki.pdf');
        const messages = readUploadCardMessages(dom.window.document);
        assert.deepEqual(calls.intents, [], 'nothing is sent before the choice');
        assert.equal(card.querySelector('.document-upload-notice').textContent, messages.residenceFormPagesMissing);
        assert.equal(card.querySelector('.document-upload-status').textContent, messages.checkedDocumentNotSent);
        assert.equal(card.querySelector('.application-upload-control button').textContent, messages.residenceFormChooseAnother);
        const sendAnyway = card.querySelector('[data-action="document-upload-anyway"]');
        assert.equal(sendAnyway.textContent, messages.residenceFormUploadAnyway);

        sendAnyway.click();
        await settle();
        assert.deepEqual(calls.intents, ['iki.pdf']);
        assert.equal(calls.completed, 1);
        assert.equal(card.querySelector('.document-upload-notice'), null);
        dom.window.close();
    }
});

test('choosing a complete form after the warning sends only the new file', async () => {
    const { dom, card, calls, choose } = createFormReupload();
    await choose(2, 'iki.pdf');
    await choose(4, 'dort.pdf');
    assert.deepEqual(calls.intents, ['dort.pdf']);
    assert.equal(calls.completed, 1);
    assert.equal(card.querySelector('[data-action="document-upload-anyway"]'), null);
    dom.window.close();
});

test('a form that cannot be read is sent without a question', async () => {
    const { dom, calls, choose } = createFormReupload('tr', { loadPdfJs: async () => { throw new Error('offline'); } });
    await choose(2, 'okunamaz.pdf');
    assert.deepEqual(calls.intents, ['okunamaz.pdf']);
    dom.window.close();
});

test('a failed send after "upload anyway" is retried without asking again', async () => {
    let attempts = 0;
    const { dom, card, calls, choose, settle } = createFormReupload('tr', {
        putStudentDocumentDirect: async () => { attempts += 1; if (attempts === 1) throw new Error('down'); }
    });
    await choose(2, 'iki.pdf');
    card.querySelector('[data-action="document-upload-anyway"]').click();
    await settle();
    card.querySelector('[data-action="document-retry"]').click();
    await settle();
    assert.equal(calls.intents.length, 2);
    assert.equal(calls.completed, 1);
    dom.window.close();
});

test('the page composer reports a held form instead of a finished upload', async () => {
    const { dom, card, calls, settle } = createFormReupload();
    card.querySelector('[data-action="document-compose"]').click();
    await settle();
    assert.equal(await calls.composer.onSave(new Uint8Array([2])), 'awaiting_form_choice');
    assert.deepEqual(calls.intents, []);
    assert.ok(card.querySelector('[data-action="document-upload-anyway"]'));
    assert.equal(await calls.composer.onSave(new Uint8Array([4])), undefined);
    assert.equal(calls.completed, 1);
    dom.window.close();
});
