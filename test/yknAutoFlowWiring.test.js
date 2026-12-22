/**
 * @fileoverview YKN otomatik zincir bağlama (Görev 2B) sözleşme ve davranış testleri.
 * `src/ui/passportCropperModal.js` dışa aktarımları, `src/managers/yknManager.js`
 * durum makinesi bağlantıları, açma/kapama anahtarı, `ykn:auto-run` olayı ve
 * kırmızı çizgi (YÖKSİS kaydet / Apply yazma yasağı) denetimlerini kapsar.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { LAST_ENTRY_PANEL_HTML, continueWithLastEntryDate } from './helpers/ykn-last-entry-date.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(testDirectory, '..');

const yknManagerSource = await readFile(resolve(projectRoot, 'src/managers/yknManager.js'), 'utf8');
const cropperModalSource = await readFile(resolve(projectRoot, 'src/ui/passportCropperModal.js'), 'utf8');
const autoFlowSource = await readFile(resolve(projectRoot, 'src/managers/yknAutoFlow.js'), 'utf8');
const docGuardSource = await readFile(resolve(projectRoot, 'src/services/passportDocumentGuard.js'), 'utf8');
const faceCropSource = await readFile(resolve(projectRoot, 'src/services/passportFaceCrop.js'), 'utf8');

const ALLOWED_EXTENSION_ACTIONS = new Set([
    'PING',
    'SEARCH_STUDENT',
    'EXTRACT_KABUL_CODE',
    'TRANSFER_TO_YOKSIS',
    'COPY_APPLY_DATA',
    'FILL_YOKSIS_FORM',
    'READ_APPLY_DOCUMENT',
    'SAVE_CROPPED_PHOTO'
]);

const PORTAL_FIXTURE_HTML = `<!doctype html>
<html>
<body>
    <div id="toast-container"></div>
    <div id="ykn-extension-status" hidden>
        <div id="ykn-extension-status-title"></div>
        <div id="ykn-extension-status-message"></div>
        <a id="btn-ykn-extension-download" href="#"></a>
        <button id="btn-ykn-extension-recheck" type="button"></button>
    </div>
    <div class="form-group ykn-search-row">
        <input type="text" id="ykn-passport-input" />
        <button type="button" id="btn-ykn-search">Ara</button>
    </div>
    <div id="ykn-student-result" style="display:none">
        <h4 id="ykn-student-name"></h4>
        <div id="ykn-fields-panel" style="display:none">
            <span id="ykn-missing-badge"></span>
            <div id="ykn-missing-alert"></div>
            <input id="ykn-issue-date" />
            <input id="ykn-expiry-date" />
            <input id="ykn-birth-place" />
            <input id="ykn-issuing-authority" />
            <input id="ykn-mother-name" />
            <input id="ykn-father-name" />
            <input id="ykn-birth-date" />
            <input type="radio" name="ykn-cinsiyet" id="ykn-cinsiyet-erkek" value="Erkek" />
            <input type="radio" name="ykn-cinsiyet" id="ykn-cinsiyet-kadin" value="Kadın" />
            <input type="radio" name="ykn-medeni-hal" id="ykn-medeni-bekar" value="Bekar" />
            <input type="radio" name="ykn-medeni-hal" id="ykn-medeni-evli" value="Evli" />
        </div>
        ${LAST_ENTRY_PANEL_HTML}
            <div id="ykn-pro-actions" style="display:none">
            <button type="button" id="btn-read-acceptance">1. Kabul Mektubu</button>
            <button type="button" id="btn-copy">2. Bilgileri Al</button>
        </div>
        <div id="ykn-steps-container">
            <span id="ykn-step-indicator"></span>
            <button type="button" id="btn-ykn-copy-letter"></button>
            <button type="button" id="btn-ykn-transfer-yoksis"></button>
            <button type="button" id="btn-ykn-copy-info"></button>
            <button type="button" id="btn-ykn-paste-yoksis"></button>
        </div>
    </div>
    <div id="ykn-status-container">
        <div id="ykn-status-empty"></div>
    </div>
    <span id="ykn-status-count"></span>

    <div id="passport-cropper-modal">
        <img id="passport-cropper-image" />
        <input id="passport-rotation-slider" type="range" value="0" />
        <span id="passport-rotation-angle-label">0°</span>
        <button id="btn-passport-rotate-left" type="button"></button>
        <button id="btn-passport-rotate-right" type="button"></button>
        <button id="btn-passport-fine-minus" type="button"></button>
        <button id="btn-passport-fine-plus" type="button"></button>
        <button id="btn-passport-aspect-ratio" type="button"></button>
        <button id="btn-passport-crop-download" type="button"></button>
        <button id="btn-passport-crop-transfer" type="button"></button>
        <button id="btn-passport-crop-cancel" type="button"></button>
        <button id="btn-passport-crop-close" type="button"></button>
        <div id="passport-page-selector"></div>
        <div id="passport-source-selector">
            <select id="passport-source-select"></select>
        </div>
        <span id="passport-page-info"></span>
        <button id="btn-passport-prev-page" type="button"></button>
        <button id="btn-passport-next-page" type="button"></button>
        <div id="cropper-missing-fields-box">
            <input id="cropper-input-issue-date" />
            <input id="cropper-input-expiry-date" />
            <input id="cropper-input-authority" />
            <select id="cropper-select-gender">
                <option value="">Seçin</option>
                <option value="Erkek">Erkek</option>
                <option value="Kadın">Kadın</option>
            </select>
            <select id="cropper-select-medeni">
                <option value="">Seçin</option>
                <option value="Bekar">Bekar</option>
                <option value="Evli">Evli</option>
            </select>
        </div>
    </div>
</body>
</html>`;

/**
 * JSDOM tabanlı tarayıcı ortamı kurar ve test sonunda küresel değişkenleri geri yükler.
 *
 * @param {{ storageEntries?: Record<string, string>, throwingStorage?: boolean }} [options={}]
 */
function createDomEnvironment({ storageEntries = {}, throwingStorage = false } = {}) {
    const dom = new JSDOM(PORTAL_FIXTURE_HTML, { url: 'http://localhost:5173/yetkili/' });
    const { window } = dom;
    const postedMessages = [];
    const fetchCalls = [];
    const activeTimers = new Set();

    const prevGlobals = {
        window: globalThis.window,
        document: globalThis.document,
        CustomEvent: globalThis.CustomEvent,
        Event: globalThis.Event,
        HTMLElement: globalThis.HTMLElement,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        fetch: globalThis.fetch,
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout
    };

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;

    globalThis.setTimeout = (fn, ms, ...args) => {
        const id = origSetTimeout(() => {
            activeTimers.delete(id);
            fn(...args);
        }, ms);
        if (typeof id?.unref === 'function') id.unref();
        activeTimers.add(id);
        return id;
    };
    globalThis.clearTimeout = (id) => {
        activeTimers.delete(id);
        return origClearTimeout(id);
    };

    const backingStore = new Map(Object.entries(storageEntries));
    const mockStorage = {
        getItem(key) {
            if (throwingStorage) throw new Error('storage disabled');
            return backingStore.has(key) ? backingStore.get(key) : null;
        },
        setItem(key, value) {
            if (throwingStorage) throw new Error('storage disabled');
            backingStore.set(key, String(value));
        },
        removeItem(key) {
            if (throwingStorage) throw new Error('storage disabled');
            backingStore.delete(key);
        }
    };
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: mockStorage
    });

    window.postMessage = (payload) => {
        postedMessages.push(payload);
    };
    window.HTMLAnchorElement.prototype.click = () => {};

    globalThis.window = window;
    globalThis.document = window.document;
    globalThis.CustomEvent = window.CustomEvent;
    globalThis.Event = window.Event;
    globalThis.HTMLElement = window.HTMLElement;
    globalThis.requestAnimationFrame = (cb) => cb();
    globalThis.fetch = async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        return {
            ok: true,
            async json() {
                return { downloadUrl: '/downloads/ykn-eklentisi-test.zip', version: '1.0.0' };
            }
        };
    };

    return {
        dom,
        window,
        document: window.document,
        Event: window.Event,
        CustomEvent: window.CustomEvent,
        backingStore,
        postedMessages,
        fetchCalls,
        sendExtensionMessage(data) {
            assert.equal(typeof window.__YKN_PORTAL_MSG_HANDLER__, 'function', 'message handler kayıtlı olmalı');
            window.__YKN_PORTAL_MSG_HANDLER__({
                source: window,
                data: {
                    source: 'EXTENSION',
                    ...data
                }
            });
        },
        cleanup() {
            for (const id of activeTimers) {
                origClearTimeout(id);
            }
            activeTimers.clear();
            globalThis.setTimeout = prevGlobals.setTimeout;
            globalThis.clearTimeout = prevGlobals.clearTimeout;
            globalThis.window = prevGlobals.window;
            globalThis.document = prevGlobals.document;
            globalThis.CustomEvent = prevGlobals.CustomEvent;
            globalThis.Event = prevGlobals.Event;
            globalThis.HTMLElement = prevGlobals.HTMLElement;
            globalThis.requestAnimationFrame = prevGlobals.requestAnimationFrame;
            globalThis.fetch = prevGlobals.fetch;
            dom.window.close();
        }
    };
}

// ============================================================================
// 1. Kaynak sözleşmesi testleri (2B.1 & 2B.2)
// ============================================================================

test('2B.1: yknManager.js scorePassportPageText işlevini passportPageScore modülünden içe aktarır ve özel kopyasını barındırmaz', () => {
    assert.match(yknManagerSource, /import\s*\{\s*scorePassportPageText\s*\}\s*from\s*['"]\.\.\/utils\/passportPageScore\.js['"]/);
    assert.doesNotMatch(yknManagerSource, /function\s+scorePassportPageText\s*\(/);
});

test('2B.2: yknManager.js 2A saf modüllerini içe aktarır ve zorunlu noktalara bağlar', () => {
    assert.match(yknManagerSource, /import\s*\{\s*createYknAutoFlow\s*\}\s*from\s*['"]\.\/yknAutoFlow\.js['"]/);
    assert.match(yknManagerSource, /import\s*\{\s*evaluatePassportPage\s*\}\s*from\s*['"]\.\.\/services\/passportDocumentGuard\.js['"]/);
    assert.match(yknManagerSource, /import\s*\{\s*detectFaceCrop\s*\}\s*from\s*['"]\.\.\/services\/passportFaceCrop\.js['"]/);

    assert.match(yknManagerSource, /ykn-auto-flow-v1/);
    assert.match(yknManagerSource, /autoFlow\.onSearchDone\(/);
    assert.match(yknManagerSource, /autoFlow\.onSearchDone\(\s*null\s*\)/);
    assert.match(yknManagerSource, /autoFlow\.onYoksisReady\(\)/);
    assert.match(yknManagerSource, /ykn:cropper-ready/);
    assert.match(yknManagerSource, /ykn:auto-run/);
    assert.match(yknManagerSource, /ykn:auto-flow-status/);
});

test('2B.2 & 2B.4: passportCropperModal.js gerekli işlevleri dışa aktarır ve ready() içinde ykn:cropper-ready yayınlar', () => {
    assert.match(cropperModalSource, /export\s+function\s+applyCropBox\s*\(/);
    assert.match(cropperModalSource, /export\s+function\s+submitCropperTransfer\s*\(/);
    assert.match(cropperModalSource, /export\s+function\s+setCropperDefaults\s*\(/);
    assert.match(cropperModalSource, /export\s+function\s+getCropperGender\s*\(/);
    assert.match(cropperModalSource, /ykn:cropper-ready/);
});

test('2B.6: Tek Tık akışı çalışırken otomatik zincir ve ykn:auto-run devreye girmez', () => {
    assert.match(
        yknManagerSource,
        /function\s+isOneClickRunning\s*\(\s*\)\s*\{\s*return\s+oneClickWorkflow\?\.status\s*===\s*['"]running['"];\s*\}/
    );
    // (1) Arama bitiş dalı: Tek Tık çalışıyorsa autoFlow atlanır, özgün dallar korunur
    assert.match(
        yknManagerSource,
        /if\s*\(\s*!isOneClickRunning\(\)\s*&&\s*\(\s*autoFlow\.isActive\(\)\s*\|\|\s*isAutoFlowEnabled\(\)\s*\)\s*\)[\s\S]*?else\s+if\s*\(\s*shouldAutoRunAcceptanceAfterSearch\s*\)[\s\S]*?else\s+if\s*\(\s*shouldAutoRunCopyAfterSearch\s*\)/
    );
    // (2) Kırpıcı hazır ve YÖKSİS hazır noktalarında Tek Tık koruması
    assert.match(
        yknManagerSource,
        /const\s+cropperReadyHandler\s*=\s*\(event\)\s*=>\s*\{\s*if\s*\(\s*isOneClickRunning\(\)\s*\)\s*\{\s*return;\s*\}[\s\S]*?autoFlow\.onCropperReady\(/
    );
    assert.match(
        yknManagerSource,
        /if\s*\(\s*!isOneClickRunning\(\)\s*\)\s*\{\s*autoFlow\.onYoksisReady\(\);\s*\}/
    );
    // (3) ykn:auto-run: Tek Tık çalışıyorsa başlatılmaz, durum mesajı ve olayı yayınlanır
    assert.match(
        yknManagerSource,
        /const\s+autoRunHandler\s*=\s*\(event\)\s*=>\s*\{[\s\S]*?if\s*\(\s*isOneClickRunning\(\)\s*\)\s*\{[\s\S]*?Tek Tık akışı sürüyor; Topi YKN zinciri başlatılmadı\.[\s\S]*?addStatus\([\s\S]*?['"]error['"][\s\S]*?ykn:auto-flow-status[\s\S]*?state:\s*['"]STOPPED['"][\s\S]*?level:\s*['"]error['"][\s\S]*?return;\s*\}/
    );
});

// ============================================================================
// 2. Kırpıcı modülü birim testleri (2B.4)
// ============================================================================

test('2B.4: passportCropperModal dışa aktarımları kırpma, varsayılan medeni hal, cinsiyet okuma ve ykn:cropper-ready olayını uygular', async () => {
    const env = createDomEnvironment();
    try {
        const cropperModule = await import('../src/ui/passportCropperModal.js');
        const {
            openPassportCropper,
            closePassportCropper,
            applyCropBox,
            submitCropperTransfer,
            setCropperDefaults,
            getCropperGender
        } = cropperModule;

        // Kırpıcı kapalıyken applyCropBox false döner
        assert.equal(applyCropBox({ x: 10, y: 20, width: 100, height: 133 }), false);

        const setDataCalls = [];
        let toBlobCalled = false;
        let readyEvents = [];
        let croppedEvents = [];

        env.window.addEventListener('ykn:cropper-ready', (e) => readyEvents.push(e.detail));
        env.window.addEventListener('ykn:photo-cropped', (e) => croppedEvents.push(e.detail));

        env.window.Cropper = class MockCropper {
            constructor(_image, options) {
                this.options = options;
                queueMicrotask(() => {
                    this.options.ready?.();
                });
            }
            getImageData() { return { rotate: 0 }; }
            rotateTo() {}
            setData(box) { setDataCalls.push(box); }
            getCroppedCanvas() {
                return {
                    toDataURL() { return 'data:image/jpeg;base64,MOCK'; },
                    toBlob(cb) {
                        toBlobCalled = true;
                        cb(new Blob(['mock'], { type: 'image/jpeg' }));
                    }
                };
            }
            destroy() {}
        };

        openPassportCropper({
            imageSrc: 'data:image/jpeg;base64,SRC',
            pages: [{ dataUrl: 'data:image/jpeg;base64,SRC', pageNumber: 1, text: 'P<TUR' }],
            initialPageIndex: 0,
            studentName: 'TEST OGRENCI',
            passportNo: 'AB12345',
            studentData: { cinsiyet: 'Kadın', medeniHali: '', genderSource: 'apply', maritalSource: 'unverified' }
        });

        await Promise.resolve();

        assert.equal(readyEvents.length, 1);
        assert.equal(readyEvents[0].pageIndex, 0);
        assert.equal(readyEvents[0].aspectRatio, 3 / 4);
        assert.equal(readyEvents[0].medeni, '');

        // getCropperGender mevcut cinsiyeti döner
        assert.equal(getCropperGender(), 'Kadın');

        // setCropperDefaults boş ve etkin medeni hali doldurur
        setCropperDefaults({ medeni: 'Bekar' });
        assert.equal(env.document.getElementById('cropper-select-medeni').value, 'Bekar');

        // Zaten doluysa üzerine yazmaz
        setCropperDefaults({ medeni: 'Evli' });
        assert.equal(env.document.getElementById('cropper-select-medeni').value, 'Bekar');

        // Disabled ise boş olsa bile yazmaz
        const medeniSelect = env.document.getElementById('cropper-select-medeni');
        medeniSelect.value = '';
        medeniSelect.disabled = true;
        setCropperDefaults({ medeni: 'Bekar' });
        assert.equal(medeniSelect.value, '');
        medeniSelect.disabled = false;

        // applyCropBox geçerli kutuyu setData'ya iletir
        assert.equal(applyCropBox({ x: 12, y: 24, width: 120, height: 160 }), true);
        assert.deepEqual(setDataCalls, [{ x: 12, y: 24, width: 120, height: 160 }]);
        assert.equal(applyCropBox({ x: 0, y: 0, width: 0, height: 100 }), false);

        // submitCropperTransfer yerel indirmeyi korur ve autoTransfer: true ile ykn:photo-cropped yayınlar
        submitCropperTransfer();
        assert.equal(toBlobCalled, true);
        assert.equal(croppedEvents.length, 1);
        assert.equal(croppedEvents[0].autoTransfer, true);

        closePassportCropper();
    } finally {
        env.cleanup();
    }
});

// ============================================================================
// 3. YKN Manager bağlama, anahtar ve olay testleri (2B.2 & 2B.5)
// ============================================================================

test('2B.2: Otomatik zincir anahtarı JS ile oluşturulur, varsayılan AÇIK olur ve localStorage ile saklanır', async () => {
    const env = createDomEnvironment();
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const toggle = env.document.querySelector('input[type="checkbox"]#ykn-auto-flow-toggle');
        assert.ok(toggle, 'Otomatik zincir onay kutusu oluşturulmalı');
        assert.equal(toggle.checked, true, 'Varsayılan durum açık olmalı');
        assert.match(toggle.parentElement.textContent, /Otomatik zincir/);

        toggle.checked = false;
        toggle.dispatchEvent(new env.Event('change'));
        assert.equal(env.backingStore.get('ykn-auto-flow-v1'), 'false');

        toggle.checked = true;
        toggle.dispatchEvent(new env.Event('change'));
        assert.equal(env.backingStore.get('ykn-auto-flow-v1'), 'true');
    } finally {
        env.cleanup();
    }
});

test('2B.2: localStorage hata fırlatsa bile initYknManager çökmez ve anahtar varsayılan açık kalır', async () => {
    const env = createDomEnvironment({ throwingStorage: true });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const toggle = env.document.querySelector('input[type="checkbox"]#ykn-auto-flow-toggle');
        assert.ok(toggle);
        assert.equal(toggle.checked, true);

        toggle.checked = false;
        assert.doesNotThrow(() => toggle.dispatchEvent(new env.Event('change')));
    } finally {
        env.cleanup();
    }
});

test('2B.2: Anahtar KAPALI iken arama bitince otomatik tıklama yapılmaz (bugünkü davranış korunur)', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'false' } });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const toggle = env.document.getElementById('ykn-auto-flow-toggle');
        assert.equal(toggle.checked, false);

        const inputPassport = env.document.getElementById('ykn-passport-input');
        const btnSearch = env.document.getElementById('btn-ykn-search');
        const btnReadAcceptance = env.document.getElementById('btn-read-acceptance');
        const btnCopy = env.document.getElementById('btn-copy');

        let acceptanceClicks = 0;
        let copyClicks = 0;
        btnReadAcceptance.addEventListener('click', () => { acceptanceClicks += 1; });
        btnCopy.addEventListener('click', () => { copyClicks += 1; });

        inputPassport.value = 'AB12345';
        btnSearch.click();

        const searchMsg = env.postedMessages.find((m) => m?.payload?.action === 'SEARCH_STUDENT');
        assert.ok(searchMsg, 'SEARCH_STUDENT gönderilmeli');
        const reqId = searchMsg.payload.requestId;

        env.sendExtensionMessage({ type: 'PONG', requestId: reqId });
        env.sendExtensionMessage({
            type: 'EVENT',
            action: 'STUDENT_DOCUMENTS_FOUND',
            requestId: reqId,
            data: {
                fullName: 'TEST OGRENCI',
                passportNo: 'AB12345',
                yoksisId: '123-ABC-45',
                documentsReady: true
            }
        });

        assert.equal(acceptanceClicks, 0, 'Anahtar kapalıyken 1. adım otomatik tıklanmamalı');
        assert.equal(copyClicks, 0, 'Anahtar kapalıyken 2. adım otomatik tıklanmamalı');
    } finally {
        env.cleanup();
    }
});

test('2B.5: Anahtar AÇIK iken arama → kabul mektubu → YÖKSİS hazır → kopyala zinciri çift tetiklenmeden ilerler ve durum olayı yayınlar', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const inputPassport = env.document.getElementById('ykn-passport-input');
        const btnSearch = env.document.getElementById('btn-ykn-search');
        const btnReadAcceptance = env.document.getElementById('btn-read-acceptance');
        const btnCopy = env.document.getElementById('btn-copy');

        let acceptanceClicks = 0;
        let copyClicks = 0;
        const statusEvents = [];
        btnReadAcceptance.addEventListener('click', () => { acceptanceClicks += 1; });
        btnCopy.addEventListener('click', () => { copyClicks += 1; });
        env.window.addEventListener('ykn:auto-flow-status', (e) => statusEvents.push(e.detail));

        inputPassport.value = 'CD98765';
        btnSearch.click();

        const searchMsg = env.postedMessages.find((m) => m?.payload?.action === 'SEARCH_STUDENT');
        const reqId = searchMsg.payload.requestId;

        env.sendExtensionMessage({ type: 'PONG', requestId: reqId });
        env.sendExtensionMessage({
            type: 'EVENT',
            action: 'STUDENT_DOCUMENTS_FOUND',
            requestId: reqId,
            data: {
                fullName: 'AYSE YILMAZ',
                passportNo: 'CD98765',
                yoksisId: '821-EC2-34',
                documentsReady: true
            }
        });

        assert.equal(acceptanceClicks, 1, '1. adım tam olarak bir kez tıklanmalı');
        assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, false);
        assert.equal(env.document.getElementById('ykn-last-entry-date').value, '', 'varsayılan tarih önerilmez');
        assert.ok(!env.postedMessages.some((m) => m?.payload?.action === 'TRANSFER_TO_YOKSIS'), 'tarih girilmeden YÖKSİS\'e geçilmez');
        continueWithLastEntryDate(env.document, '05.11.2025');

        const transferMsg = env.postedMessages.find((m) => m?.payload?.action === 'TRANSFER_TO_YOKSIS');
        assert.ok(transferMsg, 'TRANSFER_TO_YOKSIS gönderilmeli');
        assert.equal(transferMsg.payload.lastEntryDate, '2025-11-05');
        assert.equal('lastEntryDate' in transferMsg.payload.data, false, 'tarih geçici öğrenci verisiyle saklanmaz');
        assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, true);

        env.sendExtensionMessage({
            type: 'RESPONSE',
            action: 'TRANSFER_TO_YOKSIS',
            requestId: transferMsg.payload.requestId,
            response: { success: true, formReady: true }
        });

        assert.equal(copyClicks, 1, 'YÖKSİS hazır olunca 2. adım tam olarak bir kez tıklanmalı');
        assert.ok(statusEvents.length >= 2, 'ykn:auto-flow-status olayları yayınlanmalı');
        assert.ok(statusEvents.every((ev) => typeof ev.state === 'string' && typeof ev.message === 'string' && typeof ev.level === 'string'));
    } finally {
        env.cleanup();
    }
});

test('2B.5: ykn:auto-run olayı anahtar KAPALI olsa bile zinciri zorla başlatır; geçersiz pasaport numarasını yok sayar', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'false' } });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const inputPassport = env.document.getElementById('ykn-passport-input');
        const btnReadAcceptance = env.document.getElementById('btn-read-acceptance');
        let acceptanceClicks = 0;
        btnReadAcceptance.addEventListener('click', () => { acceptanceClicks += 1; });

        // Geçersiz pasaportlar yok sayılır
        env.window.dispatchEvent(new env.CustomEvent('ykn:auto-run', { detail: { passportNo: 'a b' } }));
        env.window.dispatchEvent(new env.CustomEvent('ykn:auto-run', { detail: { passportNo: '123' } }));
        assert.equal(env.postedMessages.filter((m) => m?.payload?.action === 'SEARCH_STUDENT').length, 0);

        // Geçerli pasaport (küçük harf) büyük harfe çevrilir, input'a yazılır ve zorla başlatılır
        env.window.dispatchEvent(new env.CustomEvent('ykn:auto-run', { detail: { passportNo: 'ab99887' } }));
        assert.equal(inputPassport.value, 'AB99887');

        const searchMsg = env.postedMessages.find((m) => m?.payload?.action === 'SEARCH_STUDENT');
        assert.ok(searchMsg, 'ykn:auto-run aramayı başlatmalı');
        assert.equal(searchMsg.payload.passportNo, 'AB99887');

        env.sendExtensionMessage({
            type: 'EVENT',
            action: 'STUDENT_DOCUMENTS_FOUND',
            requestId: searchMsg.payload.requestId,
            data: {
                fullName: 'MEHMET KAYA',
                passportNo: 'AB99887',
                yoksisId: '555-AA1-22',
                documentsReady: true
            }
        });

        assert.equal(acceptanceClicks, 1, 'Anahtar kapalı olsa da ykn:auto-run ile 1. adım tetiklenmeli');
    } finally {
        env.cleanup();
    }
});

test('2B.5: Yeni pasaport yazıldığında veya öğrenci bulunamadığında aktif zincir iptal olur', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();

        const inputPassport = env.document.getElementById('ykn-passport-input');
        const btnSearch = env.document.getElementById('btn-ykn-search');
        const btnCopy = env.document.getElementById('btn-copy');
        const statusEvents = [];
        let copyClicks = 0;

        btnCopy.addEventListener('click', () => { copyClicks += 1; });
        env.window.addEventListener('ykn:auto-flow-status', (e) => statusEvents.push(e.detail));

        // 1. Arama başlat ve ACCEPTANCE aşamasına geç
        inputPassport.value = 'ZZ11223';
        btnSearch.click();
        const searchMsg = env.postedMessages.find((m) => m?.payload?.action === 'SEARCH_STUDENT');
        env.sendExtensionMessage({
            type: 'EVENT',
            action: 'STUDENT_DOCUMENTS_FOUND',
            requestId: searchMsg.payload.requestId,
            data: {
                fullName: 'ZEYNEP DEMIR',
                passportNo: 'ZZ11223',
                yoksisId: '111-BB2-33',
                documentsReady: true
            }
        });
        continueWithLastEntryDate(env.document);
        const transferMsg = env.postedMessages.find((m) => m?.payload?.action === 'TRANSFER_TO_YOKSIS');
        assert.ok(transferMsg);

        // 2. Kullanıcı yeni pasaport yazıyor → zincir iptal olmalı
        inputPassport.value = 'YY99887';
        inputPassport.dispatchEvent(new env.Event('input'));

        assert.ok(
            statusEvents.some((ev) => ev.level === 'error' && /Yeni arama başlatıldı/.test(ev.message)),
            'Yeni pasaport yazıldığında iptal bildirimi yayınlanmalı'
        );

        // Eski TRANSFER_TO_YOKSIS yanıtı gelse bile 2. adım tetiklenmemeli
        env.sendExtensionMessage({
            type: 'RESPONSE',
            action: 'TRANSFER_TO_YOKSIS',
            requestId: transferMsg.payload.requestId,
            response: { success: true, formReady: true }
        });
        assert.equal(copyClicks, 0, 'İptal edilen zincirde 2. adım tıklanmamalı');

        // 3. Öğrenci bulunamadığında onSearchDone(null) çağrılmalı ve hata bildirilmeli
        const statusCountBefore = statusEvents.length;
        env.window.dispatchEvent(new env.CustomEvent('ykn:auto-run', { detail: { passportNo: 'XX00001' } }));
        const secondSearch = env.postedMessages.filter((m) => m?.payload?.action === 'SEARCH_STUDENT').at(-1);
        env.sendExtensionMessage({
            type: 'EVENT',
            action: 'STUDENT_NOT_FOUND',
            requestId: secondSearch.payload.requestId,
            error: 'Öğrenci bulunamadı'
        });

        const newErrorEvents = statusEvents.slice(statusCountBefore).filter((ev) => ev.level === 'error');
        assert.ok(newErrorEvents.length >= 1, 'STUDENT_NOT_FOUND durumunda zincir hata ile durmalı');
    } finally {
        env.cleanup();
    }
});

async function openLastEntryStep(env, passportNo = 'CD98765') {
    const { initYknManager } = await import('../src/managers/yknManager.js');
    initYknManager();
    env.document.getElementById('ykn-passport-input').value = passportNo;
    env.document.getElementById('btn-ykn-search').click();
    env.sendExtensionMessage({
        type: 'EVENT',
        action: 'STUDENT_DOCUMENTS_FOUND',
        requestId: env.postedMessages.find((m) => m?.payload?.action === 'SEARCH_STUDENT').payload.requestId,
        data: { fullName: 'AYSE YILMAZ', passportNo, yoksisId: '821-EC2-34', documentsReady: true }
    });
    return () => env.postedMessages.filter((m) => m?.payload?.action === 'TRANSFER_TO_YOKSIS');
}

for (const [chain, enabled] of [['kapalı', 'false'], ['açık', 'true']]) {
    for (const buttonId of ['btn-read-acceptance', 'btn-copy']) {
        test(`Apply'daki pasaport farklıysa arama döngüye girmez (zincir ${chain}, ${buttonId})`, async () => {
            const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': enabled } });
            try {
                const { initYknManager } = await import('../src/managers/yknManager.js');
                initYknManager();
                const input = env.document.getElementById('ykn-passport-input');
                const searches = () => env.postedMessages.filter((m) => m?.payload?.action === 'SEARCH_STUDENT');
                const answerLastSearch = (passportNo) => env.sendExtensionMessage({
                    type: 'EVENT', action: 'STUDENT_DOCUMENTS_FOUND', requestId: searches().at(-1).payload.requestId,
                    data: { fullName: 'AYSE YILMAZ', passportNo, yoksisId: '821-EC2-34', documentsReady: true }
                });
                input.value = 'CD98765';
                env.document.getElementById(buttonId).click();
                assert.equal(searches().length, 1);
                answerLastSearch('EF11111');
                env.document.getElementById(buttonId).click();
                assert.equal(searches().length, 1, 'aynı numara yeniden aranmaz');
                assert.match(env.document.getElementById('ykn-status-container').textContent, /pasaport numarası farklı: EF11111/);
                assert.equal(env.postedMessages.some((m) => m?.payload?.action === 'TRANSFER_TO_YOKSIS'), false);

                input.value = 'GH22222';
                env.document.getElementById(buttonId).click();
                assert.equal(searches().length, 2, 'kutuya başka numara yazılırsa yeni öğrenci aranır');
                assert.equal(searches().at(-1).payload.passportNo, 'GH22222');
            } finally { env.cleanup(); }
        });
    }
}

test('son giriş tarihi: boş, geçersiz ve ileri tarih YÖKSİS isteği göndermez', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const readTransfers = await openLastEntryStep(env);
        const nextYear = new Date().getFullYear() + 1;

        for (const text of ['', '31.02.2025', '5.1.25', `01.01.${nextYear}`]) {
            continueWithLastEntryDate(env.document, text);
            assert.equal(readTransfers().length, 0, text);
            assert.notEqual(env.document.getElementById('ykn-last-entry-error').textContent, '', text);
            assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, false);
        }
    } finally { env.cleanup(); }
});

test('son giriş tarihi: pasaport kutusu başka öğrenciye çevrildiyse eski öğrenciyle devam edilmez', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const readTransfers = await openLastEntryStep(env);
        env.document.getElementById('ykn-passport-input').value = 'YY99887';
        continueWithLastEntryDate(env.document);
        assert.equal(readTransfers().length, 0);
        assert.match(env.document.getElementById('ykn-last-entry-error').textContent, /yeniden arayın/);

        env.document.getElementById('btn-ykn-search').click();
        assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, true, 'yeni aramada adım kapanır');
        assert.equal(env.document.getElementById('ykn-last-entry-date').value, '', 'tarih sonraki öğrenciye taşınmaz');
    } finally { env.cleanup(); }
});

test('YÖKSİS kaydı bulamazsa mesaj ekranda gösterilir, düzeltilen tarihle zincir kaldığı yerden sürer', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const statusEvents = [];
        let copyClicks = 0;
        env.window.addEventListener('ykn:auto-flow-status', (e) => statusEvents.push(e.detail));
        env.document.getElementById('btn-copy').addEventListener('click', () => { copyClicks += 1; });
        const readTransfers = await openLastEntryStep(env);
        continueWithLastEntryDate(env.document, '05.11.2025');
        env.sendExtensionMessage({
            type: 'RESPONSE', action: 'TRANSFER_TO_YOKSIS', requestId: readTransfers()[0].payload.requestId,
            response: { success: false, code: 'YOKSIS_DOCUMENT_QUERY_FAILED', error: 'YÖKSİS: Giriş kaydı bulunamadı.' }
        });

        assert.equal(statusEvents.at(-1).state, 'STOPPED');
        assert.equal(copyClicks, 0);
        assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, false);
        assert.equal(env.document.getElementById('ykn-last-entry-error').textContent, 'YÖKSİS: Giriş kaydı bulunamadı.');

        continueWithLastEntryDate(env.document, '06.11.2025');
        assert.equal(readTransfers().length, 2);
        assert.equal(readTransfers()[1].payload.lastEntryDate, '2025-11-06');
        assert.notEqual(readTransfers()[1].payload.requestId, readTransfers()[0].payload.requestId);
        env.sendExtensionMessage({
            type: 'RESPONSE', action: 'TRANSFER_TO_YOKSIS', requestId: readTransfers()[1].payload.requestId,
            response: { success: true, formReady: true }
        });
        assert.equal(copyClicks, 1, 'zincir 2. adımla sürmeli');
    } finally { env.cleanup(); }
});

const DOCUMENT_QUERY_FAILURE = { success: false, code: 'YOKSIS_DOCUMENT_QUERY_FAILED', error: 'YÖKSİS: Eşleşmeyen kayıt.' };
const readFills = (env) => env.postedMessages.filter((m) => m?.payload?.action === 'FILL_YOKSIS_FORM');

async function confirmCroppedPhoto(env) {
    env.window.dispatchEvent(new env.CustomEvent('ykn:photo-cropped', {
        detail: { dataUrl: 'data:image/png;base64,AA==', autoTransfer: true }
    }));
    await new Promise((resolveTurn) => setImmediate(resolveTurn));
}

/** Yanıtı hem yöneticinin dinleyicisine hem bekleyen isteğe ulaştırır. */
async function answerTransfer(env, requestId, response) {
    env.window.dispatchEvent(new env.window.MessageEvent('message', {
        source: env.window,
        data: { source: 'EXTENSION', type: 'RESPONSE', action: 'TRANSFER_TO_YOKSIS', requestId, response }
    }));
    await new Promise((resolveTurn) => setImmediate(resolveTurn));
}

test('belge sorgusu başarısızsa kırpma onayı formu doldurmaz; düzeltilen tarih başarılı olunca doldurur', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'false' } });
    try {
        const readTransfers = await openLastEntryStep(env);
        env.document.getElementById('btn-ykn-transfer-yoksis').click();
        continueWithLastEntryDate(env.document, '05.11.2025');
        // Sekme bağlanmış olsa bile başarısız sorgu doldurmayı durdurmalı.
        await answerTransfer(env, readTransfers()[0].payload.requestId, { ...DOCUMENT_QUERY_FAILURE,
            yoksisTabId: 7, yoksisTabUrl: 'https://yoksis.yok.gov.tr/menu/menu.zul' });

        await confirmCroppedPhoto(env);
        assert.equal(readFills(env).length, 0);
        assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, false);

        continueWithLastEntryDate(env.document, '06.11.2025');
        assert.equal(readTransfers().length, 2);
        assert.equal(readTransfers()[1].payload.lastEntryDate, '2025-11-06');
        await answerTransfer(env, readTransfers()[1].payload.requestId, DOCUMENT_QUERY_FAILURE);
        assert.equal(readFills(env).length, 0, 'ikinci başarısızlık da durdurmalı');
        assert.equal(env.document.getElementById('ykn-last-entry-error').textContent, DOCUMENT_QUERY_FAILURE.error);

        continueWithLastEntryDate(env.document, '07.11.2025');
        await answerTransfer(env, readTransfers()[2].payload.requestId, { success: true, formReady: true });
        assert.equal(readFills(env).length, 1);
    } finally { env.cleanup(); }
});

test('belge sorgusu başarısızken elle aktarım yalnızca personel öğrenciyi onaylarsa başlar', async () => {
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'false' } });
    try {
        const readTransfers = await openLastEntryStep(env);
        env.document.getElementById('btn-ykn-transfer-yoksis').click();
        continueWithLastEntryDate(env.document, '05.11.2025');
        await answerTransfer(env, readTransfers()[0].payload.requestId, DOCUMENT_QUERY_FAILURE);
        await confirmCroppedPhoto(env);

        const answers = [false, true];
        env.window.confirm = () => answers.shift();
        const button = env.document.getElementById('btn-ykn-paste-yoksis');
        button.disabled = false;
        button.click();
        assert.equal(readFills(env).length, 0);
        button.click();
        assert.equal(readFills(env).length, 1);
        assert.equal(answers.length, 0);
    } finally { env.cleanup(); }
});

for (const [name, response] of [
    ['başarılı', { success: true, formReady: true, yoksisTabId: 7, yoksisTabUrl: 'https://yoksis.yok.gov.tr/menu/menu.zul' }],
    ['başarısız', DOCUMENT_QUERY_FAILURE]
]) {
    test(`hazırlık sürerken başka öğrenci aranırsa eski öğrencinin ${name} yanıtı yeni öğrenciye uygulanmaz`, async () => {
        const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'false' } });
        try {
            const readTransfers = await openLastEntryStep(env, 'AA11111');
            await confirmCroppedPhoto(env);
            continueWithLastEntryDate(env.document, '05.11.2025');
            assert.equal(readTransfers().length, 1);

            env.document.getElementById('ykn-passport-input').value = 'BB22222';
            env.document.getElementById('btn-ykn-search').click();
            env.sendExtensionMessage({
                type: 'EVENT', action: 'STUDENT_DOCUMENTS_FOUND',
                requestId: env.postedMessages.filter((m) => m?.payload?.action === 'SEARCH_STUDENT').at(-1).payload.requestId,
                data: { fullName: 'FATMA DEMIR', passportNo: 'BB22222', yoksisId: '555-AA1-22', documentsReady: true }
            });
            await answerTransfer(env, readTransfers()[0].payload.requestId, response);

            assert.equal(readFills(env).length, 0);
            assert.equal(env.document.getElementById('ykn-last-entry-panel').hidden, true);
            assert.equal(env.document.getElementById('ykn-last-entry-error').textContent, '');
        } finally { env.cleanup(); }
    });
}

test('yetkili ekranı son giriş tarihi adımını varsayılan değer olmadan içerir', async () => {
    const html = await readFile(resolve(projectRoot, 'yetkili/index.html'), 'utf8');
    const { document } = new JSDOM(html).window;
    assert.equal(document.getElementById('ykn-last-entry-panel').hidden, true);
    assert.equal(document.getElementById('ykn-last-entry-date').value, '');
    assert.equal(document.getElementById('btn-ykn-last-entry-continue').textContent.trim(), 'Devam et');
    assert.ok(document.getElementById('ykn-last-entry-error'));
});

// ============================================================================
// 4. KIRMIZI ÇİZGİ (RED LINE) denetimi
// ============================================================================

test('KIRMIZI ÇİZGİ: Otomatik zincir yeni eklenti mesajı, YÖKSİS Kaydet tıklaması veya Apply isteği içermez', async () => {
    const newModules = [
        ['yknAutoFlow.js', autoFlowSource],
        ['passportDocumentGuard.js', docGuardSource],
        ['passportFaceCrop.js', faceCropSource],
        ['passportCropperModal.js', cropperModalSource]
    ];

    for (const [name, source] of newModules) {
        assert.doesNotMatch(source, /\bfetch\s*\(/, `${name} içinde fetch çağrısı olmamalı`);
        assert.doesNotMatch(source, /postAppMessage|postExtensionRequest|chrome\.runtime\.sendMessage/, `${name} eklenti mesajı göndermemeli`);
        assert.doesNotMatch(source, /SUBMIT_YOKSIS|SAVE_YOKSIS|CLICK_YOKSIS_SAVE|yoksisSave/i, `${name} YÖKSİS kaydet/gönder içermemeli`);
    }

    // yknManager.js içindeki tüm postAppMessage / postExtensionRequest action adları mevcut izinli kümede kalmalı
    const actionMatches = [...yknManagerSource.matchAll(/action:\s*['"]([A-Z0-9_]+)['"]/g)].map((m) => m[1]);
    for (const action of actionMatches) {
        assert.ok(ALLOWED_EXTENSION_ACTIONS.has(action), `Beklenmeyen eklenti eylemi: ${action}`);
    }
    assert.doesNotMatch(yknManagerSource, /SUBMIT_YOKSIS|SAVE_YOKSIS|CLICK_YOKSIS_SAVE/i);

    // Çalışma zamanı doğrulaması: ykn:auto-run sırasında yalnız izinli eklenti mesajları gider ve Apply'a fetch atılmaz
    const env = createDomEnvironment({ storageEntries: { 'ykn-auto-flow-v1': 'true' } });
    try {
        const { initYknManager } = await import('../src/managers/yknManager.js');
        initYknManager();
        env.fetchCalls.length = 0;

        env.window.dispatchEvent(new env.CustomEvent('ykn:auto-run', { detail: { passportNo: 'RL12345' } }));
        for (const msg of env.postedMessages) {
            const action = msg?.payload?.action;
            if (action) {
                assert.ok(ALLOWED_EXTENSION_ACTIONS.has(action), `İzin dışı çalışma zamanı mesajı: ${action}`);
            }
        }
        assert.equal(env.fetchCalls.length, 0, 'Otomatik zincir Apply veya harici uç noktaya fetch atmamalı');
    } finally {
        env.cleanup();
    }
});

test('GİZLİLİK: yknManager.js içindeki console.* çağrıları belge/OCR metni veya öğrenci kişisel verisi yazmaz', () => {
    const consoleCalls = yknManagerSource.match(/console\.(?:log|info|warn|error|debug)\s*\([\s\S]*?\);/g) || [];
    assert.ok(consoleCalls.length > 0, 'yknManager.js içinde en az bir console.* çağrısı beklenir');

    for (const call of consoleCalls) {
        assert.doesNotMatch(call, /\.slice\s*\(/, `console.* çağrısında metin dilimi (.slice) olmamalı: ${call}`);
        assert.doesNotMatch(
            call,
            /\b(ocrText|pageOcrText|fullDigitalText|decodedText|pageText|fullName|passportNo|pasaportNo)\b/,
            `console.* çağrısında OCR/kişisel veri alanı olmamalı: ${call}`
        );
        const withoutSafeLengths = call
            .replace(/\(\s*text\s*\|\|\s*['"]{2}\s*\)\.length/g, '')
            .replace(/\btext\.length\b/g, '');
        assert.doesNotMatch(
            withoutSafeLengths,
            /\btext\b/,
            `console.* çağrısında ham text içeriği olmamalı: ${call}`
        );
    }
});

test('OCR fallback sözleşmesi: yknManager.js ensurePageText bağımlılığını OCR servisi ve dataUrl önbelleği ile bağlar', () => {
    assert.match(autoFlowSource, /ensurePageText/);
    assert.match(yknManagerSource, /createYknAutoFlow\s*\(\s*\{[\s\S]*?ensurePageText\s*:\s*ensureAutoFlowPageText/);
    assert.match(yknManagerSource, /autoFlowOcrTextCache\s*=\s*new\s+Map\s*\(\s*\)/);
    assert.match(
        yknManagerSource,
        /import\s*\{\s*runOCR\s*\}\s*from\s*['"]\.\.\/services\/ocrService\.js['"]/
    );
    assert.match(
        yknManagerSource,
        /async\s+function\s+ensureAutoFlowPageText\s*\([\s\S]*?runOCR\s*\(\s*canvas\s*,\s*true\s*,\s*false\s*,\s*true\s*\)/
    );
});

test('Çok sayfalı kırpıcı sözleşmesi: passportCropperModal selectCropperPage dışa aktarır ve yknManager selectPage olarak bağlar', () => {
    assert.match(cropperModalSource, /export\s+function\s+selectCropperPage\s*\(/);
    assert.match(
        yknManagerSource,
        /import\s*\{[\s\S]*?\bselectCropperPage\b[\s\S]*?\}\s*from\s*['"]\.\.\/ui\/passportCropperModal\.js['"]/
    );
    assert.match(
        yknManagerSource,
        /createYknAutoFlow\s*\(\s*\{[\s\S]*?selectPage\s*:\s*selectCropperPage/
    );
});

test('selectCropperPage mevcut sayfa değiştirme akışını kullanarak hedef sayfaya geçer ve geçersiz dizinlerde false döner', async () => {
    const env = createDomEnvironment();
    try {
        const {
            openPassportCropper,
            closePassportCropper,
            selectCropperPage
        } = await import('../src/ui/passportCropperModal.js');

        // Kırpıcı kapalıyken false döner
        assert.equal(await selectCropperPage(0), false);

        const replacedUrls = [];
        const readyEvents = [];
        env.window.addEventListener('ykn:cropper-ready', (e) => readyEvents.push(e.detail));

        env.window.Cropper = class MockCropper {
            constructor(_image, options) {
                this.options = options;
                queueMicrotask(() => {
                    this.options.ready?.();
                });
            }
            getImageData() { return { rotate: 0 }; }
            rotateTo() {}
            replace(src) {
                replacedUrls.push(src);
                queueMicrotask(() => {
                    this.options.ready?.();
                });
            }
            destroy() {}
        };

        const pages = Array.from({ length: 5 }, (_, i) => ({
            dataUrl: `data:image/jpeg;base64,PAGE_${i + 1}`,
            pageNumber: i + 1
        }));

        openPassportCropper({
            imageSrc: pages[0].dataUrl,
            pages,
            initialPageIndex: 0,
            studentName: 'TEST OGRENCI',
            passportNo: 'AB12345'
        });

        await Promise.resolve();
        assert.equal(readyEvents.length, 1);
        assert.equal(readyEvents[0].pageIndex, 0);

        // Hedef sayfa 5 (dizin 4) için switchToPage + replace tetiklenir
        assert.equal(await selectCropperPage(4), true);
        assert.deepEqual(replacedUrls, ['data:image/jpeg;base64,PAGE_5']);
        assert.equal(env.document.getElementById('passport-page-info').textContent, 'Sayfa 5 / 5');
        assert.equal(readyEvents.at(-1).pageIndex, 4);

        // Zaten seçili sayfada tekrar replace yapmadan true döner
        assert.equal(await selectCropperPage(4), true);
        assert.equal(replacedUrls.length, 1);

        // Geçersiz dizinlerde false döner
        assert.equal(await selectCropperPage(-1), false);
        assert.equal(await selectCropperPage(5), false);
        assert.equal(await selectCropperPage(1.5), false);

        closePassportCropper();
        assert.equal(await selectCropperPage(0), false);
    } finally {
        env.cleanup();
    }
});

test('Döndürülmüş sayfa sözleşmesi: passportCropperModal reloadCropperPage dışa aktarır ve yknManager rotatePage bağlar', () => {
    assert.match(cropperModalSource, /export\s+function\s+reloadCropperPage\s*\(/);
    assert.match(
        yknManagerSource,
        /import\s*\{[\s\S]*?\breloadCropperPage\b[\s\S]*?\}\s*from\s*['"]\.\.\/ui\/passportCropperModal\.js['"]/
    );
    assert.match(
        yknManagerSource,
        /async\s+function\s+rotateAutoFlowPage\s*\([\s\S]*?rotatePassportCanvas\s*\([\s\S]*?toDataURL\(\s*['"]image\/jpeg['"]\s*,\s*0\.9\s*\)[\s\S]*?reloadCropperPage\s*\(/
    );
    assert.match(
        yknManagerSource,
        /createYknAutoFlow\s*\(\s*\{[\s\S]*?rotatePage\s*:\s*rotateAutoFlowPage/
    );
});

test('reloadCropperPage mevcut sayfayı yeni görselle kırpıcıya yeniden yükler ve rotate değerini sıfırlar', async () => {
    const env = createDomEnvironment();
    try {
        const {
            openPassportCropper,
            closePassportCropper,
            selectCropperPage,
            reloadCropperPage
        } = await import('../src/ui/passportCropperModal.js');

        assert.equal(await reloadCropperPage(0, 'data:image/jpeg;base64,NEW'), false);

        const replacedUrls = [];
        const readyEvents = [];
        env.window.addEventListener('ykn:cropper-ready', (e) => readyEvents.push(e.detail));

        env.window.Cropper = class MockCropper {
            constructor(_image, options) {
                this.options = options;
                queueMicrotask(() => {
                    this.options.ready?.();
                });
            }
            getImageData() { return { rotate: 0 }; }
            rotateTo() {}
            replace(src) {
                replacedUrls.push(src);
                queueMicrotask(() => {
                    this.options.ready?.();
                });
            }
            destroy() {}
        };

        const pages = [
            { dataUrl: 'data:image/jpeg;base64,ORIG_0', pageNumber: 1, rotate: 90 }
        ];

        openPassportCropper({
            imageSrc: pages[0].dataUrl,
            pages,
            initialPageIndex: 0,
            studentName: 'TEST OGRENCI',
            passportNo: 'AB12345'
        });

        await Promise.resolve();
        assert.equal(readyEvents.length, 1);

        // selectCropperPage(0) olmadan replace tetiklenmez
        assert.equal(await selectCropperPage(0), true);
        assert.equal(replacedUrls.length, 0);

        // reloadCropperPage(0, newUrl) mevcut sayfa nesnesini günceller ve replace ile yeniden yükler
        assert.equal(await reloadCropperPage(0, 'data:image/jpeg;base64,UPRIGHT_0'), true);
        assert.equal(pages[0].dataUrl, 'data:image/jpeg;base64,UPRIGHT_0');
        assert.equal(pages[0].rotate, 0);
        assert.deepEqual(replacedUrls, ['data:image/jpeg;base64,UPRIGHT_0']);
        assert.equal(readyEvents.length, 2);
        assert.equal(readyEvents[1].pageIndex, 0);

        assert.equal(await reloadCropperPage(-1, 'data:image/jpeg;base64,X'), false);
        assert.equal(await reloadCropperPage(5, 'data:image/jpeg;base64,X'), false);

        closePassportCropper();
    } finally {
        env.cleanup();
    }
});
