import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import test from 'node:test';
import '../ykn_eklenti-main/gocnet-transfer-controller.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(testDirectory, '../ykn_eklenti-main');
const portalSecuritySource = await readFile(resolve(extensionRoot, 'portal-security.js'), 'utf8');
const storageLifecycleSource = await readFile(resolve(extensionRoot, 'storage-lifecycle.js'), 'utf8');
const backgroundSource = await readFile(resolve(extensionRoot, 'background.js'), 'utf8');
const controllerSource = await readFile(resolve(extensionRoot, 'gocnet-transfer-controller.js'), 'utf8');

const { lookupGocnetRecord, parseIslemKayitNo } = globalThis.YoksisGocnetTransferController;

function evaluateSecurity() {
    const context = vm.createContext({ URL, Date, Set, Object, Number, String, Array });
    vm.runInContext(portalSecuritySource, context);
    return context.YKN_PORTAL_SECURITY;
}

function buildLookupDom(options = {}) {
    const basvuruRow = options.omitBasvuru ? '' : `
        <tr>
            <td><span class="z-label">Başvuru Kayıt No:</span></td>
            <td><input type="text" readonly value="${options.basvuruKayitNo || ''}"></td>
        </tr>
        ${options.duplicateBasvuru ? '<tr><td><span class="z-label">Başvuru Kayıt No:</span></td><td><input type="text" readonly value="999"></td></tr>' : ''}`;
    const islemRow = options.omitIslem ? '' : `
        <tr>
            <td><span class="z-label">Mevcut GöçNet İşlem Kayıt No:</span></td>
            <td class="z-hbox-separator"><img alt=""></td>
            <td><span class="z-label" data-fixture="islem-kayit-no">${options.islemText ?? '-(İşlem Henüz Başlatılmadı)-'}</span></td>
            ${options.duplicateIslem ? '<td><span class="z-label">Mevcut GöçNet İşlem Kayıt No:</span></td><td><span class="z-label">111</span></td>' : ''}
        </tr>`;
    const html = `<!doctype html><html lang="tr"><body><main>
        <section>
            <h2>1. E-İkamet Başvuru Sorgulama</h2>
            <table><tbody><tr>
                <td><span class="z-label">E-İkamet Başvuru No:</span></td>
                <td><input type="text" data-fixture="query-input" value=""></td>
                <td><button type="button" data-fixture="query-btn">Başvuru Sorgula</button></td>
            </tr></tbody></table>
        </section>
        <section>
            <h3>2. Öğrenci Bilgileri</h3>
            <table><tbody>
                ${basvuruRow}
                <tr>
                    <td><span class="z-label">İrtibat Telefonu (*):</span></td>
                    <td><input type="text" placeholder="5XXXXXXXXX" maxlength="10" value=""></td>
                </tr>
            </tbody></table>
        </section>
        <section>
            <table><tbody>${islemRow}</tbody></table>
            <button type="button" data-fixture="save-btn">İşlemi Başlat / Kaydet</button>
            <button type="button" data-fixture="upload-btn">Yükle</button>
            <input type="file" data-fixture="upload-input">
        </section>
    </main></body></html>`;
    const dom = new JSDOM(html, { url: options.url || 'https://yoksis.yok.gov.tr/menu/gocnet-iletim', runScripts: 'outside-only', pretendToBeVisual: true });
    let saveClicks = 0;
    let uploadClicks = 0;
    let uploadChanges = 0;
    dom.window.document.querySelector('[data-fixture="save-btn"]').addEventListener('click', () => { saveClicks += 1; });
    dom.window.document.querySelector('[data-fixture="upload-btn"]').addEventListener('click', () => { uploadClicks += 1; });
    dom.window.document.querySelector('[data-fixture="upload-input"]').addEventListener('change', () => { uploadChanges += 1; });
    return {
        dom,
        counts: () => ({ saveClicks, uploadClicks, uploadChanges })
    };
}

function appendDialogWithAutoClose(document, html) {
    document.body.insertAdjacentHTML('beforeend', html);
    const dialog = document.body.lastElementChild;
    const button = dialog?.querySelector('button');
    button?.addEventListener('click', () => dialog.remove());
    return dialog;
}

/** Normalize objects returned from a node:vm realm so deepStrictEqual compares values without realm-prototype mismatch. */
function normalizeCrossRealm(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

test('portal-security accepts only exact valid LOOKUP_GOCNET_RECORD payloads and rejects malformed or extra fields', () => {
    const security = evaluateSecurity();
    const valid = { action: 'LOOKUP_GOCNET_RECORD', requestId: 'lookup-1', applicationNumber: '2026-08-1234567' };
    assert.equal(security.isValidPortalMessage(valid), true);
    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '2026-08-12345' }), true);
    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '2026-08-12345678' }), true);
    assert.equal(security.isValidPortalMessage({
        ...valid,
        source: 'IKAMET_PORTAL',
        screenArea: { availLeft: 0, availTop: 0, availWidth: 1440, availHeight: 900 },
        yknViewOpen: true
    }), true);

    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '1999-01-1234567' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '2026-08-1234' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '2026-08-123456789' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, applicationNumber: '' }), false);
    assert.equal(security.isValidPortalMessage({ action: 'LOOKUP_GOCNET_RECORD', requestId: 'lookup-1' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, requestId: '' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, requestId: 123 }), false);

    assert.equal(security.isValidPortalMessage({ ...valid, phase: 'form' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, attemptId: '00000000-0000-4000-8000-000000000001' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, targetTabId: 42 }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, extra: 'unexpected' }), false);
    assert.equal(security.isValidPortalMessage({ ...valid, source: 'OTHER_SOURCE' }), false);

    // Student-number lookups
    const byStudent = { action: 'LOOKUP_GOCNET_RECORD', requestId: 'lookup-stu-1', studentNumber: '99000000001' };
    assert.equal(security.isValidPortalMessage(byStudent), true);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: 'STU_2026-01' }), true);
    assert.equal(security.isValidPortalMessage({ ...byStudent, applicationNumber: '2026-08-1234567' }), true);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: '123' }), false);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: 'a'.repeat(33) }), false);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: 'bad student' }), false);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: '' }), false);
    assert.equal(security.isValidPortalMessage({ ...byStudent, studentNumber: undefined }), false);
    assert.equal(security.isValidPortalMessage({ ...byStudent, extra: 'unexpected' }), false);
});

test('parseIslemKayitNo extracts 1-12 digit record IDs strictly and returns null for unstarted or garbage text', () => {
    assert.equal(parseIslemKayitNo('85797 (TAMAMLANDI)'), '85797');
    assert.equal(parseIslemKayitNo('  70001 (İŞLEM KAYDEDİLDİ)  '), '70001');
    assert.equal(parseIslemKayitNo('85797'), '85797');
    assert.equal(parseIslemKayitNo('123456789012'), '123456789012');

    assert.equal(parseIslemKayitNo('-(İşlem Henüz Başlatılmadı)-'), null);
    assert.equal(parseIslemKayitNo('(İşlem Henüz Başlatılmadı)'), null);
    assert.equal(parseIslemKayitNo('garbage'), null);
    assert.equal(parseIslemKayitNo('85797 garbage'), null);
    assert.equal(parseIslemKayitNo('85797abc'), null);
    assert.equal(parseIslemKayitNo('85797-123'), null);
    assert.equal(parseIslemKayitNo('abc 85797'), null);
    assert.equal(parseIslemKayitNo('1234567890123 (TAMAMLANDI)'), null);
    assert.equal(parseIslemKayitNo(''), null);
    assert.equal(parseIslemKayitNo(null), null);
});

test('lookupGocnetRecord maps student_data_filled and existing_record to found, dismisses dialogs, and leaves save/upload untouched', async () => {
    const { dom, counts } = buildLookupDom();
    const { document } = dom.window;
    let queryClicks = 0;

    document.querySelector('[data-fixture="query-btn"]').addEventListener('click', () => {
        queryClicks += 1;
        const appNo = document.querySelector('[data-fixture="query-input"]').value;
        if (appNo === '2026-08-1234567') {
            document.querySelector('input[readonly]').value = '16323286';
            document.querySelector('[data-fixture="islem-kayit-no"]').textContent = '-(İşlem Henüz Başlatılmadı)-';
            appendDialogWithAutoClose(document, `<div role="dialog">
                <h2>Sorgulama Başarılı (YÖKSİS Verileri Dolduruldu)</h2>
                <p>Başvuru sorgulama başarılı.</p>
                <p>YÖKSİS veritabanından öğrencinin aktif öğrenim bilgileri bulundu ve forma otomatik dolduruldu.</p>
                <button type="button">Tamam</button>
            </div>`);
        } else {
            document.querySelector('input[readonly]').value = '16323286';
            document.querySelector('[data-fixture="islem-kayit-no"]').textContent = '85797 (TAMAMLANDI)';
            appendDialogWithAutoClose(document, `<div role="dialog">
                <h2>Sorgulama Başarılı (DB Kaydı Yüklendi)</h2>
                <p>Başvuru sorgulama başarılı. Öğrenci demografik bilgileri ve daha önceden kaydedilmiş veriler veritabanından forma yüklendi.</p>
                <button type="button">Tamam</button>
            </div>`);
        }
    });

    const first = await lookupGocnetRecord(document, '2026-08-1234567', { timeoutMs: 100 });
    assert.deepEqual(first, { state: 'found', basvuruKayitNo: '16323286' });
    assert.equal('islemKayitNo' in first, false);
    assert.equal(document.querySelector('[role="dialog"]'), null);

    const second = await lookupGocnetRecord(document, '2026-08-1234568', { timeoutMs: 100 });
    assert.deepEqual(second, { state: 'found', basvuruKayitNo: '16323286', islemKayitNo: '85797' });
    assert.equal(document.querySelector('[role="dialog"]'), null);
    assert.equal(queryClicks, 2);
    assert.deepEqual(counts(), { saveClicks: 0, uploadClicks: 0, uploadChanges: 0 });
    dom.window.close();
});

test('lookupGocnetRecord omits islemKayitNo on garbage info bar and maps no_match and unknown states safely', async () => {
    const { dom, counts } = buildLookupDom({ islemText: 'garbage text' });
    const { document } = dom.window;
    let mode = 'garbage';

    document.querySelector('[data-fixture="query-btn"]').addEventListener('click', () => {
        if (mode === 'garbage') {
            document.querySelector('input[readonly]').value = '16323286';
            appendDialogWithAutoClose(document, `<div role="dialog">
                <h2>Sorgulama Başarılı (DB Kaydı Yüklendi)</h2>
                <p>Başvuru sorgulama başarılı. Öğrenci demografik bilgileri ve daha önceden kaydedilmiş veriler veritabanından forma yüklendi.</p>
                <button type="button">Tamam</button>
            </div>`);
        } else if (mode === 'no_match') {
            appendDialogWithAutoClose(document, `<div role="dialog">
                <h2>Sorgu Hatası</h2>
                <p>Başvuru sorgulama başarısız!</p>
                <p>Hata Kodu: Veri Bulunamadı</p>
                <p>Detay: Kayıt bulunamadı</p>
                <button type="button">Tamam</button>
            </div>`);
        } else if (mode === 'unrecognized') {
            appendDialogWithAutoClose(document, '<div role="dialog"><h2>Beklenmeyen Hata</h2><p>Detay</p></div>');
        }
    });

    const garbageRes = await lookupGocnetRecord(document, '2026-08-1234567', { timeoutMs: 100 });
    assert.deepEqual(garbageRes, { state: 'found', basvuruKayitNo: '16323286' });
    assert.equal('islemKayitNo' in garbageRes, false);

    mode = 'no_match';
    const noMatchRes = await lookupGocnetRecord(document, '2099-12-99999999', { timeoutMs: 100 });
    assert.deepEqual(noMatchRes, { state: 'no_match' });
    assert.equal(document.querySelector('[role="dialog"]'), null);

    mode = 'unrecognized';
    const unrecognizedRes = await lookupGocnetRecord(document, '2099-12-99999998', { timeoutMs: 100 });
    assert.equal(unrecognizedRes.state, 'unknown');
    assert.equal(unrecognizedRes.reason, 'result_unrecognised: beklenmeyen hata');
    assert.equal(unrecognizedRes.reason.includes('Detay'), false);
    document.querySelector('[role="dialog"]').remove();

    mode = 'timeout';
    const timeoutRes = await lookupGocnetRecord(document, '2099-12-99999997', { timeoutMs: 30 });
    assert.deepEqual(timeoutRes, { state: 'unknown', reason: 'form_result_timeout' });

    assert.deepEqual(counts(), { saveClicks: 0, uploadClicks: 0, uploadChanges: 0 });
    dom.window.close();
});

test('lookupGocnetRecord returns unknown when Başvuru Kayıt No is missing, invalid, or ambiguous or on wrong page', async () => {
    const wrongDom = new JSDOM('<main><h2>YÖKSİS Ana Menü</h2></main>', { pretendToBeVisual: true });
    const wrongRes = await lookupGocnetRecord(wrongDom.window.document, '2026-08-1234567', { timeoutMs: 30 });
    assert.deepEqual(wrongRes, { state: 'unknown', reason: 'form_controls_missing' });
    wrongDom.window.close();

    for (const [label, opts, expectedReason] of [
        ['missing', { omitBasvuru: true }, 'basvuru_kayit_no_missing'],
        ['invalid', { basvuruKayitNo: 'ABC-123' }, 'basvuru_kayit_no_invalid'],
        ['duplicate basvuru', { basvuruKayitNo: '16323286', duplicateBasvuru: true }, 'ambiguous_fields'],
        ['duplicate islem', { basvuruKayitNo: '16323286', duplicateIslem: true }, 'ambiguous_fields']
    ]) {
        const { dom } = buildLookupDom(opts);
        dom.window.document.querySelector('[data-fixture="query-btn"]').addEventListener('click', () => {
            appendDialogWithAutoClose(dom.window.document, `<div role="dialog">
                <h2>Sorgulama Başarılı (YÖKSİS Verileri Dolduruldu)</h2>
                <p>Başvuru sorgulama başarılı.</p>
                <p>YÖKSİS veritabanından öğrencinin aktif öğrenim bilgileri bulundu ve forma otomatik dolduruldu.</p>
                <button type="button">Tamam</button>
            </div>`);
        });
        const res = await lookupGocnetRecord(dom.window.document, '2026-08-1234567', { timeoutMs: 100 });
        assert.equal(res.state, 'unknown', label);
        assert.equal(res.reason, expectedReason, label);
        dom.window.close();
    }
});

test('controller listener returns busy when a transfer context is active and never triggers save or upload', async () => {
    const { dom, counts } = buildLookupDom();
    const { window } = dom;
    let messageListener = null;
    const zkCommands = [];

    window.chrome = {
        runtime: {
            id: 'test-extension-id',
            onMessage: { addListener(listener) { messageListener = listener; } },
            sendMessage: async (message) => {
                zkCommands.push(message);
                if (message?.action === 'YOKSIS_ZK_COMMAND' && message.command?.action === 'queryGocnetForm') {
                    window.document.querySelector('[data-fixture="query-input"]').value = message.command.applicationNumber;
                    window.document.querySelector('input[readonly]').value = '16323286';
                    appendDialogWithAutoClose(window.document, `<div role="dialog">
                        <h2>Sorgulama Başarılı (YÖKSİS Verileri Dolduruldu)</h2>
                        <p>Başvuru sorgulama başarılı.</p>
                        <p>YÖKSİS veritabanından öğrencinin aktif öğrenim bilgileri bulundu ve forma otomatik dolduruldu.</p>
                        <button type="button">Tamam</button>
                    </div>`);
                    return { success: true, freshResponse: true };
                }
                return { success: false };
            }
        }
    };

    vm.runInContext(controllerSource, dom.getInternalVMContext());
    assert.ok(messageListener, 'controller listener should register');

    const dispatch = (msg) => new Promise((resolveResponse) => {
        let settled = false;
        let response;
        let returned = false;
        const asyncKeepOpen = messageListener(msg, { id: 'test-extension-id' }, (val) => {
            settled = true;
            response = val;
            if (returned) resolveResponse({ asyncKeepOpen, response });
        });
        returned = true;
        if (settled || !asyncKeepOpen) resolveResponse({ asyncKeepOpen, response });
    });

    const lookupOk = await dispatch({
        action: 'YOKSIS_GOCNET_LOOKUP',
        requestId: 'lookup-ok-1',
        portalTabId: 7,
        applicationNumber: '2026-08-1234567'
    });
    assert.equal(lookupOk.asyncKeepOpen, true);
    assert.deepStrictEqual(normalizeCrossRealm(lookupOk.response), {
        requestId: 'lookup-ok-1',
        state: 'found',
        basvuruKayitNo: '16323286'
    });

    await new Promise((r) => setTimeout(r, 0));

    // Start a transfer context via YOKSIS_GOCNET_QUERY (form phase)
    const queryRes = await dispatch({
        action: 'YOKSIS_GOCNET_QUERY',
        phase: 'form',
        requestId: 'transfer-q-1',
        portalTabId: 7,
        attemptId: '00000000-0000-4000-8000-000000000001',
        applicationNumber: '2026-08-1234567'
    });
    assert.equal(queryRes.response.state, 'student_data_filled');

    const busyRes = await dispatch({
        action: 'YOKSIS_GOCNET_LOOKUP',
        requestId: 'lookup-busy-1',
        portalTabId: 7,
        applicationNumber: '2026-08-1234568'
    });
    assert.equal(busyRes.asyncKeepOpen, false);
    assert.deepStrictEqual(normalizeCrossRealm(busyRes.response), {
        requestId: 'lookup-busy-1',
        state: 'unknown',
        reason: 'busy'
    });
    assert.equal(zkCommands.length, 2);
    assert.deepEqual(counts(), { saveClicks: 0, uploadClicks: 0, uploadChanges: 0 });
    dom.window.close();
});

test('background LOOKUP_GOCNET_RECORD enforces portal origin/payload, routes read-only lookup, and validates returned digits', async () => {
    const messageListeners = [];
    const sentTabMessages = [];
    const logs = [];
    let controllerReply = { requestId: 'req-1', state: 'found', basvuruKayitNo: '16323286', islemKayitNo: '85797' };

    const context = vm.createContext({
        URL, Date, Set, Map, Object, Number, String, Array, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        console: {
            info: (...args) => logs.push(JSON.stringify(args)),
            warn: (...args) => logs.push(JSON.stringify(args)),
            error: (...args) => logs.push(JSON.stringify(args))
        },
        chrome: {
            runtime: {
                lastError: null,
                onStartup: { addListener() {} },
                onInstalled: { addListener() {} },
                onMessage: { addListener(listener) { messageListeners.push(listener); } },
                getManifest: () => ({
                    content_scripts: [{
                        matches: ['https://portal.example.edu/*', 'http://localhost/*'],
                        js: ['portal-security.js', 'bridge.js']
                    }]
                }),
                getPlatformInfo: (cb) => cb?.({})
            },
            storage: {
                local: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() },
                session: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() }
            },
            tabs: {
                onUpdated: { addListener() {} },
                query: (_q, cb) => cb([{ id: 77, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }]),
                get: (tabId, cb) => cb({ id: tabId, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }),
                sendMessage: (tabId, msg, optionsOrCb, maybeCb) => {
                    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
                    sentTabMessages.push({ tabId, msg });
                    cb(controllerReply);
                }
            },
            scripting: { executeScript: async () => [] }
        }
    });
    context.globalThis = context;
    vm.runInContext(portalSecuritySource, context);
    vm.runInContext(storageLifecycleSource, context);
    vm.runInContext(backgroundSource, context);

    const listener = messageListeners[0];
    assert.equal(typeof listener, 'function');

    const dispatchFromPortal = (msg, senderUrl = 'https://portal.example.edu/yetkili/') => new Promise((resolveResponse) => {
        let settled = false;
        let response;
        let returned = false;
        const asyncKeepOpen = listener(
            msg,
            { tab: { id: 12, url: senderUrl }, frameId: 0 },
            (value) => {
                settled = true;
                response = normalizeCrossRealm(value);
                if (returned) resolveResponse({ asyncKeepOpen, response });
            }
        );
        returned = true;
        if (settled || !asyncKeepOpen) resolveResponse({ asyncKeepOpen, response });
    });

    const evilOrigin = await dispatchFromPortal({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-evil',
        applicationNumber: '2026-08-1234567'
    }, 'https://evil.example/yetkili/');
    assert.equal(evilOrigin.asyncKeepOpen, false);
    assert.equal(evilOrigin.response.success, false);
    assert.equal(sentTabMessages.length, 0);

    const extraField = await dispatchFromPortal({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-extra',
        applicationNumber: '2026-08-1234567',
        phase: 'form'
    });
    assert.equal(extraField.asyncKeepOpen, false);
    assert.equal(extraField.response.success, false);
    assert.equal(sentTabMessages.length, 0);

    const validFound = await dispatchFromPortal({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-1',
        applicationNumber: '2026-08-1234567',
        screenArea: { availLeft: 0, availTop: 0, availWidth: 1440, availHeight: 900 },
        yknViewOpen: false
    });
    assert.equal(validFound.asyncKeepOpen, true);
    assert.deepEqual(validFound.response, {
        success: true,
        requestId: 'req-1',
        state: 'found',
        basvuruKayitNo: '16323286',
        islemKayitNo: '85797'
    });
    assert.equal(sentTabMessages.length, 1);
    assert.deepStrictEqual(normalizeCrossRealm(sentTabMessages[0]), {
        tabId: 77,
        msg: {
            action: 'YOKSIS_GOCNET_LOOKUP',
            requestId: 'req-1',
            portalTabId: 12,
            applicationNumber: '2026-08-1234567'
        }
    });

    controllerReply = { requestId: 'req-2', state: 'no_match' };
    const noMatch = await dispatchFromPortal({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-2',
        applicationNumber: '2026-08-1234567'
    });
    assert.deepEqual(noMatch.response, { success: true, requestId: 'req-2', state: 'no_match' });

    controllerReply = { requestId: 'req-3', state: 'found', basvuruKayitNo: 'not-digits', islemKayitNo: '85797' };
    const badDigits = await dispatchFromPortal({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-3',
        applicationNumber: '2026-08-1234567'
    });
    assert.deepEqual(badDigits.response, {
        success: false,
        requestId: 'req-3',
        state: 'unknown',
        reason: 'basvuru_kayit_no_invalid'
    });

    assert.equal(logs.some((line) => line.includes('2026-08-1234567') || line.includes('16323286') || line.includes('85797')), false);
});

const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

test('lookupGocnetRecord recognises live ZK .z-messagebox-window dialogs within fake clock budget and logs numeric timing', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { dom, counts } = buildLookupDom();
    const { window } = dom;
    const { document } = window;
    window.setTimeout = globalThis.setTimeout;
    window.clearTimeout = globalThis.clearTimeout;
    const previousChrome = globalThis.chrome;
    const originalInfo = console.info;
    const timingLogs = [];
    console.info = (...args) => {
        if (args[0] === '[YKN][timing] gocnet lookup') timingLogs.push(args[1]);
    };

    let dialogMode = 'existing_record';
    globalThis.chrome = {
        runtime: {
            sendMessage: (message) => new Promise((resolve) => {
                setTimeout(() => {
                    document.querySelector('[data-fixture="query-input"]').value = message.command.applicationNumber;
                    if (dialogMode === 'existing_record') {
                        document.querySelector('input[readonly]').value = '16323286';
                        document.querySelector('[data-fixture="islem-kayit-no"]').textContent = '85797 (TAMAMLANDI)';
                        appendDialogWithAutoClose(document, `<div class="z-messagebox-window z-window z-window-highlighted">
                            <div class="z-window-header">Sorgulama Başarılı (DB Kaydı Yüklendi)</div>
                            <div class="z-messagebox"><span class="z-label">Başvuru sorgulama başarılı. Öğrenci demografik bilgileri ve daha önceden kaydedilmiş veriler veritabanından forma yüklendi.</span></div>
                            <button type="button" class="z-messagebox-button z-button">Tamam</button>
                        </div>`);
                    } else if (dialogMode === 'no_match') {
                        appendDialogWithAutoClose(document, `<div class="z-messagebox-window z-window z-window-highlighted">
                            <div class="z-window-header">Sorgu Hatası</div>
                            <div class="z-messagebox">
                                <p>Başvuru sorgulama başarısız!</p>
                                <p>Hata Kodu: Veri Bulunamadı</p>
                                <p>Detay: Kayıt bulunamadı</p>
                            </div>
                            <button type="button" class="z-messagebox-button z-button">Tamam</button>
                        </div>`);
                    } else if (dialogMode === 'unrecognised') {
                        appendDialogWithAutoClose(document, `<div class="z-messagebox-window z-window z-window-highlighted">
                            <div class="z-window-header">Sistem Uyarısı 2026-08-1234567</div>
                            <div class="z-messagebox"><span class="z-label">Gizli Öğrenci 16323286 85797</span></div>
                            <button type="button" class="z-messagebox-button z-button">Tamam</button>
                        </div>`);
                    }
                    resolve({ success: true, freshResponse: true });
                }, 750);
            })
        }
    };

    try {
        const foundPromise = lookupGocnetRecord(document, '2026-08-1234567', { requestId: 'fake-found-1' });
        await flushMicrotasks();
        t.mock.timers.tick(750);
        const foundRes = await foundPromise;
        assert.deepEqual(foundRes, { state: 'found', basvuruKayitNo: '16323286', islemKayitNo: '85797' });
        assert.equal(document.querySelector('.z-messagebox-window'), null);

        dialogMode = 'no_match';
        const noMatchPromise = lookupGocnetRecord(document, '2026-08-1234568', { requestId: 'fake-nomatch-1' });
        await flushMicrotasks();
        t.mock.timers.tick(750);
        const noMatchRes = await noMatchPromise;
        assert.deepEqual(noMatchRes, { state: 'no_match' });
        assert.equal(document.querySelector('.z-messagebox-window'), null);

        dialogMode = 'unrecognised';
        const unrecognisedPromise = lookupGocnetRecord(document, '2026-08-1234569', { requestId: 'fake-unrec-1' });
        await flushMicrotasks();
        t.mock.timers.tick(750);
        const unrecognisedRes = await unrecognisedPromise;
        assert.equal(unrecognisedRes.state, 'unknown');
        assert.equal(unrecognisedRes.reason, 'result_unrecognised: sistem uyarısı');
        assert.equal(unrecognisedRes.reason.includes('2026-08-1234567'), false);
        assert.equal(unrecognisedRes.reason.includes('16323286'), false);
        assert.equal(unrecognisedRes.reason.includes('85797'), false);
        assert.equal(unrecognisedRes.reason.includes('gizli'), false);
        document.querySelector('.z-messagebox-window')?.remove();

        assert.equal(timingLogs.length, 3);
        const expectedStates = ['found', 'no_match', 'unknown'];
        timingLogs.forEach((entry, index) => {
            assert.deepEqual(Object.keys(entry).sort(), ['queryMs', 'readMs', 'state', 'totalMs']);
            assert.equal(Number.isFinite(entry.queryMs) && entry.queryMs >= 0 && entry.queryMs < 12_000, true);
            assert.equal(Number.isFinite(entry.readMs) && entry.readMs >= 0 && entry.readMs < 12_000, true);
            assert.equal(Number.isFinite(entry.totalMs) && entry.totalMs >= 0 && entry.totalMs < 12_000, true);
            assert.equal(entry.state, expectedStates[index]);
            const serialized = JSON.stringify(entry);
            assert.equal(serialized.includes('2026-08-1234567'), false);
            assert.equal(serialized.includes('16323286'), false);
            assert.equal(serialized.includes('85797'), false);
        });
        assert.deepEqual(counts(), { saveClicks: 0, uploadClicks: 0, uploadChanges: 0 });
    } finally {
        console.info = originalInfo;
        if (previousChrome === undefined) delete globalThis.chrome;
        else globalThis.chrome = previousChrome;
        t.mock.timers.reset();
        dom.window.close();
    }
});

test('YOKSIS_GOCNET_LOOKUP and background LOOKUP_GOCNET_RECORD wait 120s for the slow live query and 130s in total under fake clocks', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { dom } = buildLookupDom();
    const { window } = dom;
    window.setTimeout = globalThis.setTimeout;
    window.clearTimeout = globalThis.clearTimeout;
    let controllerListener = null;

    window.chrome = {
        runtime: {
            id: 'test-extension-id',
            onMessage: { addListener(listener) { controllerListener = listener; } },
            sendMessage: async () => ({ success: true, freshResponse: true })
        }
    };

    try {
        vm.runInContext(controllerSource, dom.getInternalVMContext());
        assert.ok(controllerListener);

        let controllerSettled = false;
        const controllerPromise = new Promise((resolveResponse) => {
            controllerListener(
                {
                    action: 'YOKSIS_GOCNET_LOOKUP',
                    requestId: 'lookup-timeout-120s',
                    portalTabId: 7,
                    applicationNumber: '2026-08-1234567'
                },
                { id: 'test-extension-id' },
                (value) => {
                    controllerSettled = true;
                    resolveResponse(normalizeCrossRealm(value));
                }
            );
        });

        await flushMicrotasks();
        t.mock.timers.tick(119_999);
        await flushMicrotasks();
        assert.equal(controllerSettled, false);

        t.mock.timers.tick(1);
        const controllerTimeoutRes = await controllerPromise;
        assert.deepEqual(controllerTimeoutRes, {
            requestId: 'lookup-timeout-120s',
            state: 'unknown',
            reason: 'form_result_timeout'
        });

        const messageListeners = [];
        const bgContext = vm.createContext({
            URL, Date, Set, Map, Object, Number, String, Array, Promise,
            setTimeout, clearTimeout, setInterval, clearInterval,
            console: { info() {}, warn() {}, error() {} },
            chrome: {
                runtime: {
                    lastError: null,
                    onStartup: { addListener() {} },
                    onInstalled: { addListener() {} },
                    onMessage: { addListener(listener) { messageListeners.push(listener); } },
                    getManifest: () => ({
                        content_scripts: [{
                            matches: ['https://portal.example.edu/*', 'http://localhost/*'],
                            js: ['portal-security.js', 'bridge.js']
                        }]
                    }),
                    getPlatformInfo: (cb) => cb?.({})
                },
                storage: {
                    local: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() },
                    session: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() }
                },
                tabs: {
                    onUpdated: { addListener() {} },
                    query: (_q, cb) => cb([{ id: 77, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }]),
                    get: (tabId, cb) => cb({ id: tabId, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }),
                    sendMessage: () => {}
                },
                scripting: { executeScript: async () => [] }
            }
        });
        bgContext.globalThis = bgContext;
        vm.runInContext(portalSecuritySource, bgContext);
        vm.runInContext(storageLifecycleSource, bgContext);
        vm.runInContext(backgroundSource, bgContext);

        let bgSettled = false;
        const bgPromise = new Promise((resolveResponse) => {
            messageListeners[0](
                {
                    source: 'IKAMET_PORTAL',
                    action: 'LOOKUP_GOCNET_RECORD',
                    requestId: 'bg-timeout-130s',
                    applicationNumber: '2026-08-1234567'
                },
                { tab: { id: 12, url: 'https://portal.example.edu/yetkili/' }, frameId: 0 },
                (value) => {
                    bgSettled = true;
                    resolveResponse(normalizeCrossRealm(value));
                }
            );
        });

        await flushMicrotasks();
        t.mock.timers.tick(129_999);
        await flushMicrotasks();
        assert.equal(bgSettled, false);

        t.mock.timers.tick(1);
        const bgTimeoutRes = await bgPromise;
        assert.deepEqual(bgTimeoutRes, {
            success: false,
            requestId: 'bg-timeout-130s',
            state: 'unknown',
            reason: 'lookup_timeout'
        });
    } finally {
        t.mock.timers.reset();
        dom.window.close();
    }
});

test('lookupGocnetRecord recognises live YÖKSİS Verileri Doldurudu header spelling and clicks Tamam', async () => {
    const { dom, counts } = buildLookupDom();
    const { document } = dom.window;

    document.querySelector('[data-fixture="query-btn"]').addEventListener('click', () => {
        document.querySelector('input[readonly]').value = '16323286';
        document.querySelector('[data-fixture="islem-kayit-no"]').textContent = '-(İşlem Henüz Başlatılmadı)-';
        appendDialogWithAutoClose(document, `<div class="z-messagebox-window z-window z-window-highlighted">
            <div class="z-window-header">Sorgulama Başarılı (YÖKSİS Verileri Doldurudu)</div>
            <div class="z-messagebox"><span class="z-label">Başvuru sorgulama başarılı. YÖKSİS veritabanından öğrencinin aktif öğrenim bilgileri bulundu ve forma otomatik dolduruldu.</span></div>
            <button type="button" class="z-messagebox-button z-button">Tamam</button>
        </div>`);
    });

    const result = await lookupGocnetRecord(document, '2026-08-1234567', { timeoutMs: 100 });
    assert.deepEqual(result, { state: 'found', basvuruKayitNo: '16323286' });
    assert.equal(document.querySelector('.z-messagebox-window'), null);
    assert.deepEqual(counts(), { saveClicks: 0, uploadClicks: 0, uploadChanges: 0 });
    dom.window.close();
});

function buildStudentLookupDom(rowsHtml = '') {
    const html = `<!doctype html><html lang="tr"><body><main>
        <section>
            <h2>1. E-İkamet Başvuru Sorgulama</h2>
            <table><tbody><tr>
                <td><span class="z-label">E-İkamet Başvuru No:</span></td>
                <td><input type="text" data-fixture="query-input" value=""></td>
                <td><button type="button" data-fixture="query-btn">Başvuru Sorgula</button></td>
            </tr></tbody></table>
        </section>
        <section>
            <h3>2. Öğrenci Bilgileri</h3>
            <table><tbody>
                <tr>
                    <td><span class="z-label">Başvuru Kayıt No:</span></td>
                    <td><input type="text" readonly data-fixture="basvuru-input" value=""></td>
                </tr>
                <tr>
                    <td><span class="z-label">Mevcut GöçNet İşlem Kayıt No:</span></td>
                    <td class="z-hbox-separator"><img alt=""></td>
                    <td><span class="z-label" data-fixture="islem-kayit-no">-(İşlem Henüz Başlatılmadı)-</span></td>
                </tr>
            </tbody></table>
            <button type="button" data-fixture="save-btn">İşlemi Başlat / Kaydet</button>
            <button type="button" data-fixture="upload-btn">Yükle</button>
            <input type="file" data-fixture="upload-input">
        </section>
        <section>
            <h2>Kayıtlı İkamet İşlemleri Listesi (Veritabanı Geçmişi &amp; Takip)</h2>
            <input type="text" placeholder="Tüm veya kısmi no..." value="">
            <input type="text" placeholder="Öğrenci no..." value="">
            <select><option value="" selected>-- Tümü --</option><option value="completed">Tamamlandı</option></select>
            <button type="button" class="z-button">Kayıtları Listele</button>
            <div class="z-listbox">
                <div class="z-listbox-header"><table><thead><tr>
                    <th>ID</th><th>E-İkamet Başvuru No</th><th>Öğrenci No</th><th>GöçNet Kayıt No</th><th>Kayıt Tarihi</th><th>İşlemler</th>
                </tr></thead></table></div>
                <div class="z-listbox-body"><table><tbody data-fixture="rows">${rowsHtml}</tbody></table></div>
            </div>
        </section>
    </main></body></html>`;
    const dom = new JSDOM(html, { url: 'https://yoksis.yok.gov.tr/menu/gocnet-iletim', runScripts: 'outside-only', pretendToBeVisual: true });
    return dom;
}

test('student-number lookup handles no_match, single match, multiple matches sorting, and filter mismatch safely', async () => {
    const previousChrome = globalThis.chrome;
    const commands = [];
    let currentRowsHtml = '';
    let onSelectRow = () => {};
    let dom = buildStudentLookupDom('');

    globalThis.chrome = {
        runtime: {
            sendMessage: async (message) => {
                commands.push(message.command);
                if (message.command?.action === 'queryGocnetRecordsByStudent') {
                    dom.window.document.querySelector('[data-fixture="rows"]').innerHTML = currentRowsHtml;
                    return { success: true, freshResponse: true };
                }
                if (message.command?.action === 'selectGocnetRecordRow') {
                    onSelectRow(message.command);
                    return { success: true, freshResponse: true };
                }
                return { success: false };
            }
        }
    };

    try {
        // 0 matches
        currentRowsHtml = '';
        const noMatch = await lookupGocnetRecord(dom.window.document, { studentNumber: '99000000001' }, { requestId: 'stu-0', timeoutMs: 200 });
        assert.deepEqual(noMatch, { state: 'no_match' });
        assert.equal(commands.some((cmd) => cmd.action === 'selectGocnetRecordRow'), false);

        // Single match with "Sorgulama Başarılı (DB Kaydı Yüklendi)" dialog (minimal body text)
        commands.length = 0;
        currentRowsHtml = `<tr class="z-listitem">
            <td>10</td><td>2026-08-1234567</td><td>99000000001</td><td>70001</td><td>15.03.2026</td>
            <td><button class="z-button">Seç &amp; Yükle</button></td>
        </tr>`;
        onSelectRow = (cmd) => {
            dom.window.document.querySelector('[data-fixture="query-input"]').value = cmd.applicationNumber;
            dom.window.document.querySelector('[data-fixture="basvuru-input"]').value = '16323286';
            dom.window.document.querySelector('[data-fixture="islem-kayit-no"]').textContent = '85797 (TAMAMLANDI)';
            appendDialogWithAutoClose(dom.window.document, `<div class="z-messagebox-window">
                <div class="z-window-header">Sorgulama Başarılı (DB Kaydı Yüklendi)</div>
                <div class="z-messagebox">Kayıt forma yüklendi.</div>
                <button type="button" class="z-messagebox-button">Tamam</button>
            </div>`);
        };
        const single = await lookupGocnetRecord(dom.window.document, { studentNumber: '99000000001' }, { requestId: 'stu-1', timeoutMs: 200 });
        assert.deepEqual(single, {
            state: 'found',
            eIkametNo: '2026-08-1234567',
            basvuruKayitNo: '16323286',
            islemKayitNo: '85797'
        });
        assert.equal(dom.window.document.querySelector('.z-messagebox-window'), null);
        assert.equal(commands[1].action, 'selectGocnetRecordRow');
        assert.equal(commands[1].applicationNumber, '2026-08-1234567');

        // Multiple matches: newest date wins, tie-breaks by numeric ID descending, unparseable date sorts last
        commands.length = 0;
        dom.window.document.querySelector('[data-fixture="query-input"]').value = '';
        dom.window.document.querySelector('[data-fixture="basvuru-input"]').value = '';
        currentRowsHtml = `
            <tr class="z-listitem"><td>99</td><td>2026-08-0000001</td><td>99000000001</td><td>1</td><td>bad-date</td><td><button class="z-button">Seç &amp; Yükle</button></td></tr>
            <tr class="z-listitem"><td>12</td><td>2026-08-0000002</td><td>99000000001</td><td>2</td><td>01.05.2026</td><td><button class="z-button">Seç &amp; Yükle</button></td></tr>
            <tr class="z-listitem"><td>25</td><td>2026-08-0000003</td><td>99000000001</td><td>3</td><td>01.05.2026</td><td><button class="z-button">Seç &amp; Yükle</button></td></tr>
            <tr class="z-listitem"><td>50</td><td>2026-08-0000004</td><td>99000000001</td><td>4</td><td>20.04.2026</td><td><button class="z-button">Seç &amp; Yükle</button></td></tr>
        `;
        const multi = await lookupGocnetRecord(dom.window.document, { studentNumber: '99000000001' }, { requestId: 'stu-multi', timeoutMs: 200 });
        assert.deepEqual(multi, {
            state: 'found',
            eIkametNo: '2026-08-0000003',
            basvuruKayitNo: '16323286',
            islemKayitNo: '85797',
            multipleMatches: true
        });
        assert.equal(commands[1].applicationNumber, '2026-08-0000003');

        // Filter mismatch: row for another student fails closed
        commands.length = 0;
        currentRowsHtml = `<tr class="z-listitem">
            <td>10</td><td>2026-08-9999999</td><td>99000000099</td><td>70002</td><td>15.03.2026</td>
            <td><button class="z-button">Seç &amp; Yükle</button></td>
        </tr>`;
        const mismatch = await lookupGocnetRecord(dom.window.document, { studentNumber: '99000000001' }, { requestId: 'stu-mismatch', timeoutMs: 200 });
        assert.deepEqual(mismatch, { state: 'unknown', reason: 'row_mismatch' });
        assert.equal(commands.some((cmd) => cmd.action === 'selectGocnetRecordRow'), false);
    } finally {
        if (previousChrome === undefined) delete globalThis.chrome;
        else globalThis.chrome = previousChrome;
        dom.window.close();
    }
});

test('background forwards studentNumber lookup, returns eIkametNo and multipleMatches, and allowlists new ZK commands', async () => {
    const messageListeners = [];
    const sentTabMessages = [];
    const executedCommands = [];
    const controllerReply = {
        requestId: 'req-stu',
        state: 'found',
        eIkametNo: '2026-08-1234567',
        basvuruKayitNo: '16323286',
        islemKayitNo: '85797',
        multipleMatches: true
    };

    const context = vm.createContext({
        URL, Date, Set, Map, Object, Number, String, Array, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval,
        console: { info() {}, warn() {}, error() {} },
        chrome: {
            runtime: {
                lastError: null,
                onStartup: { addListener() {} },
                onInstalled: { addListener() {} },
                onMessage: { addListener(listener) { messageListeners.push(listener); } },
                getManifest: () => ({
                    content_scripts: [{
                        matches: ['https://portal.example.edu/*'],
                        js: ['portal-security.js', 'bridge.js']
                    }]
                }),
                getPlatformInfo: (cb) => cb?.({})
            },
            storage: {
                local: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() },
                session: { get: (_k, cb) => cb?.({}), set: (_v, cb) => cb?.(), remove: (_k, cb) => cb?.() }
            },
            tabs: {
                onUpdated: { addListener() {} },
                query: (_q, cb) => cb([{ id: 77, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }]),
                get: (tabId, cb) => cb({ id: tabId, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }),
                sendMessage: (tabId, msg, optionsOrCb, maybeCb) => {
                    const cb = typeof optionsOrCb === 'function' ? optionsOrCb : maybeCb;
                    sentTabMessages.push({ tabId, msg });
                    cb(controllerReply);
                }
            },
            scripting: {
                executeScript: async (details) => {
                    if (typeof details.func === 'function') {
                        executedCommands.push(details.args?.[0]);
                        return [{ result: { success: true, freshResponse: true } }];
                    }
                    return [];
                }
            }
        }
    });
    context.globalThis = context;
    vm.runInContext(portalSecuritySource, context);
    vm.runInContext(storageLifecycleSource, context);
    vm.runInContext(backgroundSource, context);

    const listener = messageListeners[0];
    const dispatch = (msg, sender) => new Promise((resolveResponse) => {
        let settled = false;
        let response;
        let returned = false;
        const asyncKeepOpen = listener(msg, sender, (value) => {
            settled = true;
            response = normalizeCrossRealm(value);
            if (returned) resolveResponse(response);
        });
        returned = true;
        if (settled || !asyncKeepOpen) resolveResponse(response);
    });

    const lookupRes = await dispatch({
        source: 'IKAMET_PORTAL',
        action: 'LOOKUP_GOCNET_RECORD',
        requestId: 'req-stu',
        studentNumber: '99000000001'
    }, { tab: { id: 12, url: 'https://portal.example.edu/yetkili/' }, frameId: 0 });
    assert.deepEqual(lookupRes, {
        success: true,
        requestId: 'req-stu',
        state: 'found',
        basvuruKayitNo: '16323286',
        islemKayitNo: '85797',
        eIkametNo: '2026-08-1234567',
        multipleMatches: true
    });
    assert.deepStrictEqual(normalizeCrossRealm(sentTabMessages[0]), {
        tabId: 77,
        msg: {
            action: 'YOKSIS_GOCNET_LOOKUP',
            requestId: 'req-stu',
            portalTabId: 12,
            studentNumber: '99000000001'
        }
    });

    const yoksisSender = { tab: { id: 77, url: 'https://yoksis.yok.gov.tr/menu/gocnet.zul' }, frameId: 0 };
    const allowByStudent = await dispatch({
        action: 'YOKSIS_ZK_COMMAND',
        command: { action: 'queryGocnetRecordsByStudent', studentNumber: '99000000001', requestId: 'cmd-1' }
    }, yoksisSender);
    assert.equal(allowByStudent.success, true);

    const allowSelect = await dispatch({
        action: 'YOKSIS_ZK_COMMAND',
        command: { action: 'selectGocnetRecordRow', studentNumber: '99000000001', applicationNumber: '2026-08-1234567', requestId: 'cmd-2' }
    }, yoksisSender);
    assert.equal(allowSelect.success, true);

    const rejectBadStudent = await dispatch({
        action: 'YOKSIS_ZK_COMMAND',
        command: { action: 'queryGocnetRecordsByStudent', studentNumber: 'bad', requestId: 'cmd-3' }
    }, yoksisSender);
    assert.equal(rejectBadStudent.success, false);

    const rejectBadSelect = await dispatch({
        action: 'YOKSIS_ZK_COMMAND',
        command: { action: 'selectGocnetRecordRow', studentNumber: '99000000001', applicationNumber: 'invalid', requestId: 'cmd-4' }
    }, yoksisSender);
    assert.equal(rejectBadSelect.success, false);
});
