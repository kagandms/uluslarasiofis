import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { createDocumentCard } from '../src/public/documentUploadCard.js';
import { PILOT_UX_MESSAGES } from '../src/public/i18n/pilotUxMessages.js';
import { attachUploadNotice, findUploadProblems } from '../src/public/residenceFormNotice.js';
import { checkResidenceForm, readResidenceFormDate } from '../src/shared/residenceFormCheck.js';
import { evaluateDocumentPreReview } from '../src/shared/documentPreReviewRules.js';

const NOW = new Date('2026-12-23T09:00:00Z');
// Order of the real form's text layer, with made-up values: passport dates come first, stay dates follow.
const formText = (date) => `Düzenleme Tarihi / Geçerlilik Tarihi 01.02.2020 / 01.02.2030 Veren Ülke / Makam X / X Date of Issue / Date of Validity Granting Country / Authority ${date} Lisans (4 yıl) Başvuru Türü (Type of Application) Kayıt Tarihi (Date of Registration) Taşınma Tarihi 05.05.2021`;

test('only the registration date is read from the form', () => {
    assert.equal(readResidenceFormDate(formText('20.12.2026')), '2026-12-20');
    assert.equal(readResidenceFormDate('Geçerlilik Tarihi 01.02.2020'), null);
    assert.equal(readResidenceFormDate(formText('31.02.2026')), null);
    assert.equal(readResidenceFormDate(''), null);
    assert.equal(readResidenceFormDate(undefined), null);
});

test('missing pages and the 30-day limit are reported; unreadable facts are not', () => {
    const check = (pageCount, date) => checkResidenceForm({ pageCount, text: date ? formText(date) : '' }, NOW);
    assert.deepEqual(check(2), ['residenceFormPagesMissing']);
    assert.deepEqual(check(4), []);
    assert.deepEqual(check(6, '20.12.2026'), []);
    assert.deepEqual(check(4, '29.11.2026'), [], '24 days');
    assert.deepEqual(check(4, '28.11.2026'), ['residenceFormNearDeadline'], '25 days');
    assert.deepEqual(check(4, '23.11.2026'), ['residenceFormNearDeadline'], '30 days');
    assert.deepEqual(check(4, '22.11.2026'), ['residenceFormExpired'], '31 days');
    assert.deepEqual(check(1, '22.11.2026'), ['residenceFormPagesMissing', 'residenceFormExpired']);
    assert.deepEqual(checkResidenceForm({ text: '' }, NOW), []);
    // 22:30 UTC is already the next day in Istanbul.
    assert.deepEqual(checkResidenceForm({ pageCount: 4, text: formText('23.11.2026') }, new Date('2026-12-23T22:30:00Z')), ['residenceFormExpired']);
});

const pdfJs = (pages, text) => async () => ({
    getDocument: () => ({
        promise: Promise.resolve({
            numPages: pages,
            getPage: async () => ({ getTextContent: async () => ({ items: [{ str: text }] }), cleanup() {} }),
            destroy: async () => {}
        }),
        destroy: async () => {}
    })
});

test('the notice is attached to the residence form only and a read failure stays silent', async () => {
    const file = new File([new Uint8Array([37, 80])], 'form.pdf', { type: 'application/pdf' });
    let redraws = 0;
    const run = async (code, options, chosen = file) => {
        const task = { file: chosen };
        await attachUploadNotice(code, task, () => { redraws += 1; }, { now: NOW, ...options });
        return task.noticeKeys;
    };
    assert.deepEqual(await run('residence_application_form', { loadPdfJs: pdfJs(2, formText('01.11.2026')) }), ['residenceFormPagesMissing', 'residenceFormExpired']);
    assert.equal(redraws, 1);
    assert.deepEqual(await run('residence_application_form', { loadPdfJs: pdfJs(4, formText('20.12.2026')) }), []);
    assert.deepEqual(await run('residence_application_form', { loadPdfJs: async () => { throw new Error('offline'); } }), []);
    assert.equal(await run('passport', { loadPdfJs: pdfJs(1, '') }), undefined);
    assert.deepEqual(await run('residence_application_form', {}, new File(['x'], 'a.jpg', { type: 'image/jpeg' })), ['residenceFormPagesMissing']);
    assert.equal(redraws, 2);
});

test('the card shows the notice in every language without blocking the upload', (context) => {
    const requirement = {
        code: 'residence_application_form', required: true, label_key: 'documentResidenceApplicationForm',
        accepted_media_types: ['application/pdf'], max_byte_size: 1024, upload_status: 'finalized', filename: 'form.pdf'
    };
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body></body></html>`);
        context.after(() => dom.window.close());
        const state = { uploads: { [requirement.code]: { state: 'complete', noticeKeys: ['residenceFormPagesMissing', 'residenceFormExpired'] } }, deleting: {} };
        const card = createDocumentCard(dom.window.document, requirement, state, { allowUpload: true });
        const notices = [...card.querySelectorAll('.document-upload-notice')];
        assert.deepEqual(notices.map((node) => node.textContent), [
            PILOT_UX_MESSAGES[locale].residenceFormPagesMissing, PILOT_UX_MESSAGES[locale].residenceFormExpired
        ]);
        assert.ok(notices.every((node) => node.getAttribute('role') === 'alert' && node.textContent.length > 20));
        assert.equal(card.querySelector('input[type="file"]').disabled, false);
        assert.equal(card.querySelector('.document-upload-status').dataset.status, 'success');
    }
});

test('the staff pre-review applies its 30-day rule to the date read from the form', () => {
    const formDate = readResidenceFormDate(formText('01.11.2026'));
    const { flags } = evaluateDocumentPreReview({ code: 'residence_application_form', pageCount: 4, formDate }, { referenceDate: '2026-12-23' });
    assert.ok(flags.some(({ code }) => code === 'form_deadline'));
});

test('before a re-upload only real problems hold the form, and a slow check does not', async () => {
    const code = 'residence_application_form';
    const file = new File([new Uint8Array([37, 80])], 'form.pdf', { type: 'application/pdf' });
    const find = (pages, date, extra) => findUploadProblems(code, file, { loadPdfJs: pdfJs(pages, formText(date)), now: NOW, ...extra });
    assert.deepEqual(await find(2, '01.11.2026'), ['residenceFormPagesMissing', 'residenceFormExpired']);
    assert.deepEqual(await find(4, '26.11.2026'), [], 'close to the deadline is still sent');
    assert.deepEqual(await find(4, '01.11.2026', { loadPdfJs: () => new Promise(() => {}), timeoutMs: 10 }), []);
    assert.deepEqual(await findUploadProblems('passport', file, { loadPdfJs: pdfJs(1, '') }), []);
});

test('an insurance policy shorter than 4 pages is reported to the student in every language', async () => {
    const code = 'health_insurance';
    const file = new File([new Uint8Array([37, 80])], 'police.pdf', { type: 'application/pdf' });
    const find = (pages) => findUploadProblems(code, file, { loadPdfJs: pdfJs(pages, formText('01.11.2026')), now: NOW });
    assert.deepEqual(await find(3), ['healthInsurancePagesMissing']);
    assert.deepEqual(await find(4), [], 'the form date rule does not apply to a policy');
    assert.deepEqual(await find(12), []);
    const task = { file };
    await attachUploadNotice(code, task, () => {}, { loadPdfJs: async () => { throw new Error('offline'); } });
    assert.deepEqual(task.noticeKeys, []);
    for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
        assert.match(PILOT_UX_MESSAGES[locale].healthInsurancePagesMissing, /4/u);
        assert.doesNotMatch(PILOT_UX_MESSAGES[locale].healthInsurancePagesMissing, /SGK/u);
    }
});
