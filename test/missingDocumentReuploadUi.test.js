import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initializeApplicationTracking } from '../src/public/applicationTracking.js';
import { MISSING_DOCUMENT_MESSAGES, MISSING_DOCUMENTS_OFFICE_ADDRESS } from '../src/public/i18n/missing-document-messages.js';
import { SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import {
    createMissingDocumentDetailBanner,
    openMissingDocumentDialog
} from '../src/staff/missingDocumentDialog.js';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');

function createTrackingDom(locale = 'tr') {
    const dom = new JSDOM(
        `<!doctype html><html lang="${locale}" dir="${locale === 'ar' ? 'rtl' : 'ltr'}"><body><main><div id="application-tracking"></div></main></body></html>`,
        { url: 'https://portal.test/basvurum/' }
    );
    return {
        dom,
        document: dom.window.document,
        root: dom.window.document.querySelector('#application-tracking')
    };
}

function setupStaffDom(context) {
    const dom = new JSDOM(STAFF_HTML, { url: 'https://portal.test/yetkili/' });
    const { document } = dom.window;
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
    context.after(() => {
        if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
        else delete globalThis.document;
        dom.window.close();
    });
    return { dom, document };
}

async function flush() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
}

function installFakeFetch(context, handler) {
    const previousFetch = globalThis.fetch;
    globalThis.fetch = handler;
    context.after(() => {
        if (previousFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = previousFetch;
    });
}

function createJsonResponse(payload, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        async json() {
            return payload;
        }
    };
}

test('missing-document-messages.js defines upload status, office-only, and review strings in all 5 locales', () => {
    for (const locale of SUPPORTED_LOCALES) {
        const msg = MISSING_DOCUMENT_MESSAGES[locale];
        assert.ok(msg.missingDocumentsBodyWithUpload, `${locale} missing missingDocumentsBodyWithUpload`);
        assert.ok(msg.missingDocumentsOfficeOnlyNote, `${locale} missing missingDocumentsOfficeOnlyNote`);
        assert.ok(msg.missingDocumentsStatusNotUploaded, `${locale} missing missingDocumentsStatusNotUploaded`);
        assert.ok(msg.missingDocumentsStatusPendingScan, `${locale} missing missingDocumentsStatusPendingScan`);
        assert.ok(msg.missingDocumentsStatusUploaded, `${locale} missing missingDocumentsStatusUploaded`);
    }
});

for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
    test(`student tracking renders upload controls in ${locale} (RTL for ar) with 3 statuses, keeps deadline/hours/address, and excludes Göç/Diğer`, async () => {
        const { dom, root } = createTrackingDom(locale);
        try {
            const msg = MISSING_DOCUMENT_MESSAGES[locale];
            const api = {
                async accessApplicationWithReference() { return {}; },
                async readCurrentApplicationTracking() {
                    return {
                        application: {
                            student_number: '20260001',
                            reference_number: 'ITU-7K9M-4X2P',
                            status: 'sent_to_migration',
                            application_type: 'initial',
                            created_at: '2026-11-01T10:00:00.000Z',
                            updated_at: '2026-12-09T10:00:00.000Z',
                            submitted_at: '2026-11-02T10:00:00.000Z',
                            missingDocuments: {
                                documents: [
                                    { label: 'Pasaport ve Vize', code: 'passport', uploadable: true, uploadStatus: 'not_uploaded' },
                                    { label: 'Öğrenci belgesi', code: 'student_certificate', uploadable: true, uploadStatus: 'pending_scan', uploadedAt: '2026-12-09T13:00:00.000Z' },
                                    { label: 'Sağlık sigortası', code: 'health_insurance', uploadable: true, uploadStatus: 'uploaded', uploadedAt: '2026-12-09T12:00:00.000Z' },
                                    { label: 'AKTİF ÖĞRENCİ BELGESİ' },
                                    { label: 'Islak imzalı dilekçe' }
                                ],
                                deadline: '2026-12-25',
                                uploadableCodes: ['passport', 'student_certificate', 'health_insurance']
                            }
                        },
                        documents: [
                            { code: 'passport', label_key: 'documentPassport', required: true, status: 'approved', filename: 'passport.pdf' },
                            { code: 'student_certificate', label_key: 'documentStudentCertificate', required: true, status: 'waiting_review', filename: 'cert.pdf' },
                            { code: 'health_insurance', label_key: 'documentHealthInsurance', required: true, status: 'waiting_review', filename: 'ins.pdf' }
                        ]
                    };
                },
                async readCurrentResubmissionEligibility() {
                    return {
                        documents: [
                            { code: 'passport', label_key: 'documentPassport', description_key: 'documentPassportHelp', mode: 'missing_document_case', accepted_media_types: ['application/pdf'], max_byte_size: 1024 * 1024 },
                            { code: 'student_certificate', label_key: 'documentStudentCertificate', description_key: 'documentStudentCertificateHelp', mode: 'missing_document_case', accepted_media_types: ['application/pdf'], max_byte_size: 1024 * 1024 },
                            { code: 'health_insurance', label_key: 'documentHealthInsurance', description_key: 'documentHealthInsuranceHelp', mode: 'missing_document_case', accepted_media_types: ['application/pdf'], max_byte_size: 1024 * 1024 }
                        ]
                    };
                },
                async createResubmissionUploadIntent() { return {}; },
                async finalizeResubmissionUpload() { return {}; },
                async putStudentDocumentDirect() {}
            };

            await initializeApplicationTracking(root, api);
            root.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
            root.querySelector('input[name="student_number"]').value = '20260001';
            root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
            await flush();

            const block = root.querySelector('[data-missing-documents-block="true"]');
            assert.ok(block);
            assert.equal(block.dir, locale === 'ar' ? 'rtl' : 'ltr');
            // With an upload button the body says "upload here or bring to the office" (approved 2026-12-09).
            assert.equal(block.querySelector('.tracking-missing-documents-body')?.textContent, msg.missingDocumentsBodyWithUpload);
            assert.match(block.querySelector('.tracking-missing-documents-body')?.textContent, /09:00.*18:00/);
            assert.equal(block.querySelectorAll('.tracking-missing-documents-body').length, 1, 'no second, contradicting sentence');
            assert.ok(block.querySelector('.tracking-missing-documents-deadline'));
            assert.ok(block.textContent.includes(MISSING_DOCUMENTS_OFFICE_ADDRESS));

            // Exactly 3 upload controls in the missing-doc block, and 0 duplicated in the lower document list.
            assert.equal(block.querySelectorAll('input[type="file"]').length, 3);
            assert.equal(root.querySelector('.tracking-documents-section').querySelectorAll('input[type="file"]').length, 0);

            // Check the 3 localized statuses.
            const passportItem = block.querySelector('[data-missing-doc-item="passport"]');
            const certItem = block.querySelector('[data-missing-doc-item="student_certificate"]');
            const insItem = block.querySelector('[data-missing-doc-item="health_insurance"]');
            assert.equal(passportItem.querySelector('.document-upload-status')?.textContent, msg.missingDocumentsStatusNotUploaded);
            assert.equal(certItem.querySelector('.document-upload-status')?.textContent, msg.missingDocumentsStatusPendingScan);
            assert.equal(insItem.querySelector('.document-upload-status')?.textContent, msg.missingDocumentsStatusUploaded);

            // Göç and Diğer entries have NO upload control and show office-only note.
            const officeOnlyItems = [...block.querySelectorAll('[data-missing-doc-uploadable="false"]')];
            assert.equal(officeOnlyItems.length, 2);
            assert.ok(officeOnlyItems[0].textContent.includes('AKTİF ÖĞRENCİ BELGESİ'));
            assert.ok(officeOnlyItems[0].textContent.includes(msg.missingDocumentsOfficeOnlyNote));
            assert.equal(officeOnlyItems[0].querySelector('input[type="file"]'), null);
            assert.ok(officeOnlyItems[1].textContent.includes('Islak imzalı dilekçe'));
            assert.equal(officeOnlyItems[1].querySelector('input[type="file"]'), null);
        } finally {
            dom.window.close();
        }
    });
}

test('uploading a missing document in under_review refreshes status to pending_scan while keeping case open', async () => {
    const { dom, root } = createTrackingDom('tr');
    try {
        let uploaded = false;
        let intentCode = null;
        let finalizedIntentId = null;

        const api = {
            async accessApplicationWithReference() { return {}; },
            async readCurrentApplicationTracking() {
                return {
                    application: {
                        student_number: '20260001',
                        reference_number: 'ITU-7K9M-4X2P',
                        status: 'under_review',
                        application_type: 'initial',
                        created_at: '2026-11-01T10:00:00.000Z',
                        updated_at: '2026-12-09T10:00:00.000Z',
                        submitted_at: '2026-11-02T10:00:00.000Z',
                        missingDocuments: {
                            documents: [
                                {
                                    label: 'Pasaport ve Vize',
                                    code: 'passport',
                                    uploadable: true,
                                    uploadStatus: uploaded ? 'pending_scan' : 'not_uploaded',
                                    ...(uploaded ? { uploadedAt: '2026-12-09T13:05:00.000Z' } : {})
                                }
                            ],
                            deadline: '2026-12-25',
                            uploadableCodes: ['passport']
                        }
                    },
                    documents: [
                        { code: 'passport', label_key: 'documentPassport', required: true, status: 'waiting_review', filename: 'passport.pdf' }
                    ]
                };
            },
            async readCurrentResubmissionEligibility() {
                return {
                    documents: [{
                        code: 'passport',
                        label_key: 'documentPassport',
                        description_key: 'documentPassportHelp',
                        mode: 'missing_document_case',
                        accepted_media_types: ['application/pdf'],
                        max_byte_size: 1024 * 1024
                    }]
                };
            },
            async createResubmissionUploadIntent(code) {
                intentCode = code;
                return { upload: { intent_id: 'missing-doc-intent-1', method: 'PUT', url: 'https://r2.invalid/obj', required_headers: {} } };
            },
            async putStudentDocumentDirect() {},
            async finalizeResubmissionUpload(intentId) {
                finalizedIntentId = intentId;
                uploaded = true;
                return { code: 'passport', revision_number: 2, upload_status: 'finalized', scan_status: 'pending' };
            }
        };

        await initializeApplicationTracking(root, api);
        root.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
        root.querySelector('input[name="student_number"]').value = '20260001';
        root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await flush();

        const blockBefore = root.querySelector('[data-missing-documents-block="true"]');
        assert.equal(blockBefore.querySelector('.document-upload-status')?.textContent, 'Yeni dosya bekleniyor');

        const input = blockBefore.querySelector('input[type="file"]');
        Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'passport-new.pdf', type: 'application/pdf', size: 120 }] });
        input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
        await flush();

        assert.equal(intentCode, 'passport');
        assert.equal(finalizedIntentId, 'missing-doc-intent-1');

        const blockAfter = root.querySelector('[data-missing-documents-block="true"]');
        assert.ok(blockAfter, 'Missing-documents block must remain open after student upload');
        assert.equal(blockAfter.querySelector('.document-upload-status')?.textContent, 'Yüklendi — ofis tarafından incelenecektir');
        assert.equal(blockAfter.querySelector('[data-missing-doc-item="passport"]')?.dataset.missingDocUploadStatus, 'pending_scan');
    } finally {
        dom.window.close();
    }
});

test('physical tracking never renders upload controls even when a requirement code is present', async () => {
    const { dom, root } = createTrackingDom('tr');
    try {
        await initializeApplicationTracking(root, {
            async lookupPhysicalApplicationTracking(reference) {
                return {
                    found: true,
                    tracking_reference: reference,
                    office_status: 'under_review',
                    application_date: '2026-12-01',
                    updated_at: '2026-12-09T10:00:00.000Z',
                    missingDocuments: {
                        documents: [{ label: 'Pasaport ve Vize', code: 'passport' }],
                        deadline: '2026-12-25'
                    }
                };
            }
        });
        root.querySelector('input[name="reference_number"]').value = 'ITU-26-ABCDEFG';
        root.querySelector('input[name="student_number"]').value = '20260001';
        root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await flush();

        const block = root.querySelector('[data-missing-documents-block="true"]');
        assert.ok(block);
        assert.equal(block.querySelector('input[type="file"]'), null);
        assert.equal(block.querySelector('[data-missing-doc-review-note]'), null);
    } finally {
        dom.window.close();
    }
});

test('staff detail banner, missing-document dialog, and normal document list show student upload timestamps per case code', async (context) => {
    const { document } = setupStaffDom(context);
    const uploadedAt = '2026-12-09T13:05:00.000Z'; // 09.12.2026 16:05 Europe/Istanbul
    const summaryPayload = {
        record: {
            kind: 'online',
            id: 'app-001',
            fullName: 'Ayşe Yılmaz',
            applicationCode: 'ITU-7K9M-4X2P',
            nationality: 'Türkiye',
            status: 'sent_to_migration'
        },
        suggestedLanguage: 'tr',
        phoneStatus: { ok: true, issue: null },
        gocDocuments: [],
        gocNote: null,
        gocDeadline: null,
        requirementDocuments: [
            { code: 'passport', labels: { tr: 'Pasaport ve Vize', en: 'Passport and Visa', ru: 'Паспорт и виза', tk: 'Pasport we wiza', ar: 'جواز السفر والتأشيرة' } },
            { code: 'student_certificate', labels: { tr: 'Öğrenci belgesi', en: 'Student certificate', ru: 'Справка об обучении', tk: 'Talyp kepilnamasy', ar: 'شهادة الطالب' } }
        ],
        openCase: {
            id: 'case-open-1',
            recordKind: 'online',
            recordId: 'app-001',
            openedAt: '2026-12-09T10:00:00.000Z',
            openedByStaffName: 'Ayşe Görevli',
            deadline: '2026-12-20',
            lastMessageAt: '2026-12-09T10:00:00.000Z',
            documents: [
                { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize', uploadedAt, scanStatus: 'clean' },
                { source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi', uploadedAt: null },
                { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }
            ]
        },
        history: [{
            id: 'msg-1',
            caseId: 'case-open-1',
            createdAt: '2026-12-09T10:00:00.000Z',
            staffName: 'Ayşe Görevli',
            language: 'tr',
            documentCount: 3,
            documents: [
                { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' },
                { source: 'requirement', code: 'student_certificate', label: 'Öğrenci belgesi' },
                { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' }
            ],
            otherText: '',
            deadline: '2026-12-20'
        }],
        reminder: { dueMark: null, nextMark: 1, daysSince: 0 },
        recentlySent: true
    };

    // 1. Detail banner shows badge and per-code upload status.
    const banner = createMissingDocumentDetailBanner(document, summaryPayload);
    assert.ok(banner);
    assert.equal(banner.querySelector('[data-missing-doc-student-uploaded="true"]')?.textContent, 'Öğrenci yükledi');
    assert.equal(
        banner.querySelector('[data-missing-doc-upload-code="passport"]')?.textContent,
        'Pasaport ve Vize — Öğrenci yükledi · 09.12.2026 16:05'
    );
    assert.equal(
        banner.querySelector('[data-missing-doc-upload-code="student_certificate"]')?.textContent,
        'Öğrenci belgesi — Henüz yüklenmedi'
    );

    // 2. Dialog shows open-case upload summary, checkbox badge, and history annotation.
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        fetcher: async () => createJsonResponse(summaryPayload)
    });
    await handle.ready;
    const dialog = document.querySelector('dialog.missing-doc-dialog');
    assert.ok(dialog.querySelector('[data-missing-doc-open-summary="true"]'));
    assert.match(
        dialog.querySelector('[data-missing-doc-open-summary="true"]').textContent,
        /Pasaport ve Vize — Öğrenci yükledi · 09\.12\.2026 16:05/
    );
    assert.match(
        dialog.querySelector('[data-missing-doc-open-summary="true"]').textContent,
        /Öğrenci belgesi — Henüz yüklenmedi/
    );
    assert.equal(
        dialog.querySelector('[data-missing-doc-uploaded-badge="passport"]')?.textContent,
        'Öğrenci yükledi · 09.12.2026 16:05'
    );
    assert.equal(dialog.querySelector('[data-missing-doc-uploaded-badge="student_certificate"]'), null);
    assert.match(
        dialog.querySelector('[data-missing-doc-history="true"]').textContent,
        /Pasaport ve Vize \(Öğrenci yükledi · 09\.12\.2026 16:05\)/
    );
    handle.close();

    // 3. Normal staff document list in applicationsManager shows student upload notice on the passport card.
    installFakeFetch(context, async () => createJsonResponse({ notes: {} }));
    const root = document.getElementById('staff-applications-manager');
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, {
        async queryApplications() {
            return {
                items: [{
                    id: 'app-001', passport_number: 'P1', first_name: 'Ayşe', last_name: 'Yılmaz',
                    application_type: 'initial', status: 'sent_to_migration',
                    submitted_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-12-09T13:05:00.000Z',
                    missingDocumentOpen: true, missingDocumentReminder: null
                }],
                pagination: { page: 1, page_size: 25, total_items: 1, total_pages: 1 }
            };
        },
        async readApplicationDetail() {
            return {
                application: {
                    id: 'app-001', reference_number: 'ITU-7K9M-4X2P', student_number: '20260001',
                    first_name: 'Ayşe', last_name: 'Yılmaz', status: 'sent_to_migration',
                    application_type: 'initial', submitted_at: '2026-11-01T10:00:00.000Z',
                    updated_at: '2026-12-09T13:05:00.000Z'
                },
                allowed_status_transitions: [],
                documents: [
                    { code: 'passport', label_key: 'documentPassport', required: true, revision_number: 2, review_status: 'pending', revision_status: 'submitted', upload_status: 'finalized', scan_status: 'clean', cleanup_status: 'none', filename: 'passport-new.pdf', access_available: true },
                    { code: 'student_certificate', label_key: 'documentStudentCertificate', required: true, revision_number: 1, review_status: 'approved', revision_status: 'approved', upload_status: 'finalized', scan_status: 'clean', cleanup_status: 'none', filename: 'cert.pdf', access_available: true }
                ]
            };
        },
        async readMissingDocuments() {
            return summaryPayload;
        }
    });
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await flush();
    root.querySelector('[data-action="open-detail"]').click();
    await flush();

    assert.equal(
        root.querySelector('[data-missing-doc-student-upload="passport"]')?.textContent,
        'Öğrenci yükledi · 09.12.2026 16:05'
    );
    assert.equal(root.querySelector('[data-missing-doc-student-upload="student_certificate"]'), null);
});
