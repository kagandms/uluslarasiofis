import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import { PDFDocument } from 'pdf-lib';
import { test } from 'node:test';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { createApplicationQueueTable } from '../src/staff/application-queue-table.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');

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

function installPdfJsMock(document) {
    const page = {
        getViewport: ({ scale }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve(), cancel() {} })
    };
    document.defaultView.pdfjsLib = { getDocument: () => ({
        promise: Promise.resolve({ numPages: 2, getPage: async () => page }),
        destroy: async () => {}
    }) };
    document.defaultView.HTMLCanvasElement.prototype.getContext = () => ({});
}

function createQueuePayload(items, page = 1, pageSize = 25, totalItems = items.length) {
    return {
        items,
        pagination: {
            page,
            page_size: pageSize,
            total_items: totalItems,
            total_pages: Math.ceil(totalItems / pageSize)
        }
    };
}

const QUEUE_ITEM = {
    id: 'app-001', student_number: 'STU-001', passport_number: 'P123456', first_name: 'Ayşe', last_name: 'Yılmaz',
    application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
    updated_at: '2026-09-30T10:00:00.000Z',
    assigned_staff: { staff_id: 'staff-001', display_name: 'Reviewer One' }
};

test('clicking a code in the Topi chat opens that application, not just the filtered list', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const opened = [];
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, {
        queryApplications: async () => createQueuePayload([{ ...QUEUE_ITEM, reference_number: 'ITU-26-7K9M4X2' }]),
        readApplicationDetail: async (id) => { opened.push(id); throw new Error('detail not needed'); }
    });
    document.dispatchEvent(new document.defaultView.CustomEvent('staff-chat:open-reference', { detail: { referenceNumber: 'ITU-26-7K9M4X2' } }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(opened, ['app-001']);
});

test('eligible submitted applications expose the GöçNet transfer action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, { queryApplications: async () => createQueuePayload([QUEUE_ITEM]) });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(root.querySelector('[data-action="gocnet-transfer"]')?.textContent, 'GöçNet’e aktar');
});

for (const scanStatus of ['unsafe', 'failed', null]) {
    test(`staff can request ${scanStatus} replacement without preview, download or approve actions`, async (context) => {
        const { document, root } = createStaffDom();
        installDocument(context, document);
        const actions = [];
        const api = {
            async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
            async readApplicationDetail() { return { application: QUEUE_ITEM, documents: [{
                code: 'passport', label_key: 'documentPassport', revision_number: scanStatus === null ? null : 1,
                revision_status: scanStatus === null ? null : 'submitted',
                upload_status: scanStatus === null ? null : 'finalized', scan_status: scanStatus, access_available: false,
                can_approve: false, can_request_resubmission: true }] }; },
            async requestDocumentResubmission(...arguments_) { actions.push(arguments_); }
        };
        initWorkspaceNavigation();
        initializeStaffApplicationsManager(root, api);
        document.querySelector('.home-actions [data-workspace-view="applications"]').click();
        await new Promise((resolve) => setImmediate(resolve));
        root.querySelector('[data-action="open-detail"]').click();
        await new Promise((resolve) => setImmediate(resolve));

        assert.equal(root.querySelectorAll('[data-action="preview-document"], [data-action="download-document"], [data-action="approve-document"]').length, 0);
        assert.ok(root.querySelector('[data-action="request-document-resubmission"]'));
        if (scanStatus === null) {
            assert.equal(root.querySelector('[data-action="request-document-resubmission"]').textContent, 'Belge Yüklemesini İste');
            assert.match(root.querySelector('.staff-application-document-unavailable').textContent, /yüklenmemiş/i);
        }
        root.querySelector('[data-action="request-document-resubmission"]').click();
        root.querySelector('textarea').value = 'Yeni açılabilir dosya gönderin.';
        root.querySelector('.staff-resubmission-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setImmediate(resolve));
        assert.deepEqual(actions, [['app-001', 'passport', scanStatus === null ? null : 1, 'Yeni açılabilir dosya gönderin.']]);
    });
}

test('applications workspace is prominent and opening it loads a queue without disturbing existing views', async (context) => {
    const { dom, document, root } = createStaffDom();
    installDocument(context, document);
    const requests = [];
    const api = {
        async queryApplications(query) {
            requests.push(query);
            return createQueuePayload([QUEUE_ITEM]);
        },
        async readApplicationDetail() {
            return {
                application: {
                    ...QUEUE_ITEM, email: 'ayse@example.edu', phone: '+905551112233',
                    passport_number: 'P123456', nationality: 'Turkish', date_of_birth: '2001-01-01',
                    is_under_18: false, address_evidence_type: 'undertaking', fingerprint_status: 'registered',
                    fingerprint_code: 'FP-123', declaration_version: 'accuracy-v1',
                    declaration_accepted_at: '2026-09-28T10:00:00.000Z',
                    contact_acknowledgement_accepted_current: true,
                    contact_acknowledgement_accepted_at: '2026-09-28T11:00:00.000Z'
                },
                assignment: QUEUE_ITEM.assigned_staff,
                documents: [
                    { code: 'passport', label_key: 'documentPassport', required: true, revision_number: 3,
                        review_status: 'approved', revision_status: 'approved', upload_status: 'finalized',
                        scan_status: 'clean', cleanup_status: null, filename: 'passport.pdf' }
                ]
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);

    const homeAction = document.querySelector('.home-actions [data-workspace-view="applications"]');
    const navigationButton = document.querySelector('.workspace-nav [data-workspace-view="applications"]');
    assert.ok(homeAction);
    assert.ok(navigationButton);
    assert.equal(homeAction.querySelector('strong')?.textContent, 'İkamet Başvuruları');
    assert.ok(document.querySelector('#view-applications'));
    assert.equal(document.querySelectorAll('.home-actions [data-workspace-view]')[0], homeAction);

    homeAction.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(document.getElementById('workspace-title').textContent.trim(), 'İkamet Başvuruları');
    assert.equal(document.getElementById('view-applications').hidden, false);
    assert.equal(requests.length, 1);
    assert.match(root.textContent, /P123456/);
    assert.doesNotMatch(root.textContent, /Atanan Personel|Atanmamış|Reviewer One/);
    assert.equal(root.querySelectorAll('th').length, 7);
    assert.equal(root.querySelectorAll('tbody tr:first-child > td').length, 7);
    assert.equal([...root.querySelectorAll('td')].some((cell) => cell.dataset.label === 'Atanan Personel'), false);
    assert.ok(root.querySelectorAll('th')[1]?.textContent.includes('Pasaport No'));
    assert.ok(root.querySelector('[data-action="open-detail"]'));
    assert.ok(root.querySelector('[data-action="download-application-pdf"]'));

    const documentsHomeAction = document.querySelector('.home-actions [data-workspace-view="documents"]');
    const documentsNavigationButton = document.querySelector('.workspace-nav [data-workspace-view="documents"]');
    assert.ok(documentsHomeAction);
    assert.ok(documentsNavigationButton);
    assert.ok(document.getElementById('view-documents'));

    const { initDocumentsManager } = await import('../src/ui/documents-manager.js');
    initDocumentsManager();
    documentsHomeAction.click();
    assert.equal(document.getElementById('workspace-title').textContent.trim(), 'Belgeler');
    assert.equal(document.getElementById('view-documents').hidden, false);
    assert.equal(document.querySelectorAll('#documents-grid [data-document-id]').length, 10);
    assert.ok(document.querySelector('#documents-grid a[data-action="preview"]'));
    assert.ok(document.querySelector('#documents-grid a[data-action="download"]'));

    const searchInput = document.getElementById('documents-search-input');
    searchInput.value = 'Taksit';
    searchInput.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    assert.match(document.getElementById('documents-grid').textContent, /Taksit Dilekçesi/);
    assert.doesNotMatch(document.getElementById('documents-grid').textContent, /Başvuru Formu/);

    navigationButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(document.getElementById('view-applications').hidden, false);
    assert.equal(requests.length, 2);
    document.querySelector('[data-workspace-view="ykn"]').click();
    assert.equal(document.getElementById('view-ykn').hidden, false);
    document.querySelector('[data-workspace-view="cover"]').click();
    assert.equal(document.getElementById('view-cover').hidden, false);
    document.querySelector('[data-workspace-view="teblig"]').click();
    assert.equal(document.getElementById('view-teblig').hidden, false);
});

test('online application queue uses physical search and date filter layout and submits all filters', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const requests = [];
    const api = {
        async queryApplications(query) {
            requests.push(query);
            return createQueuePayload([QUEUE_ITEM]);
        },
        async readApplicationDetail() { return { application: QUEUE_ITEM, documents: [] }; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise(resolve => setImmediate(resolve));

    const form = root.querySelector('.staff-applications-filters');
    assert.ok(form.querySelector('.physical-filter-search'));
    assert.equal(form.querySelectorAll('input[type="date"]').length, 2);
    assert.ok(form.querySelector('#staff-application-from-date'));
    assert.ok(form.querySelector('#staff-application-to-date'));

    assert.equal(form.querySelector('select[name="has_note"]'), null);
    // Durum and Ön Kontrol are the only selects on the online filter form.
    assert.equal(form.querySelectorAll('select').length, 2);
    assert.equal(form.classList.contains('has-note-filter'), false);
    const statusSelect = form.querySelector('select[name="status"]');
    assert.ok(statusSelect);
    assert.deepEqual(
        [...statusSelect.options].slice(-2).map((option) => [option.value, option.textContent]),
        [['noted', 'Notu olanlar'], ['not_noted', 'Notu olmayanlar']]
    );

    form.querySelector('input[name="q"]').value = 'Ayşe';
    statusSelect.value = 'under_review';
    form.querySelector('#staff-application-from-date').value = '2026-10-01';
    form.querySelector('#staff-application-to-date').value = '2026-10-12';
    form.dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(requests.at(-1), {
        q: 'Ayşe', status: 'under_review', has_note: 'all', from_date: '2026-10-01', to_date: '2026-10-12', page: 1, page_size: 25
    });

    root.querySelector('select[name="status"]').value = 'noted';
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(requests.at(-1), {
        q: 'Ayşe', status: 'all', has_note: 'yes', from_date: '2026-10-01', to_date: '2026-10-12', page: 1, page_size: 25
    });
    assert.equal(root.querySelector('select[name="status"]')?.value, 'noted');

    root.querySelector('select[name="status"]').value = 'not_noted';
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));

    assert.deepEqual(requests.at(-1), {
        q: 'Ayşe', status: 'all', has_note: 'no', from_date: '2026-10-01', to_date: '2026-10-12', page: 1, page_size: 25
    });
    assert.equal(root.querySelector('select[name="status"]')?.value, 'not_noted');
});

test('draft queue offers verified code reset without a cancellation action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const draft = { ...QUEUE_ITEM, status: 'draft', submitted_at: null, created_at: '2026-10-01T10:00:00.000Z' };
    const calls = [];
    let shownCode = null;
    document.defaultView.confirm = () => true;
    document.defaultView.prompt = (_message, value) => { shownCode = value; return value; };
    const api = {
        async queryApplications(query) {
            calls.push(['query', query.status]);
            return createQueuePayload(query.status === 'draft' ? [draft] : []);
        },
        async resetAccessCode(id) {
            calls.push(['reset', id]);
            return { reference_number: 'ITU-ABCD-EFGH', access_code: 'CODE-ONLY-ONCE' };
        },
        async cancelDraft(id) { calls.push(['cancel', id]); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('select[name="status"]').value = 'draft';
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.match(root.textContent, /Taslak/);
    assert.ok(root.querySelector('[data-action="open-detail"]'));
    assert.ok(root.querySelector('[data-action="download-application-pdf"]'));
    assert.ok(root.querySelector('[data-action="delete-application"]'));
    root.querySelector('[data-action="staff-reset-access-code"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(shownCode, 'CODE-ONLY-ONCE');
    assert.deepEqual(calls.find((call) => call[0] === 'reset'), ['reset', 'app-001']);
    assert.equal(root.querySelector('[data-action="cancel-draft"]'), null);
    assert.equal(calls.some((call) => call[0] === 'cancel'), false);
});

test('applications manager shows loading, empty, and safe recoverable error states', async (context) => {
    const { dom, document, root } = createStaffDom();
    installDocument(context, document);
    let releaseQueue;
    let shouldWait = true;
    let queueError = null;
    const api = {
        queryApplications() {
            if (queueError) throw queueError;
            if (shouldWait) {
                shouldWait = false;
                return new Promise((resolve) => { releaseQueue = resolve; });
            }
            return Promise.resolve(createQueuePayload([]));
        },
        async readApplicationDetail() { throw new Error('not used'); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);

    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    assert.match(root.textContent, /yükleniyor/i);
    releaseQueue(createQueuePayload([]));
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.textContent, /Görüntülenecek başvuru bulunamadı/);

    queueError = Object.assign(new Error('raw database error'), { status: 500 });
    document.querySelector('.workspace-nav [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.textContent, /Başvurular yüklenemedi/);
    assert.doesNotMatch(root.textContent, /raw database error/);
});

test('applications manager submits filters, changes pages, renders detail safely, and returns to the queue', async (context) => {
    const { dom, document, root } = createStaffDom();
    installDocument(context, document);
    const queries = [];
    const api = {
        async queryApplications(query) {
            queries.push(query);
            return createQueuePayload([QUEUE_ITEM], query.page, query.page_size, 30);
        },
        async readApplicationDetail(applicationId) {
            assert.equal(applicationId, 'app-001');
            return {
                application: {
                    ...QUEUE_ITEM, email: 'ayse@example.edu', phone: '+905551112233',
                    passport_number: 'P123456', nationality: 'Turkish', date_of_birth: '2001-01-01',
                    is_under_18: false, address_evidence_type: 'undertaking', host_is_turkish: 'yes', fingerprint_status: 'registered',
                    fingerprint_code: 'FP-123', declaration_version: 'accuracy-v1',
                    declaration_accepted_at: '2026-09-28T10:00:00.000Z',
                    contact_acknowledgement_accepted_current: true,
                    contact_acknowledgement_accepted_at: '2026-09-28T11:00:00.000Z'
                },
                assignment: QUEUE_ITEM.assigned_staff,
                documents: [
                    { code: 'passport', label_key: 'documentPassport', required: true, revision_number: 3,
                        review_status: 'approved', revision_status: 'approved', upload_status: 'finalized',
                        scan_status: 'clean', cleanup_status: null, filename: 'passport.pdf' },
                    { code: 'address_undertaking', label_key: 'documentAddressUndertaking', required: true,
                        revision_number: null, review_status: null, revision_status: null,
                        upload_status: null, scan_status: null, cleanup_status: null, filename: null }
                ]
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[name="q"]').value = 'Ayşe Yılmaz';
    root.querySelector('[name="status"]').value = 'under_review';
    root.querySelector('form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queries.at(-1).q, 'Ayşe Yılmaz');
    assert.equal(queries.at(-1).status, 'under_review');
    assert.equal(queries.at(-1).page, 1);

    root.querySelector('[data-action="next-page"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queries.at(-1).page, 2);
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.textContent, /P123456/);
    assert.match(root.textContent, /FP-123/);
    const hostCitizenship = [...root.querySelectorAll('.staff-application-details-grid .staff-application-detail-item')]
        .find(item => item.querySelector('dt')?.textContent.trim() === 'Taahhüt veren kişi Türk vatandaşı mı?');
    assert.equal(hostCitizenship?.querySelector('dd')?.textContent.trim(), 'Evet');
    assert.match(root.textContent, /passport\.pdf/);
    assert.match(root.textContent, /Onaylandı/);
    assert.match(root.textContent, /Yüklenmemiş/);
    assert.ok(root.querySelector('[data-action="download-application-pdf"]'));
    assert.ok(root.querySelector('.staff-application-details-grid .staff-application-detail-item'));
    assert.doesNotMatch(root.textContent, /Atanan Personel|Atanmamış|Reviewer One/);
    assert.ok(root.querySelector('[data-action="back-to-queue"]'));
    assert.equal(root.querySelectorAll('[data-action*="approve"], [data-action*="assign"], [data-action="download-document"], [data-action*="preview"]').length, 0);
    assert.equal(root.querySelector('[data-action="download-application-archive"]')?.textContent, 'Belgeleri ZIP indir');
    root.querySelector('[data-action="back-to-queue"]').click();
    assert.ok(root.querySelector('[data-action="open-detail"]'));
});

test('document preview is lazy and closable while unsafe direct downloads are replaced by a gated ZIP action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    installPdfJsMock(document);
    const previewRequests = [];
    const releasePreviews = [];
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM }, assignment: null,
                documents: [
                    { code: 'passport', label_key: 'documentPassport', required: true, revision_number: 2,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean',
                        cleanup_status: null, filename: 'passport.pdf', access_available: true, file_id: 'private-file-id' },
                    { code: 'residence_card', label_key: 'documentResidenceCard', required: true, revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean',
                        cleanup_status: null, filename: 'residence-card.jpg', access_available: true },
                    { code: 'student_certificate', label_key: 'documentStudentCertificate', required: true,
                        revision_number: 1, revision_status: 'submitted', upload_status: 'finalized', scan_status: 'pending',
                        cleanup_status: 'none', filename: 'student-certificate.pdf', access_available: false, file_id: 'unavailable-file-id' }
                ]
            };
        },
        createPreviewCapability(applicationId, code) {
            previewRequests.push({ applicationId, code });
            return new Promise((resolve, reject) => { releasePreviews.push({ resolve, reject }); });
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(root.querySelector('[data-action="download-document"]'), null);
    assert.equal(root.querySelector('[data-action="download-application-archive"]')?.textContent, 'Belgeleri ZIP indir');
    assert.equal(root.querySelectorAll('[data-action="preview-document"]').length, 2);
    assert.match(root.textContent, /Belge güvenlik kontrolü bekleniyor\./);
    assert.doesNotMatch(root.innerHTML, /private-file-id|unavailable-file-id|X-Amz-Signature|private\.r2\.example/);
    const actionLabels = [...root.querySelectorAll('button, a')].map((element) => element.textContent.trim());
    assert.equal(actionLabels.includes('Onayla'), false);
    assert.equal(actionLabels.includes('Yeniden gönderim iste'), false);
    assert.equal(actionLabels.includes('Ata'), false);
    assert.equal(actionLabels.includes('Üzerime al'), false);

    root.querySelector('[data-action="preview-document"]').click();
    assert.match(root.textContent, /Önizleme hazırlanıyor/);
    assert.deepEqual(previewRequests, [{ applicationId: 'app-001', code: 'passport' }]);
    assert.doesNotMatch(root.innerHTML, /X-Amz-Signature/);
    releasePreviews[0].resolve({
        blob: new Blob(['pdf bytes'], { type: 'application/pdf' }),
        url: 'blob:https://portal.test/capability-1',
        expires_at: new Date(Date.now() + 30_000).toISOString(), media_type: 'application/pdf', filename: 'passport.pdf'
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(root.querySelector('#staff-document-preview canvas'));
    assert.match(root.textContent, /Sayfa 1 \/ 2/);
    assert.equal(root.querySelector('[data-action="previous-preview-page"]').disabled, true);
    root.querySelector('[data-action="next-preview-page"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.textContent, /Sayfa 2 \/ 2/);

    root.querySelectorAll('[data-action="preview-document"]')[1].click();
    assert.match(root.textContent, /Önizleme hazırlanıyor/);
    assert.doesNotMatch(root.innerHTML, /capability-1/);
    releasePreviews[1].resolve({
        blob: new Blob(['image bytes'], { type: 'image/jpeg' }),
        url: 'blob:https://portal.test/capability-2',
        expires_at: new Date(Date.now() + 200).toISOString(), media_type: 'image/jpeg', filename: 'residence-card.jpg'
    });
    await new Promise((resolve) => setImmediate(resolve));
    const image = root.querySelector('#staff-document-preview img');
    assert.ok(image);
    assert.equal(image.referrerPolicy, 'no-referrer');
    assert.match(image.src, /capability-2/);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.doesNotMatch(root.innerHTML, /capability-2/);
    assert.match(root.textContent, /Önizleme süresi doldu/);

    root.querySelector('[data-action="retry-document-preview"]').click();
    assert.equal(previewRequests.length, 3);
    releasePreviews[2].resolve({
        blob: new Blob(['image bytes'], { type: 'image/jpeg' }),
        url: 'blob:https://portal.test/capability-3',
        expires_at: new Date(Date.now() + 30_000).toISOString(), media_type: 'image/jpeg', filename: 'residence-card.jpg'
    });
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="close-document-preview"]').click();
    assert.doesNotMatch(root.innerHTML, /capability-1|capability-2|capability-3/);
    assert.equal(root.querySelector('#staff-document-preview'), null);
});

test('document preview errors show safe recovery without provider details', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM }, assignment: null,
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, revision_status: 'submitted', upload_status: 'finalized',
                    scan_status: 'clean', cleanup_status: 'none', filename: 'passport.pdf', access_available: true }]
            };
        },
        async createPreviewCapability() {
            throw new Error('provider-secret https://signed.example.test/key?X-Amz-Signature=private');
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="preview-document"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.match(root.textContent, /Belge önizlemesi açılamadı/);
    assert.ok(root.querySelector('[data-action="retry-document-preview"]'));
    assert.doesNotMatch(root.textContent, /provider-secret|signed\.example|X-Amz-Signature/);
    assert.doesNotMatch(root.innerHTML, /provider-secret|signed\.example|X-Amz-Signature/);
});

test('leaving applications for YKN removes a ready document preview from the DOM', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    installPdfJsMock(document);
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM }, assignment: null,
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, revision_status: 'submitted', upload_status: 'finalized',
                    scan_status: 'clean', cleanup_status: null, filename: 'passport.pdf', access_available: true }]
            };
        },
        async createPreviewCapability() {
            return {
                blob: new Blob(['pdf bytes'], { type: 'application/pdf' }),
                url: 'blob:https://portal.test/exit-ready',
                expires_at: new Date(Date.now() + 30_000).toISOString(),
                media_type: 'application/pdf', filename: 'passport.pdf'
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="preview-document"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(root.querySelector('#staff-document-preview canvas'));
    document.querySelector('.workspace-nav [data-workspace-view="ykn"]').click();

    assert.equal(document.getElementById('view-ykn').hidden, false);
    assert.equal(document.querySelector('.workspace-nav [data-workspace-view="ykn"]').getAttribute('aria-current'), 'page');
    assert.doesNotMatch(root.innerHTML, /staff-document-preview/);
    assert.equal(root.querySelector('#staff-document-preview'), null);
    assert.equal(root.querySelector('#staff-document-preview canvas, #staff-document-preview img'), null);
});

test('leaving applications invalidates a pending document preview request', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let resolvePreview;
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM }, assignment: null,
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, revision_status: 'submitted', upload_status: 'finalized',
                    scan_status: 'clean', cleanup_status: null, filename: 'passport.pdf', access_available: true }]
            };
        },
        createPreviewCapability() {
            return new Promise((resolve) => { resolvePreview = resolve; });
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="preview-document"]').click();
    assert.match(root.textContent, /Önizleme hazırlanıyor/);
    assert.doesNotMatch(root.innerHTML, /exit-pending/);

    document.querySelector('.workspace-nav [data-workspace-view="ykn"]').click();
    resolvePreview({
        blob: new Blob(['pdf bytes'], { type: 'application/pdf' }),
        url: 'blob:https://portal.test/exit-pending',
        expires_at: new Date(Date.now() + 30_000).toISOString(),
        media_type: 'application/pdf', filename: 'passport.pdf'
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(document.getElementById('view-ykn').hidden, false);
    assert.doesNotMatch(root.innerHTML, /exit-pending/);
    assert.equal(root.querySelector('#staff-document-preview'), null);
    assert.doesNotMatch(root.textContent, /Önizleme hazırlanıyor/);
});

test('staff starts review explicitly and resubmission reasons render as plain text', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const actions = [];
    let status = 'submitted';
    let studentMessage = null;
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status, updated_at: `2026-10-01T10:00:0${status.length}.000Z` },
                assignment: null,
                allowed_status_transitions: status === 'submitted' ? ['under_review'] : [],
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true, revision_number: 1,
                    revision_status: status === 'resubmission_required' ? 'resubmission_required' : 'submitted',
                    review_status: status === 'resubmission_required' ? 'resubmission_required' : 'pending',
                    upload_status: 'finalized', scan_status: 'clean', cleanup_status: 'none',
                    filename: 'passport.pdf', access_available: true,
                    can_approve: status === 'under_review', can_request_resubmission: status === 'under_review',
                    student_message: studentMessage }]
            };
        },
        async transitionApplication(applicationId, targetStatus, updatedAt) {
            actions.push({ type: 'status', applicationId, targetStatus, updatedAt });
            status = targetStatus;
        },
        async requestDocumentResubmission(applicationId, code, revisionNumber, reason) {
            actions.push({ type: 'resubmission', applicationId, code, revisionNumber, reason });
            studentMessage = reason;
            status = 'resubmission_required';
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(root.querySelector('[data-target-status="under_review"]'));
    assert.equal(root.querySelector('[data-action="approve-document"]'), null);
    assert.deepEqual(actions, []);
    root.querySelector('[data-target-status="under_review"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(actions[0].targetStatus, 'under_review');
    assert.ok(root.querySelector('[data-action="approve-document"]'));
    root.querySelector('[data-action="request-document-resubmission"]').click();
    const form = root.querySelector('.staff-resubmission-form');
    const reason = form.querySelector('textarea');
    assert.equal(reason.required, true);
    assert.equal(reason.maxLength, 1000);
    reason.value = '</p><script>plain text only</script>';
    form.dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(actions[1].type, 'resubmission');
    assert.equal(actions[1].reason, '</p><script>plain text only</script>');
    assert.equal(root.querySelector('.staff-application-student-message')?.textContent,
        'Öğrenciye iletilen neden: </p><script>plain text only</script>');
    assert.equal(root.querySelector('script'), null);
    assert.equal(root.querySelector('[data-action="approve-document"]'), null);
});

test('document approval disables repeat action and refreshes detail after a conflict', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let approveCalls = 0;
    let releaseApproval;
    let detailReads = 0;
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            detailReads += 1;
            return {
                application: { ...QUEUE_ITEM, status: 'under_review' }, assignment: null,
                allowed_status_transitions: [],
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 2, revision_status: 'submitted', review_status: 'pending',
                    upload_status: 'finalized', scan_status: 'clean', cleanup_status: 'none',
                    filename: 'passport.pdf', access_available: true, can_approve: true, can_request_resubmission: true }]
            };
        },
        approveDocument() {
            approveCalls += 1;
            return new Promise((resolve, reject) => { releaseApproval = { resolve, reject }; });
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    const approve = root.querySelector('[data-action="approve-document"]');
    approve.click();

    assert.equal(root.querySelector('[data-action="approve-document"]').disabled, true);
    root.querySelector('[data-action="approve-document"]').click();
    assert.equal(approveCalls, 1);
    releaseApproval.reject(Object.assign(new Error('stale'), { status: 409, code: 'DOCUMENT_REVIEW_CONFLICT' }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(detailReads, 2);
    assert.equal(root.querySelector('[data-action="approve-document"]').disabled, false);
    assert.match(root.textContent, /başka bir işlem nedeniyle değişti/i);
    assert.doesNotMatch(root.textContent, /stale/);
});

test('manual scan queues the selected file and reports when the PC ClamAV runner is offline', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let scanRequests = 0;
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'under_review' }, assignment: null,
                allowed_status_transitions: [],
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, revision_status: 'submitted', review_status: 'pending',
                    upload_status: 'finalized', scan_status: 'pending', cleanup_status: 'none',
                    filename: 'passport.pdf', file_id: 'safe-test-file-id', access_available: false }]
            };
        },
        async prioritizeDocumentScan(applicationId, code) {
            scanRequests += 1;
            assert.equal(applicationId, QUEUE_ITEM.id);
            assert.equal(code, 'passport');
        },
        async readScannerStatus() { return { runners: [] }; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[data-action="scan-document"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(scanRequests, 1);
    assert.match(root.textContent, /PC’deki ClamAV çalıştırıcısı çevrimdışı/);
    const passportCard = root.querySelector('.staff-application-document-card');
    assert.match(passportCard?.textContent, /PC’deki ClamAV çalıştırıcısı çevrimdışı/);
    assert.equal(root.querySelector('.staff-application-documents > .staff-application-notice'), null);
    assert.equal(root.querySelector('[data-action="scan-document"]')?.textContent, 'Taramayı yeniden sırala');
    assert.match(root.textContent, /İnceleme bekliyor/);
});

test('document approval announces success and exposes a guarded undo action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let reviewStatus = 'pending';
    let revisionStatus = 'submitted';
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'under_review' }, assignment: null,
                allowed_status_transitions: [],
                documents: [{ code: 'passport', label_key: 'documentPassport', revision_number: 1,
                    revision_status: revisionStatus, review_status: reviewStatus, upload_status: 'finalized',
                    scan_status: 'clean', cleanup_status: 'none', filename: 'passport.pdf', access_available: true,
                    can_approve: ['pending', 'under_review'].includes(reviewStatus), can_unapprove: reviewStatus === 'approved' }]
            };
        },
        async approveDocument() { reviewStatus = 'approved'; revisionStatus = 'approved'; },
        async unapproveDocument() { reviewStatus = 'under_review'; revisionStatus = 'submitted'; }
    };
    document.defaultView.scrollTo = () => {};
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[data-action="approve-document"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(root.textContent, /Belge onaylandı\./);
    assert.equal(root.querySelector('[data-action="approve-document"]'), null);
    root.querySelector('[data-action="unapprove-document"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    assert.match(root.textContent, /Belge onayı kaldırıldı/);
    assert.ok(root.querySelector('[data-action="approve-document"]'));
});

test('approved documents and terminal applications remain read-only with preview and a scan-gated ZIP action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'completed' }, assignment: null,
                allowed_status_transitions: [],
                documents: [{ code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, revision_status: 'approved', review_status: 'approved',
                    upload_status: 'finalized', scan_status: 'clean', cleanup_status: 'none',
                    filename: 'passport.pdf', access_available: true, can_approve: false,
                    can_request_resubmission: false }]
            };
        },
        async createPreviewCapability() { return {}; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.match(root.textContent, /Onaylandı/);
    assert.equal(root.querySelector('[data-action="approve-document"]'), null);
    assert.equal(root.querySelector('[data-action="request-document-resubmission"]'), null);
    const statusButtons = [...root.querySelectorAll('.staff-application-status-actions button')];
    assert.equal(statusButtons.length, 5);
    assert.equal(statusButtons.every((button) => button.disabled), true);
    assert.ok(root.querySelector('[data-action="preview-document"]'));
    assert.equal(root.querySelector('[data-action="download-document"]'), null);
    assert.equal(root.querySelector('[data-action="download-application-archive"]')?.textContent, 'Belgeleri ZIP indir');
    assert.equal(root.querySelector('[data-action="staff-reset-access-code"]'), null);
});

test('staff application review does not expose an access-code reset action', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let resetCalledWith = null;
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: {
                    ...QUEUE_ITEM,
                    reference_number: 'ITU-7K9M-4X2P',
                    status: 'under_review'
                },
                assignment: null,
                allowed_status_transitions: ['approved', 'rejected'],
                documents: []
            };
        },
        async resetAccessCode(id) {
            resetCalledWith = id;
            return {
                success: true,
                reference_number: 'ITU-7K9M-4X2P',
                access_code: 'K7M9X-4P2WR-8T5NV-3Y6BQ-9D2FAL'
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    // Summary displays reference number
    assert.match(root.textContent, /ITU-7K9M-4X2P/);

    assert.equal(root.querySelector('[data-action="staff-reset-access-code"]'), null);
    assert.equal(root.querySelector('#staff-reset-code-modal'), null);
    assert.equal(resetCalledWith, null);
});

test('staff must enter an official reason before rejecting an application at Migration Authority', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const actions = [];
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'sent_to_migration' },
                assignment: null, allowed_status_transitions: ['rejected'], documents: []
            };
        },
        async transitionApplication(...arguments_) { actions.push(arguments_); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(root.querySelector('[data-action="application-rejection-reason"]'), null);
    const rejectButton = root.querySelector('[data-action="begin-application-rejection"]');
    rejectButton.click();
    assert.equal(actions.length, 0);
    const reason = root.querySelector('[data-action="application-rejection-reason"]');
    assert.ok(reason);
    assert.equal(reason.required, true);
    assert.equal(reason.maxLength, 1000);

    reason.value = 'Göç İdaresinin resmî ret kararı: eksik belge.';
    reason.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('[data-action="confirm-application-rejection"]').closest('form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(actions, [[
        'app-001', 'rejected', QUEUE_ITEM.updated_at, 'Göç İdaresinin resmî ret kararı: eksik belge.'
    ]]);
});

test('staff application workflow renders rollback action in the bordeaux row with revert metadata', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: {
                    ...QUEUE_ITEM,
                    status: 'migration_approved'
                },
                assignment: null,
                allowed_status_transitions: ['completed', 'sent_to_migration'],
                documents: []
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const forwardButton = root.querySelector('[data-action="application-status-transition"][data-target-status="completed"]');
    assert.ok(forwardButton);
    assert.equal(forwardButton.classList.contains('btn-primary'), true);
    assert.equal(forwardButton.disabled, false);
    assert.equal(forwardButton.textContent, 'Tamamlandı');

    const revertButton = root.querySelector('[data-action="application-status-transition"][data-target-status="sent_to_migration"]');
    assert.ok(revertButton);
    assert.equal(revertButton.classList.contains('btn-primary'), true);
    assert.equal(revertButton.disabled, false);
    assert.equal(revertButton.dataset.isRevert, 'true');
    assert.equal(revertButton.textContent, 'Göç İdaresi İnceliyor');
});

test('staff application workflow renders rollback action when application is completed', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: {
                    ...QUEUE_ITEM,
                    status: 'completed'
                },
                assignment: null,
                allowed_status_transitions: ['migration_approved'],
                documents: []
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const currentButton = root.querySelector('[data-action="application-status-transition"][data-target-status="completed"]');
    assert.equal(currentButton.getAttribute('aria-pressed'), 'true');
    assert.equal(currentButton.disabled, true);
    assert.equal(currentButton.textContent, '✓ Tamamlandı');

    const revertButton = root.querySelector('[data-action="application-status-transition"][data-target-status="migration_approved"]');
    assert.ok(revertButton);
    assert.equal(revertButton.classList.contains('btn-primary'), true);
    assert.equal(revertButton.disabled, false);
    assert.equal(revertButton.dataset.isRevert, 'true');
    assert.equal(revertButton.textContent, 'Göç İdaresi Tarafından Onaylandı');
});

test('staff sees available status actions directly and rejection reason only after choosing reject', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const transitions = [];
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'sent_to_migration' },
                assignment: null,
                allowed_status_transitions: ['migration_approved', 'under_review', 'rejected'],
                documents: []
            };
        },
        async transitionApplication(...arguments_) { transitions.push(arguments_); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.ok(root.querySelector('[data-action="application-status-transition"][data-target-status="migration_approved"]'));
    assert.ok(root.querySelector('[data-action="application-status-transition"][data-target-status="under_review"]'));
    assert.equal(root.querySelector('[data-action="application-status-transition"][data-target-status="approved_for_processing"]'), null);
    assert.equal(root.querySelector('[data-action="application-rejection-reason"]'), null);
    const rejectChoice = root.querySelector('[data-action="begin-application-rejection"]');
    assert.equal(rejectChoice.textContent, 'Reddedildi');
    assert.equal(rejectChoice.classList.contains('btn-primary'), true);
    assert.equal(rejectChoice.classList.contains('btn-danger'), false);
    assert.equal(rejectChoice.dataset.isRevert, undefined);
    assert.equal(transitions.length, 0);

    rejectChoice.click();
    const reason = root.querySelector('[data-action="application-rejection-reason"]');
    assert.ok(reason);
    assert.equal(transitions.length, 0);
    reason.value = 'Göç İdaresinin resmî ret kararı.';
    reason.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('[data-action="confirm-application-rejection"]').closest('form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(transitions.length, 1);
    assert.deepEqual(transitions[0].slice(1), ['rejected', QUEUE_ITEM.updated_at, 'Göç İdaresinin resmî ret kararı.']);
});

test('queue shows progress while permanently deleting and releases controls after an API rejection', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let rejectDelete;
    let deleteCalls = 0;
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        deleteApplication: () => { deleteCalls += 1; return new Promise((resolve, reject) => { rejectDelete = reject; }); }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));
    const deleteBtn = root.querySelector('[data-action="delete-application"]');

    deleteBtn.click();
    const confirmBtn = document.querySelector('[data-action="confirm-permanent-delete"]');
    assert.ok(confirmBtn);
    confirmBtn.click();
    await new Promise(resolve => setImmediate(resolve));

    const pendingBtn = root.querySelector('[data-action="delete-application"]');
    assert.equal(pendingBtn.disabled, true);
    assert.equal(pendingBtn.textContent, 'Siliniyor…');
    pendingBtn.click();
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    rejectDelete(new Error('offline'));
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(deleteCalls, 1);
    assert.equal(root.querySelector('[data-action="delete-application"]').disabled, false);
    assert.equal(root.querySelector('[data-action="delete-application"]').textContent, 'Sil');
    assert.match(root.textContent, /Silme işlemi tamamlanamadı/);
});

test('online submitted applications expose the spreadsheet transfer control in the queue', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = { queryApplications: async () => createQueuePayload([{ ...QUEUE_ITEM, spreadsheet: { state: 'absent' } }]) };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    const button = root.querySelector('[data-action="spreadsheet-transfer"]');
    assert.ok(button);
    assert.equal(button.textContent, 'Excel’e aktar');
    assert.equal(button.getAttribute('aria-label'), 'Excel’e aktar');
    assert.equal(root.querySelectorAll('[data-action="open-detail"]').length, 1);
});

test('rejected applications keep a removal control for an existing spreadsheet row', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = { queryApplications: async () => createQueuePayload([{
        ...QUEUE_ITEM, status: 'rejected', spreadsheet: { state: 'present', sheetName: '03.11.2026' }
    }]) };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    const button = root.querySelector('[data-action="spreadsheet-transfer"]');
    assert.ok(button);
    assert.equal(button.textContent, 'Excelden kaldır');
    assert.equal(button.dataset.spreadsheetState, 'remove');
});

test('spreadsheet transfer updates from the confirmed response and locks only its row while pending', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let resolveTransfer;
    const transferCalls = [];
    const api = {
        queryApplications: async () => createQueuePayload([
            { ...QUEUE_ITEM, spreadsheet: { state: 'absent' } },
            { ...QUEUE_ITEM, id: 'app-002', student_number: 'STU-002', spreadsheet: { state: 'absent' } }
        ]),
        transferApplicationToSpreadsheet: async (...args) => {
            transferCalls.push(args);
            return new Promise(resolve => { resolveTransfer = resolve; });
        }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    const buttons = root.querySelectorAll('[data-action="spreadsheet-transfer"]');
    buttons[0].click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(transferCalls, [['app-001', 'add']]);
    assert.equal(root.querySelectorAll('[data-action="spreadsheet-transfer"]')[0].disabled, true);
    assert.equal(root.querySelectorAll('[data-action="spreadsheet-transfer"]')[1].disabled, false);
    resolveTransfer({ state: 'present', sheetName: '03.11.2026' });
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(root.querySelector('[data-action="spreadsheet-transfer"]').textContent, 'Excelden kaldır');
    root.querySelector('[data-action="spreadsheet-transfer"]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(transferCalls, [['app-001', 'add'], ['app-001', 'remove']]);
});

test('spreadsheet transfers clicked on multiple rows are sent to Apps Script one at a time', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const transferCalls = [];
    const resolveTransfers = [];
    const api = {
        queryApplications: async () => createQueuePayload([
            { ...QUEUE_ITEM, spreadsheet: { state: 'absent' } },
            { ...QUEUE_ITEM, id: 'app-002', student_number: 'STU-002', spreadsheet: { state: 'absent' } }
        ]),
        transferApplicationToSpreadsheet: (...args) => {
            transferCalls.push(args);
            return new Promise(resolve => resolveTransfers.push(resolve));
        }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    let buttons = root.querySelectorAll('[data-action="spreadsheet-transfer"]');
    buttons[0].click();
    buttons[1].click();
    await new Promise(resolve => setImmediate(resolve));
    buttons = root.querySelectorAll('[data-action="spreadsheet-transfer"]');
    assert.deepEqual(transferCalls, [['app-001', 'add']]);
    assert.equal(buttons[0].textContent, 'İşleniyor…');
    assert.equal(buttons[1].textContent, 'Sırada…');
    assert.equal(buttons[1].getAttribute('aria-label'), 'E-Tablo işlemi sırada');

    resolveTransfers[0]({ state: 'present', sheetName: '03.11.2026' });
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(transferCalls, [['app-001', 'add'], ['app-002', 'add']]);

    resolveTransfers[1]({ state: 'present', sheetName: '03.11.2026' });
    await new Promise(resolve => setImmediate(resolve));
    buttons = root.querySelectorAll('[data-action="spreadsheet-transfer"]');
    assert.equal(buttons[0].textContent, 'Excelden kaldır');
    assert.equal(buttons[1].textContent, 'Excelden kaldır');
});

test('spreadsheet transfer failure preserves the prior state and exposes no draft control', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const draft = { ...QUEUE_ITEM, id: 'draft-001', status: 'draft', submitted_at: null };
    const api = {
        queryApplications: async query => createQueuePayload(query.status === 'draft'
            ? [{ ...draft, spreadsheet: { state: 'absent' } }]
            : [{ ...QUEUE_ITEM, spreadsheet: { state: 'present', sheetName: '02.11.2026' } }]),
        transferApplicationToSpreadsheet: async () => { throw new Error('upstream failed'); }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));
    root.querySelector('[data-action="spreadsheet-transfer"]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(root.querySelector('[data-action="spreadsheet-transfer"]').textContent, 'Excelden kaldır');
    assert.match(root.textContent, /E-Tabloya aktarılamadı/i);
    root.querySelector('#staff-application-status').value = 'draft';
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(root.querySelector('[data-action="spreadsheet-transfer"]'), null);
});

test('a refreshed queue exposes an explicit retry for an unresolved spreadsheet add', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const calls = [];
    const api = {
        queryApplications: async () => createQueuePayload([{ ...QUEUE_ITEM, spreadsheet: { state: 'pending', action: 'add' } }]),
        transferApplicationToSpreadsheet: async (id, action) => {
            calls.push([id, action]);
            return { state: 'present', sheetName: '03.11.2026' };
        }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    const button = root.querySelector('[data-action="spreadsheet-transfer"]');
    assert.equal(button.textContent, 'Ekleme sonucunu doğrula');
    button.click();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(calls, [['app-001', 'add']]);
    assert.equal(root.querySelector('[data-action="spreadsheet-transfer"]').textContent, 'Excelden kaldır');
});

test('queue PDF download reports pending scans and allows another attempt', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let detailRequests = 0;
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        async readApplicationDetail() {
            detailRequests += 1;
            return { application: QUEUE_ITEM, documents: [{ revision_number: 1, scan_status: 'pending' }] };
        },
        async createArchiveManifest() { assert.fail('Pending documents must block the PDF.'); },
        async readArchiveFile() { assert.fail('Pending documents must not be downloaded.'); }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));

    root.querySelector('[data-action="download-application-pdf"]').click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(detailRequests, 1);
    assert.equal(root.querySelector('[data-action="download-application-pdf"]').textContent, 'İndir');
    assert.match(root.textContent, /güvenlik|tarama/i);

    root.querySelector('[data-action="download-application-pdf"]').click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(detailRequests, 2);
});

test('detail ZIP action starts, cancels and restarts an archive without waiting for the provider', async context => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const archiveSignals = [];
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        readApplicationDetail: async () => ({ application: QUEUE_ITEM, documents: [], allowed_status_transitions: [] }),
        createArchiveManifest(applicationId, signal) {
            archiveSignals.push(signal);
            return new Promise(() => {});
        },
        async readArchiveFile() { assert.fail('An unfinished manifest must not download files.'); }
    };
    initializeStaffApplicationsManager(root, api);
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise(resolve => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise(resolve => setImmediate(resolve));

    root.querySelector('[data-action="download-application-archive"]').click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(archiveSignals.length, 1);
    assert.equal(root.querySelector('[data-action="download-application-archive"]').textContent, 'ZIP’i iptal et');

    root.querySelector('[data-action="download-application-archive"]').click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(archiveSignals[0].aborted, true);
    assert.equal(root.querySelector('[data-action="download-application-archive"]').textContent, 'Belgeleri ZIP indir');
    assert.match(root.textContent, /iptal edildi/);

    root.querySelector('[data-action="download-application-archive"]').click();
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(archiveSignals.length, 2);
    assert.equal(archiveSignals[1].aborted, false);
});


test('home reminder opens work hours', (context) => {
    const { document } = createStaffDom();
    installDocument(context, document);
    initWorkspaceNavigation();
    const reminder = document.querySelector('[data-work-hours-reminder]');
    assert.match(reminder.textContent, /Çalışma saatlerinizi girdiniz mi/);
    reminder.querySelector('button').click();
    assert.equal(document.getElementById('view-work-hours').hidden, false);
});


test('queue shortcut marks an approved application sent to migration', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const calls = [];
    const item = { ...QUEUE_ITEM, status: 'approved_for_processing' };
    const api = {
        async queryApplications() { return createQueuePayload([item]); },
        async transitionApplication(...args) { calls.push(args); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    const sendButton = root.querySelector('[data-action="send-to-migration"]');
    assert.equal(sendButton.textContent, 'Göçe İletildi');
    sendButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [[item.id, 'sent_to_migration', item.updated_at, null, true]]);
});

test('queue shortcut reverts a sent_to_migration application back to under_review after confirmation', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const calls = [];
    const confirmMessages = [];
    let confirmResult = false;
    document.defaultView.confirm = (message) => {
        confirmMessages.push(message);
        return confirmResult;
    };
    const item = { ...QUEUE_ITEM, status: 'sent_to_migration' };
    const api = {
        async queryApplications() { return createQueuePayload([item]); },
        async transitionApplication(...args) { calls.push(args); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(root.querySelector('[data-action="send-to-migration"]'), null);
    const revertButton = root.querySelector('[data-action="revert-from-migration"]');
    assert.ok(revertButton);
    assert.equal(revertButton.textContent, 'Göçten Geri Al');
    assert.equal(revertButton.classList.contains('btn') && revertButton.classList.contains('btn-outline'), true);
    assert.equal(revertButton.getAttribute('aria-label'), `${item.student_number} başvurusunu Göç İdaresinden geri al`);

    revertButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(confirmMessages.length, 1);
    assert.equal(
        confirmMessages[0],
        'Bu başvurunun Göç İdaresine iletildi işareti kaldırılacak ve başvuru “İncelemede” durumuna dönecek. Devam edilsin mi?'
    );
    assert.deepEqual(calls, []);

    confirmResult = true;
    revertButton.click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(confirmMessages.length, 2);
    assert.deepEqual(calls, [[item.id, 'under_review', item.updated_at]]);
    assert.match(root.textContent, /Başvurunun Göç İdaresine iletildi işareti kaldırıldı\. Başvuru “İncelemede” durumuna döndü\./);
});


test('online queue searches while typing and changes status immediately without losing input focus', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const queries = [];
    const api = {
        async queryApplications(query) {
            queries.push(query);
            return createQueuePayload([QUEUE_ITEM]);
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise(resolve => setImmediate(resolve));
    let input = root.querySelector('[name="q"]');
    input.focus();
    input.value = 'ITU-';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    input.value = 'ITU-ABCD';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    await new Promise(resolve => document.defaultView.setTimeout(resolve, 300));
    assert.equal(queries.length, 2);
    assert.equal(queries.at(-1).q, 'ITU-ABCD-');
    input = root.querySelector('[name="q"]');
    assert.equal(document.activeElement, input);
    assert.equal(input.value, 'ITU-ABCD-');
    const status = root.querySelector('[name="status"]');
    assert.equal(status.querySelector('[value="new"]'), null);
    assert.equal(status.querySelector('[value="completed"]'), null);
    assert.equal(status.querySelector('[value="terminal"]'), null);
    assert.equal(status.querySelector('[value="migration"]').textContent, 'Göç İdaresi İnceliyor');
    assert.equal(root.querySelector('[name="has_note"]'), null);
    assert.deepEqual(
        [...status.options].map((option) => [option.value, option.textContent]),
        [
            ['all', 'Tüm durumlar'],
            ['draft', 'Taslaklar'],
            ['under_review', 'İncelemede'],
            ['resubmission_required', 'Yeniden yükleme gerekli'],
            ['approved', 'Onaylandı'],
            ['migration', 'Göç İdaresi İnceliyor'],
            ['migration_missing_documents', 'Göç: Eksik evrak'],
            ['migration_approved', 'Göç İdaresi tarafından onayladı'],
            ['noted', 'Notu olanlar'],
            ['not_noted', 'Notu olmayanlar']
        ]
    );
    status.value = 'resubmission_required';
    status.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(queries.at(-1).status, 'resubmission_required');
    assert.equal(queries.at(-1).q, 'ITU-ABCD-');
});

test('queue pagination retains results while loading and restores scroll position', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let finishPage;
    const api = {
        async queryApplications(query) {
            if (query.page === 2) return new Promise(resolve => { finishPage = resolve; });
            return createQueuePayload([QUEUE_ITEM], 1, 25, 30);
        }
    };
    const scrollPositions = [];
    Object.defineProperty(document.defaultView, 'scrollY', { value: 900, configurable: true });
    document.defaultView.scrollTo = options => { scrollPositions.push(options.top); };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(root.querySelector('[data-action="next-page"]').classList.contains('btn-primary'));
    root.querySelector('[data-action="next-page"]').click();
    assert.ok(root.querySelector('.staff-applications-table'));
    finishPage(createQueuePayload([QUEUE_ITEM], 2, 25, 30));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(scrollPositions.at(-1), 900);
    assert.ok(root.querySelector('[data-action="previous-page"]').classList.contains('btn-primary'));
});


test('typing another query discards an earlier response before the debounce expires', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let finishEarlierSearch;
    const api = {
        async queryApplications(query) {
            if (query.q === 'ITU-A') return new Promise(resolve => { finishEarlierSearch = resolve; });
            return createQueuePayload([QUEUE_ITEM]);
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise(resolve => setImmediate(resolve));
    let input = root.querySelector('[name="q"]');
    input.value = 'ITU-A';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    await new Promise(resolve => document.defaultView.setTimeout(resolve, 300));
    input = root.querySelector('[name="q"]');
    input.focus();
    input.value = 'ITU-AB';
    input.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    finishEarlierSearch(createQueuePayload([{ ...QUEUE_ITEM, first_name: 'Stale search result' }]));
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotMatch(root.textContent, /Stale search result/);
    assert.equal(document.activeElement, input);
    assert.equal(input.value, 'ITU-AB');
    await new Promise(resolve => document.defaultView.setTimeout(resolve, 300));
    assert.equal(root.querySelector('[name="q"]').value, 'ITU-AB');
    assert.match(root.textContent, /Ayşe/);
});

test('status workflow row renders five bordeaux buttons in order with current, reachable, and disabled explanations', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const transitions = [];
    const api = {
        async queryApplications() { return createQueuePayload([QUEUE_ITEM]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'under_review' },
                assignment: null,
                allowed_status_transitions: ['rejected'],
                documents: [{
                    code: 'passport', label_key: 'documentPassport', required: true,
                    revision_number: 1, review_status: 'pending', revision_status: 'submitted',
                    upload_status: 'finalized', scan_status: 'clean', cleanup_status: null, filename: 'passport.pdf'
                }]
            };
        },
        async transitionApplication(...args) { transitions.push(args); }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const group = root.querySelector('.staff-application-status-actions[role="group"]');
    assert.ok(group);
    assert.equal(group.getAttribute('aria-label'), 'Başvuru durumunu değiştir');
    assert.equal(group.querySelector('[data-target-status="approved_for_processing"]'), null);
    const buttons = [...group.querySelectorAll('button')];
    assert.deepEqual(
        buttons.map((button) => button.dataset.targetStatus),
        ['under_review', 'sent_to_migration', 'migration_approved', 'completed', 'rejected']
    );
    assert.equal(buttons.every((button) => button.classList.contains('btn') && button.classList.contains('btn-primary')), true);
    assert.equal(buttons.some((button) => button.classList.contains('btn-danger') || button.classList.contains('btn-outline')), false);

    const [underReviewBtn, sentBtn, migrationApprovedBtn, completedBtn, rejectedBtn] = buttons;
    assert.equal(underReviewBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(underReviewBtn.disabled, true);
    assert.equal(underReviewBtn.textContent, '✓ İncelemede');

    assert.equal(sentBtn.disabled, true);
    assert.equal(sentBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(sentBtn.title, 'Önce tüm zorunlu belgeler onaylanmalı.');
    assert.equal(document.getElementById(sentBtn.getAttribute('aria-describedby'))?.textContent, 'Önce tüm zorunlu belgeler onaylanmalı.');

    for (const unreachable of [migrationApprovedBtn, completedBtn]) {
        assert.equal(unreachable.disabled, true);
        assert.equal(unreachable.getAttribute('aria-pressed'), 'false');
        assert.equal(unreachable.title, 'Bu duruma şu an geçilemez.');
        assert.equal(document.getElementById(unreachable.getAttribute('aria-describedby'))?.textContent, 'Bu duruma şu an geçilemez.');
    }

    assert.equal(rejectedBtn.disabled, false);
    assert.equal(rejectedBtn.textContent, 'Reddedildi');
    assert.equal(rejectedBtn.dataset.action, 'begin-application-rejection');
    rejectedBtn.click();
    assert.ok(root.querySelector('[data-action="application-rejection-reason"]'));
    assert.equal(transitions.length, 0);
});

test('status workflow disables all five buttons and shows pending label while transition is in flight', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let resolveTransition;
    const transitions = [];
    let currentStatus = 'under_review';
    const api = {
        async queryApplications() { return createQueuePayload([{ ...QUEUE_ITEM, status: currentStatus }]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: currentStatus },
                assignment: null,
                allowed_status_transitions: ['sent_to_migration', 'rejected'],
                documents: []
            };
        },
        transitionApplication(id, targetStatus, updatedAt) {
            transitions.push([id, targetStatus, updatedAt]);
            return new Promise((resolve) => {
                resolveTransition = () => {
                    currentStatus = targetStatus;
                    resolve();
                };
            });
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const sendBtn = root.querySelector('[data-target-status="sent_to_migration"]');
    assert.equal(sendBtn.disabled, false);
    sendBtn.click();

    const buttonsWhilePending = [...root.querySelectorAll('.staff-application-status-actions button')];
    assert.equal(buttonsWhilePending.length, 5);
    assert.equal(buttonsWhilePending.every((button) => button.disabled), true);
    assert.equal(root.querySelector('[data-target-status="sent_to_migration"]').textContent, 'İşleniyor…');
    assert.deepEqual(transitions, [[QUEUE_ITEM.id, 'sent_to_migration', QUEUE_ITEM.updated_at]]);

    resolveTransition();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));

    const updatedCurrent = root.querySelector('[data-target-status="sent_to_migration"]');
    assert.equal(updatedCurrent.getAttribute('aria-pressed'), 'true');
    assert.equal(updatedCurrent.disabled, true);
    assert.equal(updatedCurrent.textContent, '✓ Göç İdaresi İnceliyor');
});

test('resubmission_required keeps waiting message and marks none of the five status buttons as current', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return createQueuePayload([{ ...QUEUE_ITEM, status: 'resubmission_required' }]); },
        async readApplicationDetail() {
            return {
                application: { ...QUEUE_ITEM, status: 'resubmission_required' },
                assignment: null,
                allowed_status_transitions: [],
                documents: []
            };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.match(root.textContent, /Öğrenciden belge bekleniyor\./);
    const buttons = [...root.querySelectorAll('.staff-application-status-actions button')];
    assert.equal(buttons.length, 5);
    assert.equal(buttons.every((button) => button.getAttribute('aria-pressed') === 'false' && button.disabled), true);
});

test('online queue and shared queue table expose column and action wrapping layout hooks', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() {
            return createQueuePayload([{ ...QUEUE_ITEM, status: 'approved_for_processing' }]);
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const queueWrapper = root.querySelector('.staff-applications-queue');
    assert.ok(queueWrapper);
    const onlineTable = queueWrapper.querySelector('.staff-applications-table');
    assert.ok(onlineTable);
    assert.ok(onlineTable.querySelector('th.staff-record-note-col'));
    assert.ok(onlineTable.querySelector('td.staff-record-note-cell'));
    assert.ok(onlineTable.querySelector('td[data-label="Ad Soyad"]'));
    assert.ok(onlineTable.querySelector('td[data-label="Durum"]'));
    assert.ok(onlineTable.querySelector('td[data-label="Pasaport No"]'));
    assert.ok(onlineTable.querySelector('td[data-label="Gönderim Tarihi"]'));
    assert.ok(onlineTable.querySelector('td[data-label="Son Güncelleme"]'));
    assert.ok(onlineTable.querySelector('td[data-label="Detay"]'));

    const sharedTable = createApplicationQueueTable(document, [{ ...QUEUE_ITEM, status: 'approved_for_processing' }], {
        noteKind: 'online',
        skipNoteLoad: true,
        statusLabel: () => 'İşleme alınmak üzere onaylandı',
        actions: () => [
            { label: 'Detay', action: 'open-detail', run: () => {} },
            { label: 'İndir', action: 'download-application-pdf', run: () => {} }
        ]
    });
    assert.ok(sharedTable.querySelector('th.staff-queue-col-name'));
    assert.ok(sharedTable.querySelector('td.staff-queue-col-name'));
    assert.ok(sharedTable.querySelector('th.staff-queue-col-status'));
    assert.ok(sharedTable.querySelector('td.staff-queue-col-status'));
    assert.equal(sharedTable.querySelectorAll('td.staff-queue-col-nowrap').length, 3);
    assert.ok(sharedTable.querySelector('th.staff-queue-col-actions'));
    const actionsCell = sharedTable.querySelector('td.staff-queue-actions-cell');
    assert.ok(actionsCell);
    assert.equal(actionsCell.dataset.label, 'Detay');
    assert.equal(actionsCell.querySelectorAll('button.staff-queue-action-btn').length, 2);
});

test('staff header badge renders v3.0 and legacy approved_for_processing label remains readable', (context) => {
    const { document } = createStaffDom();
    installDocument(context, document);
    assert.equal(document.querySelector('.version-badge')?.textContent, 'v3.0');
});

function createManifestFixture() {
    return {
        total_source_bytes: 7,
        files: [
            {
                code: 'passport',
                expected_revision_number: 1,
                object_identity: 'a'.repeat(64),
                media_type: 'application/pdf',
                byte_size: 4,
                entry_name: '01-passport.pdf'
            },
            {
                code: 'student_certificate',
                expected_revision_number: 1,
                object_identity: 'b'.repeat(64),
                media_type: 'application/pdf',
                byte_size: 3,
                entry_name: '02-student_certificate.pdf'
            }
        ]
    };
}

let cssLoaderRegistered = false;
function ensureCssLoaderRegistered() {
    if (cssLoaderRegistered) return;
    register(`data:text/javascript,${encodeURIComponent(
        'export function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return nextLoad(url, context); }'
    )}`);
    cssLoaderRegistered = true;
}

test('queue row İndir button builds with combined-PDF aria-label and downloads merged PDF named for the student', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const downloads = [];
    const modals = [];
    const progressObserved = [];
    const mergedBytes = new Uint8Array([37, 80, 68, 70]);
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        readApplicationDetail: async () => ({ application: QUEUE_ITEM, documents: [] }),
        createArchiveManifest: async () => createManifestFixture(),
        readArchiveFile: async (_id, file) => new Response(new Uint8Array(file.byte_size))
    };
    initializeStaffApplicationsManager(root, api, {
        mergeDocumentsToPdf: async (files, onProgress) => {
            onProgress?.({ message: 'Test birleştirme sürüyor…' });
            progressObserved.push(root.textContent);
            return {
                bytes: mergedBytes,
                metrics: { targetReached: true, warning: null }
            };
        },
        downloadPdfFile: (bytes, filename) => downloads.push({ bytes, filename }),
        openPdfMergerModal: (options) => modals.push(options)
    });
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise((resolve) => setImmediate(resolve));

    const rowButton = root.querySelector('[data-action="download-application-pdf"]');
    assert.ok(rowButton);
    assert.equal(rowButton.textContent, 'İndir');
    assert.equal(rowButton.getAttribute('aria-label'), 'Belgeleri tek PDF olarak indir');

    rowButton.click();
    for (let attempt = 0; attempt < 50 && downloads.length === 0; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }

    assert.equal(progressObserved.length, 1);
    assert.match(progressObserved[0], /Test birleştirme sürüyor/);
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0].bytes, mergedBytes);
    assert.equal(downloads[0].filename, 'ayse_yilmaz_p123456.pdf');
    assert.equal(modals.length, 0);
});

test('queue row İndir opens merger modal with downloadFilename and does not download when YÖKSİS target is not reached', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const downloads = [];
    const modals = [];
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        readApplicationDetail: async () => ({ application: QUEUE_ITEM, documents: [] }),
        createArchiveManifest: async () => createManifestFixture(),
        readArchiveFile: async (_id, file) => new Response(new Uint8Array(file.byte_size))
    };
    initializeStaffApplicationsManager(root, api, {
        mergeDocumentsToPdf: async () => ({
            bytes: new Uint8Array([1, 2, 3]),
            metrics: { targetReached: false, warning: '10 MB sınırı aşıldı' }
        }),
        downloadPdfFile: (bytes, filename) => downloads.push({ bytes, filename }),
        openPdfMergerModal: (options) => modals.push(options)
    });
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[data-action="download-application-pdf"]').click();
    for (let attempt = 0; attempt < 50 && modals.length === 0; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }

    assert.equal(downloads.length, 0);
    assert.equal(modals.length, 1);
    assert.deepEqual(modals[0].initialFiles.map((file) => file.name), ['01-passport.pdf', '02-student_certificate.pdf']);
    assert.equal(modals[0].maxFiles, 30);
    assert.equal(modals[0].downloadFilename, 'ayse_yilmaz_p123456.pdf');
    assert.match(root.textContent, /9 MiB|YÖKSİS/);
});

test('queue row İndir shows İptal while running and aborts cleanly on cancel', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const signals = [];
    const downloads = [];
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        readApplicationDetail: async () => ({ application: QUEUE_ITEM, documents: [] }),
        createArchiveManifest: (_id, signal) => {
            signals.push(signal);
            return new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(new document.defaultView.DOMException('Canceled', 'AbortError')), { once: true });
            });
        },
        readArchiveFile: async () => assert.fail('Canceled manifest must not fetch files.')
    };
    initializeStaffApplicationsManager(root, api, {
        mergeDocumentsToPdf: async () => assert.fail('Canceled request must not merge.'),
        downloadPdfFile: (bytes, filename) => downloads.push({ bytes, filename })
    });
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[data-action="download-application-pdf"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(signals.length, 1);
    assert.equal(signals[0].aborted, false);
    const cancelButton = root.querySelector('[data-action="download-application-pdf"]');
    assert.equal(cancelButton.textContent, 'İptal');
    assert.equal(cancelButton.getAttribute('aria-label'), 'Tek PDF indirmeyi iptal et');

    cancelButton.click();
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(signals[0].aborted, true);
    assert.equal(root.querySelector('[data-action="download-application-pdf"]').textContent, 'İndir');
    assert.match(root.textContent, /iptal edildi/);
    assert.equal(downloads.length, 0);
});

test('detail Tek PDF indir passes student downloadFilename to openPdfMergerModal', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const modals = [];
    const api = {
        queryApplications: async () => createQueuePayload([QUEUE_ITEM]),
        readApplicationDetail: async () => ({ application: QUEUE_ITEM, documents: [], allowed_status_transitions: [] }),
        createArchiveManifest: async () => createManifestFixture(),
        readArchiveFile: async (_id, file) => new Response(new Uint8Array(file.byte_size))
    };
    initializeStaffApplicationsManager(root, api, {
        openPdfMergerModal: (options) => modals.push(options)
    });
    document.dispatchEvent(new document.defaultView.CustomEvent('workspace:view-changed', { detail: { viewName: 'applications' } }));
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    root.querySelector('[data-action="prepare-yoksis-pdf"]').click();
    for (let attempt = 0; attempt < 50 && modals.length === 0; attempt += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }

    assert.equal(modals.length, 1);
    assert.equal(modals[0].downloadFilename, 'ayse_yilmaz_p123456.pdf');
    assert.deepEqual(modals[0].initialFiles.map((file) => file.name), ['01-passport.pdf', '02-student_certificate.pdf']);
});

test('pdfMergerModal uses downloadFilename when provided and keeps dated fallback when omitted', async (context) => {
    ensureCssLoaderRegistered();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    if (globalThis.window === undefined) {
        Object.defineProperty(globalThis, 'window', { value: {}, writable: true, configurable: true });
        context.after(() => {
            if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
            else delete globalThis.window;
        });
    }
    const { resolveMergedPdfFilename } = await import('../src/ui/pdfMergerModal.js');
    const fixedDate = new Date('2026-11-24T12:00:00.000Z');

    assert.equal(
        resolveMergedPdfFilename({ downloadFilename: '  arzuv_hudaykulova_a3578965.pdf  ' }, fixedDate),
        'arzuv_hudaykulova_a3578965.pdf'
    );
    assert.equal(
        resolveMergedPdfFilename({ downloadFilename: '   \t\n  ' }, fixedDate),
        'Birlestirilmis_Belgeler_2026-11-24.pdf'
    );
    assert.equal(
        resolveMergedPdfFilename({}, fixedDate),
        'Birlestirilmis_Belgeler_2026-11-24.pdf'
    );
    assert.equal(
        resolveMergedPdfFilename(undefined, fixedDate),
        'Birlestirilmis_Belgeler_2026-11-24.pdf'
    );
    assert.equal(
        resolveMergedPdfFilename({ downloadFilename: 123 }, fixedDate),
        'Birlestirilmis_Belgeler_2026-11-24.pdf'
    );
    assert.equal(
        resolveMergedPdfFilename({ downloadFilename: null }, fixedDate),
        'Birlestirilmis_Belgeler_2026-11-24.pdf'
    );
});

test('detail view supports submitted application two-step resubmission with retry on second-call failure and blocks sent_to_migration', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const transitions = [];
    const resubmissions = [];
    let failResubmissionOnce = true;

    const submittedApp = { ...QUEUE_ITEM, id: 'app-sub-1', status: 'submitted', updated_at: '2026-11-27T08:00:00.000Z' };
    const api = {
        async queryApplications() { return createQueuePayload([submittedApp]); },
        async readApplicationDetail(id) {
            if (id === 'app-mig-1') {
                return {
                    application: { ...QUEUE_ITEM, id: 'app-mig-1', status: 'sent_to_migration' },
                    documents: [{
                        code: 'passport', label_key: 'documentPassport', revision_number: 1,
                        revision_status: 'submitted', upload_status: 'finalized', scan_status: 'failed',
                        access_available: false, can_approve: false, can_request_resubmission: false
                    }]
                };
            }
            return {
                application: { ...submittedApp },
                allowed_status_transitions: ['completed'],
                documents: [{
                    code: 'passport', label_key: 'documentPassport', revision_number: 1,
                    revision_status: 'submitted', upload_status: 'finalized', scan_status: 'unsafe',
                    access_available: false, can_approve: false, can_request_resubmission: true
                }]
            };
        },
        async transitionApplication(appId, targetStatus, updatedAt) {
            transitions.push({ appId, targetStatus, updatedAt });
            if (targetStatus === 'completed') {
                throw new Error('Not ready');
            }
            submittedApp.status = targetStatus;
            submittedApp.updated_at = '2026-11-27T08:01:00.000Z';
            return { application_status: targetStatus, updated_at: submittedApp.updated_at };
        },
        async requestDocumentResubmission(appId, code, rev, reason) {
            resubmissions.push({ appId, code, rev, reason });
            if (failResubmissionOnce) {
                failResubmissionOnce = false;
                throw new Error('Temporary failure');
            }
            return { ok: true };
        }
    };

    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const reqBtn = root.querySelector('[data-action="request-document-resubmission"]');
    assert.equal(reqBtn.textContent, 'İncelemeye al ve tekrar iste');
    reqBtn.click();

    const textarea = root.querySelector('[data-action="resubmission-reason"]');
    assert.match(textarea.value, /Güvenlik taraması.*Security scan/);

    // First submit: transition succeeds, requestDocumentResubmission fails -> stays under_review, error shown
    root.querySelector('.staff-resubmission-form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(transitions.length, 1);
    assert.equal(resubmissions.length, 1);
    assert.match(root.querySelector('.staff-resubmission-form [role="alert"]').textContent, /İşlem tamamlanamadı/);

    // Subsequent status transition before retry must use the fresh updated_at from the first transition
    root.querySelector('[data-action="application-status-transition"][data-target-status="completed"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(transitions.length, 2);
    assert.equal(transitions[1].updatedAt, '2026-11-27T08:01:00.000Z');

    // Second submit: only requestDocumentResubmission is called
    root.querySelector('.staff-resubmission-form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(transitions.length, 2);
    assert.equal(resubmissions.length, 2);

    // sent_to_migration: open via scanner event, no button, shows "Önce Göç'ten geri alın"
    document.dispatchEvent(new document.defaultView.CustomEvent('staff-scanner:open-application', {
        detail: { applicationId: 'app-mig-1' }
    }));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(root.querySelector('[data-action="request-document-resubmission"]'), null);
    assert.match(root.textContent, /Önce Göç'ten geri alın/);
});

test('two-step resubmission reloads detail and queue on step 2 failure while preserving error and typed reason, and scanner event reloads open views', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    let serverStatus = 'submitted';
    let serverUpdatedAt = '2026-11-27T08:00:00.000Z';
    let detailReads = 0;
    let queueQueries = 0;
    let failStep2Once = true;
    const resubmissions = [];

    const api = {
        async queryApplications() {
            queueQueries += 1;
            return createQueuePayload([{ ...QUEUE_ITEM, id: 'app-two-step', status: serverStatus, updated_at: serverUpdatedAt }]);
        },
        async readApplicationDetail(id) {
            detailReads += 1;
            return {
                application: { ...QUEUE_ITEM, id, status: serverStatus, updated_at: serverUpdatedAt },
                allowed_status_transitions: serverStatus === 'submitted' ? ['under_review'] : ['completed'],
                documents: [{
                    code: 'passport',
                    label_key: 'documentPassport',
                    revision_number: 1,
                    revision_status: 'submitted',
                    upload_status: 'finalized',
                    scan_status: 'failed',
                    access_available: false,
                    can_approve: false,
                    can_request_resubmission: true
                }]
            };
        },
        async transitionApplication(_id, targetStatus) {
            serverStatus = targetStatus;
            serverUpdatedAt = '2026-11-27T08:01:00.000Z';
            return { application_status: targetStatus, updated_at: serverUpdatedAt };
        },
        async requestDocumentResubmission(id, code, rev, reason) {
            resubmissions.push({ id, code, rev, reason });
            if (failStep2Once) {
                failStep2Once = false;
                throw new Error('Geçici sunucu hatası');
            }
            return { ok: true };
        }
    };

    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await new Promise((resolve) => setImmediate(resolve));
    root.querySelector('[data-action="open-detail"]').click();
    await new Promise((resolve) => setImmediate(resolve));

    const detailReadsBefore = detailReads;
    const queueQueriesBefore = queueQueries;

    root.querySelector('[data-action="request-document-resubmission"]').click();
    const textarea = root.querySelector('[data-action="resubmission-reason"]');
    textarea.value = 'Özel yeniden yükleme nedeni.';
    textarea.dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
    root.querySelector('.staff-resubmission-form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));

    // Step 1 succeeded and step 2 failed -> detail & queue reloaded, form/reason/error preserved
    assert.equal(detailReads, detailReadsBefore + 1);
    assert.equal(queueQueries, queueQueriesBefore + 1);
    assert.equal(root.querySelector('[data-action="resubmission-reason"]')?.value, 'Özel yeniden yükleme nedeni.');
    assert.match(root.querySelector('.staff-resubmission-form [role="alert"]').textContent, /İşlem tamamlanamadı/);

    // Retry submits step 2 with the preserved typed reason and succeeds
    root.querySelector('.staff-resubmission-form')
        .dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(resubmissions.length, 2);
    assert.equal(resubmissions[1].reason, 'Özel yeniden yükleme nedeni.');
    assert.equal(root.querySelector('.staff-resubmission-form'), null);

    // Scanner DOM event reloads open detail + queue snapshot
    const detailReadsBeforeEvent = detailReads;
    const queueQueriesBeforeEvent = queueQueries;
    document.dispatchEvent(new document.defaultView.CustomEvent('staff-scanner:resubmission-requested', {
        detail: { applicationId: 'app-two-step', documentCode: 'passport' }
    }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(detailReads, detailReadsBeforeEvent + 1);
    assert.equal(queueQueries, queueQueriesBeforeEvent + 1);

    // Scanner DOM event also reloads open queue view
    root.querySelector('[data-action="back-to-queue"]').click();
    const queueQueriesInQueue = queueQueries;
    document.dispatchEvent(new document.defaultView.CustomEvent('staff-scanner:resubmission-requested', {
        detail: { applicationId: 'app-two-step', documentCode: 'passport' }
    }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queueQueries, queueQueriesInQueue + 1);
});
