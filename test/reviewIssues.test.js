import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { initializeApplicationWizard } from '../src/public/applicationWizard.js';
import { PILOT_UX_MESSAGES } from '../src/public/i18n/pilotUxMessages.js';
import { waitFor } from './helpers/wait-for.js';

const loadPdfJs = async () => ({ OPS: pdfjsLib.OPS, getDocument: (options) => pdfjsLib.getDocument({ ...options, verbosity: 0 }) });

function createRequirement(code, labelKey, isUploaded) {
    return {
        code, required: true, label_key: labelKey, description_key: 'documentPassportHelp', max_byte_size: 10 * 1024 * 1024,
        accepted_media_types: ['application/pdf', 'image/jpeg'], cleanup_status: null, filename: isUploaded ? `${code}.pdf` : null,
        upload_status: isUploaded ? 'finalized' : null, revision_number: isUploaded ? 1 : null,
        revision_status: isUploaded ? 'submitted' : null, scan_status: isUploaded ? 'pending' : null
    };
}

/** The last step of a draft. `insurancePages` is what the server holds; null means that it cannot be read. */
async function openReview(context, { application = {}, passport = true, insurancePages = 4 } = {}) {
    const dom = new JSDOM('<!doctype html><html lang="tr"><body><section></section></body></html>', { url: 'https://portal.test/basvuru/' });
    context.after(() => dom.window.close());
    const { document } = dom.window;
    const scrolls = [];
    dom.window.HTMLElement.prototype.scrollIntoView = function scrollIntoView() { scrolls.push(this); };
    const requirements = [createRequirement('passport', 'documentPassport', passport), createRequirement('health_insurance', 'documentHealthInsurance', true)];
    const downloads = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (address) => {
        downloads.push(address);
        if (insurancePages === null) return new Response('', { status: 404 });
        const pdf = await PDFDocument.create();
        for (let page = 0; page < insurancePages; page += 1) pdf.addPage([200, 300]);
        return new Response(await pdf.save(), { headers: { 'Content-Type': 'application/pdf' } });
    };
    context.after(() => { globalThis.fetch = original; });
    const root = document.querySelector('section');
    const state = await initializeApplicationWizard(root, {
        async readCurrentApplication() {
            return {
                id: 'draft-1', status: 'draft', wizard_step: 3, lock_version: 1, final_document_policy: 1, application_type: 'initial',
                address_evidence_type: 'own_home', student_number: '20260001', first_name: 'AYLİN', last_name: 'ÖRNEK', passport_number: 'N1',
                nationality: 'Kazakistan', date_of_birth: '2000-01-01', student_email: 'aylin@example.com', student_phone: '+905000000004',
                is_under_18: 0, fingerprint_status: 'registered', fingerprint_code: 'KOD1',
                contact_acknowledgement: { current_version: 'c1', accepted_current: true },
                declaration: { current_version: 'd1', content_key: 'studentInformationAcknowledgement', accepted_current: false }, ...application
            };
        },
        async readCurrentStudentDocumentRequirements() { return { requirements }; }
    }, { loadPdfJs });
    const find = (selector) => root.querySelector(selector);
    const issue = (text) => [...root.querySelectorAll('.review-readiness-link')].find((link) => link.textContent.includes(text));
    return { document, root, state, find, issue, scrolls, downloads, requirements };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

test('the declaration item names the box, goes to it and marks it', async (context) => {
    const page = await openReview(context);
    page.issue(PILOT_UX_MESSAGES.tr.reviewMissingDeclaration).click();
    const box = page.find('[name="declaration_accepted"]');
    assert.equal(page.state.step, 3);
    assert.equal(page.document.activeElement, box);
    assert.ok(box.closest('.declaration-label').classList.contains('needs-attention'));
    assert.equal(page.scrolls.at(-1), box.closest('.declaration-label'));
});

test('a field item opens its step at that field', async (context) => {
    for (const [application, text, step, name] of [
        [{ last_name: '' }, 'Soyad', 0, 'last_name'],
        [{ address_evidence_type: null }, 'Nerede kalıyorsunuz', 1, 'address_evidence_type'],
        [{ fingerprint_code: '' }, 'parmak izi', 1, 'fingerprint_code']
    ]) {
        const page = await openReview(context, { application });
        page.issue(text).click();
        assert.equal(page.state.step, step, name);
        assert.equal(page.document.activeElement.name, name);
        assert.ok(page.document.activeElement.closest('.needs-attention'), name);
    }
});

test('a document item says what is wrong and opens the documents at its card', async (context) => {
    const page = await openReview(context, { passport: false });
    const { documentIssueMissing, documentIssueFailed, documentIssueProcessing } = PILOT_UX_MESSAGES.tr;
    const readItem = () => page.root.querySelector('[data-target-document="passport"]').textContent;
    assert.ok(readItem().endsWith(` — ${documentIssueMissing}`));
    for (const [state, text] of [['failed_upload', documentIssueFailed], ['uploading', documentIssueProcessing]]) {
        page.state.uploads.passport = { state };
        page.find('[name="declaration_accepted"]').dispatchEvent(new page.document.defaultView.Event('input', { bubbles: true }));
        assert.ok(readItem().endsWith(` — ${text}`), state);
    }
    delete page.state.uploads.passport;
    page.root.querySelector('[data-target-document="passport"]').click();
    assert.equal(page.state.step, 2);
    const card = page.find('#document-passport');
    assert.equal(page.document.activeElement, card.querySelector('h3'));
    assert.equal(page.scrolls.at(-1), card);
    const link = page.find('[data-action="focus-document"]');
    assert.ok(link.textContent.endsWith(` — ${documentIssueMissing}`));
    page.scrolls.length = 0;
    assert.equal(link.dispatchEvent(new page.document.defaultView.MouseEvent('click', { bubbles: true, cancelable: true })), false);
    assert.deepEqual(page.scrolls, [card]);
});

test('a short insurance is a hint after a reload too, and does not stop the student', async (context) => {
    const page = await openReview(context, { insurancePages: 2 });
    await waitFor('the hint', () => page.find('.review-readiness-warning'));
    assert.equal(page.find('.review-readiness-warning').textContent, 'Sağlık sigortanız 4 sayfa değil: 2 sayfa yüklediniz. İlk 4 sayfayı tek dosyada yükleyin.');
    const box = page.find('[name="declaration_accepted"]');
    box.checked = true;
    box.dispatchEvent(new page.document.defaultView.Event('input', { bubbles: true }));
    assert.ok(page.find('.review-readiness-summary.is-warning-only .review-readiness-warning'));
    assert.equal(page.find('.review-readiness-summary h3'), null, 'nothing is missing');
    assert.equal(page.find('[data-action="submit-application"]').disabled, false);
    assert.equal(page.downloads.length, 1);
    page.find('.review-readiness-warning button').click();
    assert.equal(page.state.step, 2);
    assert.equal(page.document.activeElement.closest('.application-document-card').id, 'document-health_insurance');
});

test('four pages, or a file that cannot be read, need no hint', async (context) => {
    for (const insurancePages of [4, null]) {
        const page = await openReview(context, { insurancePages });
        await waitFor('the download', () => page.downloads.length === 1);
        await settle();
        assert.equal(page.find('.review-readiness-warning'), null);
    }
});
