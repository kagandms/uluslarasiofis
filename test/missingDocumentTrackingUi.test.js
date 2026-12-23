import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initializeApplicationTracking } from '../src/public/applicationTracking.js';
import { createPhysicalTrackingPanel } from '../src/public/physical-application-tracking.js';
import { MISSING_DOCUMENT_MESSAGES, MISSING_DOCUMENTS_OFFICE_ADDRESS } from '../src/public/i18n/missing-document-messages.js';
import { getRequirementDocumentLabels } from '../src/shared/missingDocumentMessage.js';
import { SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';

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

function createTrackingDto(applicationOverrides = {}) {
    return {
        application: {
            student_number: '20260001',
            reference_number: 'ITU-7K9M-4X2P',
            status: 'sent_to_migration',
            application_type: 'initial',
            created_at: '2026-11-01T10:00:00.000Z',
            updated_at: '2026-12-01T10:00:00.000Z',
            submitted_at: '2026-11-02T10:00:00.000Z',
            ...applicationOverrides
        },
        documents: []
    };
}

async function flush() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
}

test('missing-document-messages.js provides all 5 languages with the official address', () => {
    for (const locale of SUPPORTED_LOCALES) {
        const entry = MISSING_DOCUMENT_MESSAGES[locale];
        assert.ok(entry, `Missing locale ${locale}`);
        assert.ok(entry.missingDocumentsTitle);
        assert.ok(entry.missingDocumentsBody);
        assert.match(entry.missingDocumentsBody, /09:00.*18:00/);
        assert.ok(entry.missingDocumentsDeadlineLabel);
        assert.ok(entry.missingDocumentsAddressLabel);
        assert.equal(entry.missingDocumentsAddressValue, 'Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul');
    }
    assert.equal(MISSING_DOCUMENTS_OFFICE_ADDRESS, 'Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul');
});

for (const locale of ['tr', 'en', 'ru', 'tk', 'ar']) {
    test(`online tracking renders missingDocuments block in ${locale} with and without deadline`, async () => {
        const { dom, document, root } = createTrackingDom(locale);
        try {
            let withDeadline = true;
            const api = {
                async accessApplicationWithReference() { return {}; },
                async readCurrentApplicationTracking() {
                    return createTrackingDto({
                        missingDocuments: {
                            documents: [
                                { label: 'Pasaport ve Vize', code: 'passport' },
                                { label: 'Parmak izi', code: 'fingerprint' },
                                { label: 'AKTİF ÖĞRENCİ BELGESİ' }
                            ],
                            deadline: withDeadline ? '2026-12-20' : null
                        }
                    });
                }
            };

            await initializeApplicationTracking(root, api);
            root.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
            root.querySelector('input[name="student_number"]').value = '20260001';
            root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
            await flush();

            const block = root.querySelector('[data-missing-documents-block="true"]');
            assert.ok(block);
            assert.equal(block, root.firstElementChild, 'missing documents are asked for before the application details');
            assert.equal(block.dir, locale === 'ar' ? 'rtl' : 'ltr');
            assert.equal(block.querySelector('.tracking-missing-documents-title')?.textContent, MISSING_DOCUMENT_MESSAGES[locale].missingDocumentsTitle);
            assert.equal(block.querySelector('.tracking-missing-documents-body')?.textContent, MISSING_DOCUMENT_MESSAGES[locale].missingDocumentsBody);
            assert.ok(block.textContent.includes('AKTİF ÖĞRENCİ BELGESİ'));
            assert.ok(block.textContent.includes(getRequirementDocumentLabels('fingerprint')[locale]));
            assert.ok(block.textContent.includes('Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul'));
            assert.ok(block.querySelector('.tracking-missing-documents-deadline'));
            assert.ok(block.textContent.includes('2026') || block.textContent.includes('٢٠٢٦'));

            if (locale === 'tr') {
                assert.ok(block.textContent.includes('Pasaport ve Vize'));
            } else if (locale === 'en') {
                assert.ok(block.textContent.includes('Passport and Visa'));
            } else if (locale === 'ru') {
                assert.ok(block.textContent.includes('Паспорт и виза'));
            } else if (locale === 'tk') {
                assert.ok(block.textContent.includes('Pasport we wiza'));
            } else if (locale === 'ar') {
                assert.ok(block.textContent.includes('جواز السفر والتأشيرة'));
            }

            // Without deadline
            withDeadline = false;
            const { dom: dom2, document: doc2, root: root2 } = createTrackingDom(locale);
            try {
                await initializeApplicationTracking(root2, api);
                root2.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
                root2.querySelector('input[name="student_number"]').value = '20260001';
                root2.querySelector('.tracking-lookup-form').dispatchEvent(new dom2.window.Event('submit', { bubbles: true, cancelable: true }));
                await flush();

                const blockNoDeadline = root2.querySelector('[data-missing-documents-block="true"]');
                assert.ok(blockNoDeadline);
                assert.equal(blockNoDeadline.querySelector('.tracking-missing-documents-deadline'), null);
                assert.ok(blockNoDeadline.textContent.includes('Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul'));
            } finally {
                dom2.window.close();
            }
        } finally {
            dom.window.close();
        }
    });
}

test('online tracking suppresses migration_missing_documents when missingDocuments is present, and preserves it when absent', async () => {
    const { dom, root } = createTrackingDom('tr');
    try {
        let includeNew = true;
        const api = {
            async accessApplicationWithReference() { return {}; },
            async readCurrentApplicationTracking() {
                return createTrackingDto({
                    status: 'sent_to_migration',
                    migration_missing_documents: true,
                    migration_missing_deadline: '2026-12-20',
                    ...(includeNew ? {
                        missingDocuments: {
                            documents: [{ label: '<script>xss</script>Sağlık Sigortası' }],
                            deadline: '2026-12-20'
                        }
                    } : {})
                });
            }
        };

        await initializeApplicationTracking(root, api);
        root.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
        root.querySelector('input[name="student_number"]').value = '20260001';
        root.querySelector('.tracking-lookup-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await flush();

        // Both present -> only new block rendered, no script injection
        assert.equal(root.querySelectorAll('[data-missing-documents-block="true"]').length, 1);
        assert.equal(root.querySelector('.tracking-migration-missing-notice'), null);
        assert.equal(root.querySelector('script'), null);
        assert.ok(root.textContent.includes('<script>xss</script>Sağlık Sigortası'));

        // Only legacy migration_missing_documents -> preserved (re-mount lookup form since view transitioned to ready)
        includeNew = false;
        const { dom: dom2, root: root2 } = createTrackingDom('tr');
        try {
            await initializeApplicationTracking(root2, api);
            root2.querySelector('input[name="reference_number"]').value = 'ITU-7K9M-4X2P';
            root2.querySelector('input[name="student_number"]').value = '20260001';
            root2.querySelector('.tracking-lookup-form').dispatchEvent(new dom2.window.Event('submit', { bubbles: true, cancelable: true }));
            await flush();

            assert.equal(root2.querySelector('[data-missing-documents-block="true"]'), null);
            assert.ok(root2.querySelector('.tracking-migration-missing-notice'));
        } finally {
            dom2.window.close();
        }
    } finally {
        dom.window.close();
    }
});

test('shared physical lookup and standalone physical tracking panel render missingDocuments without duplicating migration_missing_documents', async (context) => {
    // 1. Shared ITU lookup in applicationTracking.js
    const { dom: dom1, root: root1 } = createTrackingDom('en');
    try {
        await initializeApplicationTracking(root1, {
            async lookupPhysicalApplicationTracking(reference) {
                return {
                    found: true,
                    tracking_reference: reference,
                    office_status: 'sent_to_migration',
                    migration_missing_documents: true,
                    migration_missing_deadline: '2026-12-22',
                    missingDocuments: {
                        documents: [{ label: 'Pasaport ve Vize', code: 'passport' }],
                        deadline: '2026-12-22'
                    },
                    application_date: '2026-11-15',
                    updated_at: '2026-12-01T10:00:00.000Z'
                };
            }
        });
        root1.querySelector('input[name="reference_number"]').value = 'ITU-26-ABCDEFG';
        root1.querySelector('input[name="student_number"]').value = '20260001';
        root1.querySelector('.tracking-lookup-form').dispatchEvent(new dom1.window.Event('submit', { bubbles: true, cancelable: true }));
        await flush();

        const block1 = root1.querySelector('[data-missing-documents-block="true"]');
        assert.ok(block1);
        assert.equal(root1.querySelector('.tracking-migration-missing-notice'), null);
        assert.ok(block1.textContent.includes('Missing documents'));
        assert.ok(block1.textContent.includes('Passport and Visa'));
        assert.ok(block1.textContent.includes('Prof. Dr. Muammer Aksoy Cad. No:10, Kazlıçeşme, Zeytinburnu/İstanbul'));
    } finally {
        dom1.window.close();
    }

    // 2. Standalone physical tracking panel (physical-application-tracking.js)
    const dom2 = new JSDOM('<!doctype html><html lang="ar" dir="rtl"><body><main id="host"></main></body></html>', {
        url: 'https://portal.test/'
    });
    const previousFetch = globalThis.fetch;
    let returnNewBlock = true;
    globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        async json() {
            return {
                found: true,
                tracking_reference: 'ITU-26-ABCDEFG',
                office_status: 'sent_to_migration',
                migration_missing_documents: true,
                migration_missing_deadline: '2026-12-22',
                ...(returnNewBlock ? {
                    missingDocuments: {
                        documents: [{ label: 'Pasaport ve Vize', code: 'passport' }],
                        deadline: '2026-12-22'
                    }
                } : {}),
                application_date: '2026-11-15',
                updated_at: '2026-12-01T10:00:00.000Z'
            };
        }
    });
    context.after(() => {
        if (previousFetch === undefined) delete globalThis.fetch;
        else globalThis.fetch = previousFetch;
        dom2.window.close();
    });

    const panel = createPhysicalTrackingPanel(dom2.window.document);
    dom2.window.document.getElementById('host').append(panel);
    panel.querySelector('input[name="tracking_reference"]').value = 'ITU-26-ABCDEFG';
    panel.querySelector('form').dispatchEvent(new dom2.window.Event('submit', { bubbles: true, cancelable: true }));
    await flush();

    const block2 = panel.querySelector('[data-missing-documents-block="true"]');
    assert.ok(block2);
    assert.equal(block2.dir, 'rtl');
    assert.equal(panel.querySelector('.tracking-migration-missing-notice'), null);
    assert.ok(block2.textContent.includes(MISSING_DOCUMENT_MESSAGES.ar.missingDocumentsTitle));
    assert.ok(block2.textContent.includes('جواز السفر والتأشيرة'));

    // Without missingDocuments -> fallback to legacy migration_missing_documents
    returnNewBlock = false;
    panel.querySelector('form').dispatchEvent(new dom2.window.Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    assert.equal(panel.querySelector('[data-missing-documents-block="true"]'), null);
    assert.ok(panel.querySelector('.tracking-migration-missing-notice'));
});
