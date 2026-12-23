import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import {
    createMissingDocumentDetailBanner,
    formatIstanbulDateTime,
    formatMissingDocumentsError,
    isMissingDocumentsEligible,
    MISSING_DOCUMENTS_OPEN_ERROR,
    openMissingDocumentDialog
} from '../src/staff/missingDocumentDialog.js';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { renderPhysicalIntakes } from '../src/staff/physical-intake-view.js';
import { createPhysicalIntakeClient } from '../src/staff/physical-intake-client.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');

let cssLoaderRegistered = false;
function ensureCssLoaderRegistered() {
    if (cssLoaderRegistered) return;
    register(`data:text/javascript,${encodeURIComponent(
        'export function load(url, context, nextLoad) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return nextLoad(url, context); }'
    )}`);
    cssLoaderRegistered = true;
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

async function flush() {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
}

function createSampleGetPayload(overrides = {}) {
    return {
        record: {
            kind: 'online',
            id: 'app-001',
            fullName: 'Ayşe Yılmaz',
            applicationCode: 'ITU-7K9M-4X2P',
            nationality: 'Türkmenistan',
            status: 'under_review'
        },
        suggestedLanguage: 'tk',
        phoneStatus: { ok: true, issue: null },
        gocDocuments: [
            { name: 'Diğer Belge', note: 'AKTİF ÖĞRENCİ BELGESİ' }
        ],
        gocNote: 'Son yüklemede belge eksik.',
        gocDeadline: '2026-12-20',
        requirementDocuments: [
            {
                code: 'passport',
                labels: {
                    tr: 'Pasaport ve Vize',
                    en: 'Passport and Visa',
                    ru: 'Паспорт и виза',
                    tk: 'Pasport we wiza',
                    ar: 'جواز السفر والتأشيرة'
                }
            },
            {
                code: 'health_insurance',
                labels: {
                    tr: 'Sağlık Sigortası',
                    en: 'Health Insurance',
                    ru: 'Медицинская страховка',
                    tk: 'Saglyk ätiýaçlandyrmasy',
                    ar: 'التأمين الصحي'
                }
            }
        ],
        openCase: null,
        history: [],
        reminder: { dueMark: null, nextMark: null, daysSince: null },
        recentlySent: false,
        ...overrides
    };
}

test('yetkili/index.html links missingDocuments.css', () => {
    const dom = new JSDOM(STAFF_HTML, { url: 'https://portal.test/yetkili/' });
    try {
        assert.ok(dom.window.document.querySelector('link[href="/src/staff/missingDocuments.css"]'));
    } finally {
        dom.window.close();
    }
});

test('dialog renders groups from fake GET payload, pre-checks Göç items, prefills deadline and suggestedLanguage, and traps focus / closes on Esc', async (context) => {
    const { dom, document } = setupStaffDom(context);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Eksik evrak mesajı gönder';
    document.body.append(trigger);
    trigger.focus();

    const getUrls = [];
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        trigger,
        fetcher: async (url) => {
            getUrls.push(String(url));
            return createJsonResponse(createSampleGetPayload());
        }
    });
    await handle.ready;

    assert.equal(getUrls.length, 1);
    assert.equal(getUrls[0], '/api/staff/missing-documents?recordKind=online&recordId=app-001');

    const dialog = document.querySelector('dialog.missing-doc-dialog');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('[data-missing-doc-record-header]')?.textContent, 'Ayşe Yılmaz · ITU-7K9M-4X2P');

    // Göç group pre-checked + info texts
    const gocGroup = dialog.querySelector('[data-missing-doc-group="goc"]');
    assert.ok(gocGroup);
    assert.match(gocGroup.textContent, /Göç'ün istediği/);
    assert.match(gocGroup.textContent, /Son yüklemede belge eksik\./);
    assert.match(gocGroup.textContent, /20\.12\.2026/);
    const gocChecks = [...gocGroup.querySelectorAll('input[type="checkbox"]')];
    assert.equal(gocChecks.length, 1);
    assert.equal(gocChecks[0].checked, true);
    assert.equal(gocChecks[0].value, 'AKTİF ÖĞRENCİ BELGESİ');

    // Requirement group unchecked initially, Turkish labels shown
    const reqGroup = dialog.querySelector('[data-missing-doc-group="requirement"]');
    const reqChecks = [...reqGroup.querySelectorAll('input[type="checkbox"]')];
    assert.equal(reqChecks.length, 2);
    assert.equal(reqChecks.every((cb) => !cb.checked), true);
    assert.match(reqGroup.textContent, /Pasaport ve Vize/);
    assert.match(reqGroup.textContent, /Sağlık Sigortası/);

    // Other group with max 500 chars and counter
    const otherText = dialog.querySelector('[data-missing-doc-other-text]');
    assert.equal(otherText.maxLength, 500);
    assert.equal(dialog.querySelector('[data-missing-doc-other-counter]')?.textContent, '0/500');

    // Deadline & Language
    assert.equal(dialog.querySelector('[data-missing-doc-deadline]')?.value, '2026-12-20');
    const langSelect = dialog.querySelector('[data-missing-doc-language]');
    assert.equal(langSelect?.value, 'tk');
    assert.deepEqual(
        [...langSelect.options].map((o) => [o.value, o.textContent]),
        [['tr', 'Türkçe'], ['en', 'English'], ['ru', 'Русский'], ['tk', 'Türkmençe'], ['ar', 'العربية']]
    );

    // Focus trap & Escape close restores focus
    const closeIcon = dialog.querySelector('.missing-doc-close-icon');
    assert.equal(document.activeElement, closeIcon);
    dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, dialog.querySelector('[data-action="send-missing-documents"]'));
    dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    assert.equal(document.activeElement, closeIcon);

    dialog.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    assert.equal(document.querySelector('dialog.missing-doc-dialog'), null);
    assert.equal(document.activeElement, trigger);
});

for (const phoneCase of [
    { issue: 'missing', expected: 'Telefon numarası yok' },
    { issue: 'no_country_code', expected: 'Numarada ülke kodu yok — numarayı düzenleyin' },
    { issue: 'invalid', expected: 'Telefon numarası geçersiz' }
]) {
    test(`phone warning (${phoneCase.issue}) disables send and triggers phone edit callback`, async (context) => {
        const { document } = setupStaffDom(context);
        let editPhoneClicks = 0;
        const handle = openMissingDocumentDialog(document, {
            recordKind: 'online',
            recordId: 'app-001',
            onEditPhone: () => { editPhoneClicks += 1; },
            fetcher: async () => createJsonResponse(createSampleGetPayload({
                phoneStatus: { ok: false, issue: phoneCase.issue }
            }))
        });
        await handle.ready;

        const dialog = document.querySelector('dialog.missing-doc-dialog');
        const warning = dialog.querySelector('[data-missing-doc-phone-warning]');
        assert.ok(warning);
        assert.match(warning.textContent, new RegExp(phoneCase.expected));
        assert.equal(dialog.querySelector('[data-action="send-missing-documents"]').disabled, true);

        const editBtn = dialog.querySelector('[data-action="missing-doc-edit-phone"]');
        assert.ok(editBtn);
        editBtn.click();
        assert.equal(editPhoneClicks, 1);
        assert.equal(document.querySelector('dialog.missing-doc-dialog'), null);
    });
}

test('recent-send warning displays staff name when recentlySent or last history item < 24h while keeping send enabled', async (context) => {
    const { document } = setupStaffDom(context);
    const nowMs = Date.parse('2026-12-08T12:00:00.000Z');
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        nowMs,
        fetcher: async () => createJsonResponse(createSampleGetPayload({
            recentlySent: false,
            history: [{
                id: 'msg-1',
                caseId: 'case-1',
                createdAt: '2026-12-08T08:30:00.000Z',
                staffName: 'Zeynep Memur',
                language: 'tr',
                documentCount: 1,
                documents: [{ source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }],
                otherText: '',
                deadline: '2026-12-20'
            }]
        }))
    });
    await handle.ready;

    const dialog = document.querySelector('dialog.missing-doc-dialog');
    const warning = dialog.querySelector('[data-missing-doc-recent-warning]');
    assert.ok(warning);
    assert.equal(warning.textContent, 'Son 24 saatte Zeynep Memur mesaj gönderdi');
    assert.equal(dialog.querySelector('[data-action="send-missing-documents"]').disabled, false);
});

test('send posts exact contract JSON, opens whatsapp href synchronously via popup pattern, shows server text, and updates history', async (context) => {
    const { dom, document } = setupStaffDom(context);
    const requests = [];
    const openedPopups = [];
    let updatedCalls = 0;

    const fakePopup = {
        closed: false,
        opener: 'parent',
        document: { title: '', body: { textContent: '' } },
        location: {
            href: '',
            replace(nextUrl) { this.href = nextUrl; }
        },
        close() { this.closed = true; }
    };
    dom.window.open = (url, target) => {
        openedPopups.push({ url, target, popup: fakePopup });
        return fakePopup;
    };

    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        onUpdated: () => { updatedCalls += 1; },
        fetcher: async (url, init = {}) => {
            requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
            if ((init.method || 'GET') === 'GET') {
                return createJsonResponse(createSampleGetPayload({ openCase: null }));
            }
            return createJsonResponse({
                text: 'Salam Ayşe Yılmaz,\nEksik resminamalar: AKTİF ÖĞRENCİ BELGESİ, Pasaport ve Vize',
                whatsapp: {
                    href: 'https://web.whatsapp.com/send?phone=905551234567&text=Salam',
                    phoneIssue: null
                },
                case: {
                    id: 'case-uuid',
                    recordKind: 'online',
                    recordId: 'app-001',
                    openedAt: '2026-12-08T14:00:00.000Z',
                    openedByStaffName: 'Ayşe Görevli',
                    deadline: '2026-12-25',
                    documents: [
                        { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' },
                        { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }
                    ],
                    lastMessageAt: '2026-12-08T14:00:00.000Z'
                },
                message: {
                    id: 'msg-uuid',
                    caseId: 'case-uuid',
                    createdAt: '2026-12-08T14:00:00.000Z',
                    staffName: 'Ayşe Görevli',
                    language: 'tk',
                    documentCount: 2,
                    documents: [
                        { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' },
                        { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }
                    ],
                    otherText: 'Lütfen aslını getirin',
                    deadline: '2026-12-25'
                },
                recentlySent: true
            });
        }
    });
    await handle.ready;

    const dialog = document.querySelector('dialog.missing-doc-dialog');
    // Check passport requirement
    const passportCb = dialog.querySelector('input[data-doc-code="passport"]');
    passportCb.checked = true;
    passportCb.dispatchEvent(new dom.window.Event('change', { bubbles: true }));

    // Fill "Diğer" text (auto-checks checkbox)
    const otherArea = dialog.querySelector('[data-missing-doc-other-text]');
    otherArea.value = '  Lütfen aslını getirin  ';
    otherArea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    assert.equal(dialog.querySelector('[data-action="toggle-missing-doc-other"]').checked, true);

    // Change deadline
    const deadlineInput = dialog.querySelector('[data-missing-doc-deadline]');
    deadlineInput.value = '2026-12-25';
    deadlineInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));

    dialog.querySelector('[data-action="send-missing-documents"]').click();
    await flush();

    const postReq = requests.find((r) => r.method === 'POST');
    assert.ok(postReq);
    assert.equal(postReq.url, '/api/staff/missing-documents/messages');
    assert.deepEqual(postReq.body, {
        recordKind: 'online',
        recordId: 'app-001',
        language: 'tk',
        documents: [
            { source: 'goc', label: 'AKTİF ÖĞRENCİ BELGESİ' },
            { source: 'requirement', code: 'passport', label: 'Pasaport ve Vize' }
        ],
        otherText: 'Lütfen aslını getirin',
        deadline: '2026-12-25'
    });

    assert.equal(openedPopups.length, 1);
    assert.equal(fakePopup.opener, null);
    assert.equal(fakePopup.location.href, 'https://web.whatsapp.com/send?phone=905551234567&text=Salam');
    assert.equal(fakePopup.closed, false);

    assert.equal(
        dialog.querySelector('[data-missing-doc-sent-text]')?.textContent,
        'Salam Ayşe Yılmaz,\nEksik resminamalar: AKTİF ÖĞRENCİ BELGESİ, Pasaport ve Vize'
    );
    assert.equal(dialog.querySelector('[data-action="open-whatsapp-link"]')?.href, 'https://web.whatsapp.com/send?phone=905551234567&text=Salam');
    assert.ok(dialog.querySelector('[data-action="receive-missing-documents"]'));
    assert.match(dialog.querySelector('[data-missing-doc-history]')?.textContent, /08\.12\.2026 17:00/);
    assert.match(dialog.querySelector('[data-missing-doc-history]')?.textContent, /Ayşe Görevli/);
    assert.match(dialog.querySelector('[data-missing-doc-history]')?.textContent, /2 evrak/);
    assert.equal(updatedCalls, 1);
});

test('send closes pre-opened popup on error and maps all required error codes to Turkish', async (context) => {
    assert.match(formatMissingDocumentsError({ status: 400, code: 'VALIDATION_ERROR' }), /geçersiz/i);
    assert.match(formatMissingDocumentsError({ status: 409, code: 'RECORD_NOT_ELIGIBLE' }), /uygun değil/i);
    assert.match(formatMissingDocumentsError({ status: 404, code: 'RECORD_NOT_FOUND' }), /bulunamadı/i);
    assert.match(formatMissingDocumentsError({ status: 503, code: 'MISSING_DOCUMENTS_UNAVAILABLE' }), /kullanılamıyor/i);
    assert.match(formatMissingDocumentsError({ status: 0, code: 'NETWORK_ERROR' }), /ulaşılamadı/i);

    const { dom, document } = setupStaffDom(context);
    const fakePopup = { closed: false, opener: 'parent', location: {}, close() { this.closed = true; } };
    dom.window.open = () => fakePopup;

    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        fetcher: async (_url, init = {}) => {
            if ((init.method || 'GET') === 'GET') {
                return createJsonResponse(createSampleGetPayload());
            }
            return createJsonResponse({ error: { code: 'MISSING_DOCUMENTS_UNAVAILABLE' } }, 503);
        }
    });
    await handle.ready;

    const dialog = document.querySelector('dialog.missing-doc-dialog');
    dialog.querySelector('[data-action="send-missing-documents"]').click();
    await flush();

    assert.equal(fakePopup.closed, true);
    assert.match(dialog.querySelector('[data-missing-doc-error]')?.textContent, /servisi şu anda kullanılamıyor/);
});

test('receive flow asks confirmation, posts to /receive, closes open case, and triggers onUpdated', async (context) => {
    const { document } = setupStaffDom(context);
    const requests = [];
    const updatedEvents = [];
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'physical',
        recordId: 'phy-001',
        onUpdated: (payload) => { updatedEvents.push(payload); },
        fetcher: async (url, init = {}) => {
            requests.push({ url: String(url), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
            if ((init.method || 'GET') === 'GET') {
                return createJsonResponse(createSampleGetPayload({
                    record: { kind: 'physical', id: 'phy-001', fullName: 'Mert Arslan', applicationCode: 'ITU-26-ABC1234', status: 'under_review' },
                    openCase: {
                        id: 'case-phy-1',
                        recordKind: 'physical',
                        recordId: 'phy-001',
                        openedAt: '2026-12-01T10:00:00.000Z',
                        openedByStaffName: 'Ayşe Görevli',
                        deadline: '2026-12-20',
                        documents: [],
                        lastMessageAt: '2026-12-01T10:00:00.000Z'
                    }
                }));
            }
            return createJsonResponse({ closed: true, alreadyClosed: false, closedAt: '2026-12-08T14:00:00.000Z' });
        }
    });
    await handle.ready;

    const dialog = document.querySelector('dialog.missing-doc-dialog');
    assert.ok(dialog.querySelector('[data-missing-doc-state="open"]'));
    const receiveButton = dialog.querySelector('[data-action="receive-missing-documents"]');
    assert.equal(receiveButton.nextElementSibling.dataset.action, 'send-missing-documents', 'sits right beside "Gönder"');
    assert.ok(receiveButton.classList.contains('missing-doc-receive-btn'), 'stays visually apart from "Gönder"');
    receiveButton.click();
    assert.ok(dialog.querySelector('[data-missing-doc-receive-confirm]'));
    assert.equal(requests.length, 1);

    dialog.querySelector('[data-action="confirm-receive-missing-documents"]').click();
    await flush();

    const receiveReq = requests.find((r) => r.url === '/api/staff/missing-documents/receive');
    assert.ok(receiveReq);
    assert.deepEqual(receiveReq.body, { recordKind: 'physical', recordId: 'phy-001' });
    assert.equal(dialog.querySelector('[data-missing-doc-state="open"]'), null);
    assert.equal(dialog.querySelector('[data-action="receive-missing-documents"]'), null);
    assert.match(dialog.querySelector('[data-missing-doc-success]')?.textContent, /teslim alındı olarak işaretlendi/);
    assert.equal(updatedEvents.length, 1);
    assert.equal(updatedEvents[0].closed, true);
});

test('online queue renders due/open/none badges, reminder filter sends reminder:"due" and resets, and detail handles 409 MISSING_DOCUMENTS_OPEN', async (context) => {
    const { dom, document } = setupStaffDom(context);
    const root = document.getElementById('staff-applications-manager');
    const queries = [];

    const items = [
        {
            id: 'app-due', passport_number: 'P1', first_name: 'Ali', last_name: 'Due',
            application_type: 'initial', status: 'under_review',
            submitted_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-02T10:00:00.000Z',
            missingDocumentOpen: true,
            missingDocumentReminder: { dueMark: 3, daysSince: 3, lastMessageAt: '2026-12-05T10:00:00.000Z' }
        },
        {
            id: 'app-open', passport_number: 'P2', first_name: 'Veli', last_name: 'Open',
            application_type: 'initial', status: 'approved_for_processing',
            submitted_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-02T10:00:00.000Z',
            missingDocumentOpen: true,
            missingDocumentReminder: null
        },
        {
            id: 'app-none', passport_number: 'P3', first_name: 'Can', last_name: 'None',
            application_type: 'initial', status: 'rejected',
            submitted_at: '2026-11-01T10:00:00.000Z', updated_at: '2026-11-02T10:00:00.000Z',
            missingDocumentOpen: false,
            missingDocumentReminder: null
        }
    ];

    const api = {
        async queryApplications(query) {
            queries.push(query);
            const filtered = query.reminder === 'due'
                ? items.filter((item) => item.missingDocumentReminder !== null)
                : items;
            return { items: filtered, pagination: { page: 1, page_size: 25, total_items: filtered.length, total_pages: 1 } };
        },
        async readApplicationDetail(id) {
            const target = items.find((entry) => entry.id === id) || items[0];
            return {
                application: { ...target, reference_number: 'ITU-1111-2222' },
                allowed_status_transitions: target.status === 'rejected' ? [] : ['sent_to_migration'],
                documents: []
            };
        },
        async readMissingDocuments(id) {
            if (id === 'app-due') {
                return createSampleGetPayload({
                    openCase: { id: 'c1', openedAt: '2026-12-05T10:00:00.000Z', openedByStaffName: 'Ayşe Görevli', deadline: null, documents: [], lastMessageAt: '2026-12-05T10:00:00.000Z' },
                    history: [{ id: 'm1', caseId: 'c1', createdAt: '2026-12-05T10:00:00.000Z', staffName: 'Ayşe Görevli', language: 'tr', documentCount: 3, documents: [], otherText: '', deadline: null }],
                    reminder: { dueMark: 3, nextMark: 7, daysSince: 3 }
                });
            }
            return createSampleGetPayload();
        },
        async transitionApplication() {
            throw Object.assign(new Error('Open missing docs'), { status: 409, code: 'MISSING_DOCUMENTS_OPEN' });
        }
    };

    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await flush();

    // Check badges on the 3 rows
    const rows = [...root.querySelectorAll('tbody tr')];
    assert.equal(rows.length, 3);
    const dueBadge = rows[0].querySelector('[data-missing-doc-badge="reminder"]');
    assert.ok(dueBadge);
    assert.equal(dueBadge.textContent, 'Hatırlat · 3. gün');
    assert.match(dueBadge.title, /05\.12\.2026 13:00/);

    const openBadge = rows[1].querySelector('[data-missing-doc-badge="open"]');
    assert.ok(openBadge);
    assert.equal(openBadge.textContent, 'Eksik evrak');

    assert.equal(rows[2].querySelector('[data-missing-doc-badge]'), null);

    // Filter "Hatırlatması olanlar" sends reminder: 'due' and resets to default when unchecked
    const reminderCheckbox = root.querySelector('input[name="reminder"]');
    assert.ok(reminderCheckbox);
    assert.equal(reminderCheckbox.checked, false);
    assert.equal(queries.at(-1).reminder, undefined);

    reminderCheckbox.checked = true;
    reminderCheckbox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
    assert.equal(queries.at(-1).reminder, 'due');
    assert.equal(root.querySelectorAll('tbody tr').length, 1);

    // Queue shortcut "Göçe İletildi" returns 409 MISSING_DOCUMENTS_OPEN -> Turkish message shown
    const queueSendBtn = root.querySelector('[data-action="send-to-migration"]');
    if (queueSendBtn) {
        queueSendBtn.click();
        await flush();
        assert.match(root.textContent, /Bu kayıtta açık eksik evrak var\. Evrak teslim alındı olarak işaretlenmeden Göç'e gönderilemez\./);
    }

    // Uncheck resets filter back to all
    root.querySelector('input[name="reminder"]').checked = false;
    root.querySelector('input[name="reminder"]').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await flush();
    assert.equal(queries.at(-1).reminder, undefined);
    assert.equal(root.querySelectorAll('tbody tr').length, 3);

    // Rejected row detail does NOT show button
    root.querySelectorAll('[data-action="open-detail"]')[2].click();
    await flush();
    assert.equal(root.querySelector('[data-action="open-missing-documents-dialog"]'), null);
    root.querySelector('[data-action="back-to-queue"]').click();

    // Eligible row detail shows button, last message line, open state, and 409 MISSING_DOCUMENTS_OPEN on status transition
    root.querySelectorAll('[data-action="open-detail"]')[0].click();
    await flush();
    assert.ok(root.querySelector('[data-action="open-missing-documents-dialog"]'));
    assert.equal(root.querySelector('[data-missing-doc-state="open"]')?.textContent, 'Eksik evrak açık');
    assert.equal(
        root.querySelector('[data-missing-doc-last-message]')?.textContent,
        'Son eksik evrak mesajı: 05.12.2026 13:00 · Ayşe Görevli · 3 evrak'
    );

    root.querySelector('[data-target-status="sent_to_migration"]').click();
    await flush();
    assert.match(root.textContent, /Bu kayıtta açık eksik evrak var\. Evrak teslim alındı olarak işaretlenmeden Göç'e gönderilemez\./);
});

test('physical list renders badges and filter, physical detail hides button when ineligible, and physical manager helpers map 409 & reminder filter', async (context) => {
    const { dom, document } = setupStaffDom(context);
    const physicalRoot = document.getElementById('staff-physical-manager');
    installFakeFetch(context, async () => createJsonResponse({ notes: {} }));

    const searches = [];
    const physicalItems = [
        {
            id: 'phy-due', passport_number: 'PP1', tracking_reference: 'ITU-26-0000001',
            first_name: 'Mert', last_name: 'Arslan', application_date: '2026-11-10',
            submitted_at: '2026-11-10T09:00:00.000Z', status: 'under_review',
            missingDocumentOpen: true,
            missingDocumentReminder: { dueMark: 7, daysSince: 7, lastMessageAt: '2026-12-01T09:00:00.000Z' }
        },
        {
            id: 'phy-open', passport_number: 'PP2', tracking_reference: 'ITU-26-0000002',
            first_name: 'Selin', last_name: 'Yıldız', application_date: '2026-11-10',
            submitted_at: '2026-11-10T09:00:00.000Z', status: 'approved',
            missingDocumentOpen: true, missingDocumentReminder: null
        },
        {
            id: 'phy-none', passport_number: 'PP3', tracking_reference: 'ITU-26-0000003',
            first_name: 'Deniz', last_name: 'Kaya', application_date: '2026-11-10',
            submitted_at: '2026-11-10T09:00:00.000Z', status: 'completed',
            missingDocumentOpen: false, missingDocumentReminder: null
        }
    ];

    renderPhysicalIntakes(physicalRoot, {
        view: 'queue',
        message: '',
        query: { q: '', status: 'all', from_date: '', to_date: '', reminder: 'all', page: 1, page_size: 25 },
        result: { items: physicalItems, pagination: { page: 1, page_size: 25, total: 3, total_pages: 1 } }
    }, {
        newReceipt() {},
        search(q) { searches.push(q); },
        queryChange(q) { searches.push(q); },
        page() {},
        open() {},
        mutate() {}
    });
    await flush();

    const rows = [...physicalRoot.querySelectorAll('tbody tr')];
    assert.equal(rows[0].querySelector('[data-missing-doc-badge="reminder"]')?.textContent, 'Hatırlat · 7. gün');
    assert.equal(rows[1].querySelector('[data-missing-doc-badge="open"]')?.textContent, 'Eksik evrak');
    assert.equal(rows[2].querySelector('[data-missing-doc-badge]'), null);

    const reminderCheckbox = physicalRoot.querySelector('input[name="reminder"]');
    reminderCheckbox.checked = true;
    reminderCheckbox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(searches.at(-1).reminder, 'due');

    // Physical detail with eligible record shows button and banner
    renderPhysicalIntakes(physicalRoot, {
        view: 'detail',
        message: '',
        missingDocuments: {
            openCase: { id: 'c-phy', openedAt: '2026-12-01T09:00:00.000Z' },
            history: [{ id: 'm-phy', createdAt: '2026-12-01T09:00:00.000Z', staffName: 'Ofis Memuru', language: 'tr', documentCount: 2, documents: [] }]
        },
        detail: {
            intake: { id: 'phy-due', first_name: 'Mert', last_name: 'Arslan', status: 'under_review', application_type: 'initial' },
            allowed_transitions: ['sent_to_migration'],
            files: []
        }
    }, {
        back() {},
        mutate() {},
        reject() {},
        openMissingDocuments() {},
        getMissingDocumentsReceiveOptions: (intake) => ({ recordKind: 'physical', recordId: intake.id }),
        deleteIntake() {},
        preparePdf() {},
        deletePdf() {}
    });
    assert.ok(physicalRoot.querySelector('[data-action="open-missing-documents-dialog"]'));
    assert.equal(physicalRoot.querySelector('[data-missing-doc-state="open"]')?.textContent, 'Eksik evrak açık');
    assert.equal(
        physicalRoot.querySelector('[data-missing-doc-last-message]')?.textContent,
        'Son eksik evrak mesajı: 01.12.2026 12:00 · Ofis Memuru · 2 evrak'
    );

    assert.ok(physicalRoot.querySelector('[data-action="detail-receive-missing-documents"]'));

    // Physical detail when completed hides button
    assert.equal(isMissingDocumentsEligible({ status: 'completed' }), false);
    assert.equal(isMissingDocumentsEligible({ status: 'closed' }), false);
    assert.equal(isMissingDocumentsEligible({ status: 'cancelled' }), false);
    assert.equal(isMissingDocumentsEligible({ status: 'rejected' }), false);
    assert.equal(isMissingDocumentsEligible({ status: 'draft' }), false);
    assert.equal(isMissingDocumentsEligible({ status: 'under_review', processing_closed_at: '2026-12-01T00:00:00Z' }), false);

    // Physical manager helpers
    ensureCssLoaderRegistered();
    const { buildPhysicalQuery, readPhysicalErrorMessage } = await import('../src/staff/physical-intake-manager.js');
    assert.deepEqual(buildPhysicalQuery({ q: '', status: 'all', reminder: 'all', page: 1 }), {
        q: '', status: 'all', has_note: 'all', page: 1
    });
    assert.deepEqual(buildPhysicalQuery({ q: '', status: 'all', reminder: 'due', page: 1 }), {
        q: '', status: 'all', has_note: 'all', reminder: 'due', page: 1
    });
    assert.equal(
        readPhysicalErrorMessage({ status: 409, code: 'MISSING_DOCUMENTS_OPEN', message: 'server msg' }),
        MISSING_DOCUMENTS_OPEN_ERROR
    );

    // Verify client.readMissingDocuments uses /api/staff/missing-documents
    let fetchedUrl = '';
    installFakeFetch(context, async (url) => {
        fetchedUrl = String(url);
        return createJsonResponse(createSampleGetPayload());
    });
    const client = createPhysicalIntakeClient();
    await client.readMissingDocuments('phy-due');
    assert.equal(fetchedUrl, '/api/staff/missing-documents?recordKind=physical&recordId=phy-due');
});

test('utilities format Istanbul dd.MM.yyyy HH:mm and build detail banner cleanly', () => {
    assert.equal(formatIstanbulDateTime('2026-12-01T10:00:00.000Z'), '01.12.2026 13:00');
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    try {
        assert.equal(createMissingDocumentDetailBanner(dom.window.document, null), null);
    } finally {
        dom.window.close();
    }
});

test('dialog preview shows the exact message the server will build for the current selection', async (context) => {
    const { buildMissingDocumentMessage } = await import('../src/shared/missingDocumentMessage.js');
    const { dom, document } = setupStaffDom(context);
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        fetcher: async () => createJsonResponse(createSampleGetPayload())
    });
    await handle.ready;
    const dialog = document.querySelector('dialog.missing-doc-dialog');
    const passport = [...dialog.querySelectorAll('[data-missing-doc-group="requirement"] input[type="checkbox"]')]
        .find((input) => input.value === 'passport');
    passport.checked = true;
    passport.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const preview = dialog.querySelector('[data-missing-doc-preview-text]');
    assert.ok(preview);
    const expected = buildMissingDocumentMessage({
        language: 'tk',
        fullName: 'Ayşe Yılmaz',
        // Göç labels stay Turkish, requirement labels use the message language.
        documents: ['AKTİF ÖĞRENCİ BELGESİ', 'Pasport we wiza'],
        deadline: '2026-12-20',
        applicationCode: 'ITU-7K9M-4X2P'
    });
    assert.equal(preview.textContent, expected);
});

test('reopening a record with an open case restores its documents, other text and deadline', async (context) => {
    const { document } = setupStaffDom(context);
    const handle = openMissingDocumentDialog(document, {
        recordKind: 'online',
        recordId: 'app-001',
        fetcher: async () => createJsonResponse(createSampleGetPayload({
            gocDeadline: null,
            openCase: {
                id: 'case-1', recordKind: 'online', recordId: 'app-001', openedAt: '2026-12-01T10:00:00.000Z',
                openedByStaffName: 'Görevli', deadline: '2026-12-24', lastMessageAt: '2026-12-01T10:00:00.000Z',
                documents: [
                    { source: 'requirement', code: 'health_insurance', label: 'Sağlık Sigortası' },
                    { source: 'other', label: 'Noter onaylı tercüme' }
                ]
            }
        }))
    });
    await handle.ready;
    const dialog = document.querySelector('dialog.missing-doc-dialog');
    const checked = [...dialog.querySelectorAll('[data-missing-doc-group="requirement"] input[type="checkbox"]')]
        .filter((input) => input.checked).map((input) => input.value);
    assert.deepEqual(checked, ['health_insurance']);
    // The Göç item was not part of the open case, so it is not re-checked.
    assert.equal(dialog.querySelector('[data-missing-doc-group="goc"] input[type="checkbox"]').checked, false);
    assert.equal(dialog.querySelector('[data-missing-doc-other-text]').value, 'Noter onaylı tercüme');
    assert.equal(dialog.querySelector('[data-missing-doc-deadline]').value, '2026-12-24');
});

test('detail banner trusts a fresh summary over a stale queue row after "Evrak teslim alındı"', (context) => {
    const { document } = setupStaffDom(context);
    const history = [{ id: 'm1', createdAt: '2026-12-09T12:26:20.620Z', staffName: 'Görevli', language: 'tk', documentCount: 2, documents: [] }];
    const closed = createMissingDocumentDetailBanner(document, { openCase: null, history, reminder: { dueMark: null } }, {
        queueItem: { missingDocumentOpen: true, missingDocumentReminder: { dueMark: 3 } }
    });
    assert.ok(closed, 'the last-message line stays visible');
    assert.doesNotMatch(closed.textContent, /Eksik evrak açık/);
    assert.doesNotMatch(closed.textContent, /Hatırlat/);
    // Before the summary loads, the queue row is still used.
    const fallback = createMissingDocumentDetailBanner(document, null, { queueItem: { missingDocumentOpen: true } });
    assert.match(fallback.textContent, /Eksik evrak açık/);
});

test('record detail marks missing documents as received without opening the message dialog', async (context) => {
    const { document } = setupStaffDom(context);
    const requests = [];
    const updates = [];
    let fail = true;
    const summary = { openCase: { recordKind: 'online', documents: [] }, history: [{ id: 'm1', createdAt: '2026-12-09T12:26:20.620Z' }] };
    const receive = {
        recordKind: 'online',
        recordId: 'app-1',
        onUpdated: (data) => { updates.push(data); },
        fetcher: async (url, init) => {
            requests.push({ url, body: JSON.parse(init.body) });
            return fail
                ? createJsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'x' } }, 500)
                : createJsonResponse({ closed: true, alreadyClosed: false, closedAt: '2026-12-23T11:05:00.000Z' });
        }
    };
    const banner = createMissingDocumentDetailBanner(document, summary, { receive });
    document.body.append(banner);
    const click = (action) => banner.querySelector(`[data-action="${action}"]`).click();

    click('detail-receive-missing-documents');
    click('cancel-detail-receive-missing-documents');
    assert.equal(requests.length, 0, 'nothing is sent before the confirmation');

    click('detail-receive-missing-documents');
    click('confirm-detail-receive-missing-documents');
    await flush();
    assert.ok(banner.querySelector('[role="alert"]').textContent);
    assert.equal(updates.length, 0);

    fail = false;
    click('detail-receive-missing-documents');
    click('confirm-detail-receive-missing-documents');
    await flush();
    assert.deepEqual(requests.at(-1), { url: '/api/staff/missing-documents/receive', body: { recordKind: 'online', recordId: 'app-1' } });
    assert.equal(updates[0].openCase, null);
    assert.equal(updates[0].history.length, 1);
    assert.match(
        createMissingDocumentDetailBanner(document, updates[0], { receive }).querySelector('[data-missing-doc-state="received"]').textContent,
        /teslim alındı · 23\.12\.2026 14:05/
    );
    const reopened = createMissingDocumentDetailBanner(document, { ...summary, lastReceived: updates[0].lastReceived }, { receive });
    assert.equal(reopened.querySelector('[data-missing-doc-state="received"]'), null, 'a new open request hides the earlier receipt');
    assert.equal(document.querySelector('dialog.missing-doc-dialog'), null);

    const action = '[data-action="detail-receive-missing-documents"]';
    assert.equal(createMissingDocumentDetailBanner(document, { ...summary, openCase: null }, { receive }).querySelector(action), null);
    assert.equal(createMissingDocumentDetailBanner(document, summary).querySelector(action), null);
});

test('dark-mode styles override secondary/outline buttons and set dark color-scheme for missing-documents dialog', () => {
    const indexCss = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
    const missingCss = readFileSync(new URL('../src/staff/missingDocuments.css', import.meta.url), 'utf8');
    assert.match(indexCss, /body\.dark-mode\s*\{[^}]*color-scheme:\s*dark/s);
    assert.match(indexCss, /body\.dark-mode\s+\.btn-secondary\s*\{[^}]*background:/s);
    assert.match(indexCss, /body\.dark-mode\s+\.btn-outline\s*\{[^}]*background:/s);
    assert.match(missingCss, /body\.dark-mode\s+\.missing-doc-dialog\s*\{[^}]*color-scheme:\s*dark/s);
});
