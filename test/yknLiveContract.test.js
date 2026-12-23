import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import test from 'node:test';
import { installCountryFramework } from './helpers/ykn-country-framework.js';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const fieldTargetsSource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/yoksis-field-targets.js'), 'utf8');
const contentSource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/content.js'), 'utf8');
const zkControlsSource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/zk-form-controls.js'), 'utf8');
const studentIdentitySource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/yoksis-student-identity.js'), 'utf8');
const backgroundSource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/background.js'), 'utf8');
const portalSecuritySource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/portal-security.js'), 'utf8');
const storageLifecycleSource = await readFile(resolve(testDirectory, '../ykn_eklenti-main/storage-lifecycle.js'), 'utf8');

for (const [label, expected] of [['Female', 'Kadın'], ['Male', 'Erkek']]) {
    test(`Apply selected ${label} is authoritative despite a conflicting name and option code`, async () => {
        const harness = createContentHarness(`<input name="firstName" value="ALI"><input name="lastName" value="TESTOVA">
            <label for="gender">Gender</label><select id="gender"><option value="${expected === 'Kadın' ? '1' : '2'}" selected>${label}</option></select>`,
        'https://apply.topkapi.edu.tr/panel/student');

        try {
            const response = await harness.send({ action: 'copyData' });

            assert.equal(response.data.cinsiyet, expected);
        } finally { harness.close(); }
    });
}

for (const markup of ['', '<label for="gender">Gender</label><select id="gender"><option selected value="1">Select</option></select>']) {
    test(`Apply missing or undocumented coded gender never falls back to a name (${markup ? 'coded' : 'absent'})`, async () => {
        const harness = createContentHarness(`<input name="firstName" value="ALI"><input name="lastName" value="TESTOVA">${markup}`,
            'https://apply.topkapi.edu.tr/panel/student');

        try {
            const response = await harness.send({ action: 'copyData' });

            assert.equal(response.data.cinsiyet, '');
        } finally { harness.close(); }
    });
}

test('a populated prior YÖKSİS form cannot be replaced without explicit consent', async () => {
    const harness = createContentHarness(`<table><tr><td>Kabul Mektup ID</td><td><input title="Kabul Mektup ID"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr>
        <tr><td>Anne Adı</td><td><input value="PREVIOUS"></td></tr><tr><td>Belge No</td><td><input value="PREVIOUS"></td></tr></table>`, 'https://yoksis.yok.gov.tr/student');
    let searches = 0;
    harness.dom.window.confirm = () => false;
    harness.dom.window.document.getElementById('search').onclick = () => { searches += 1; };

    try {
        const response = await harness.send({ action: 'searchWithId', kabulId: 'NEW-123-ID', requestId: 'new-record-reset', waitForForm: false });

        assert.equal(searches, 0);
        assert.equal(response.success, false);
        assert.equal(response.allowMainFallback, false);
        assert.match(response.message, /onay|korundu/i);
    } finally { harness.close(); }
});

test('approved new-record reset sends exactly one click before reacquiring the acceptance controls', async () => {
    const harness = createContentHarness(`<table><tr><td>Anne Adı</td><td><input value="PREVIOUS"></td></tr>
        <tr><td>Belge No</td><td><input value="PREVIOUS"></td></tr></table><button id="reset">Temizle</button>`, 'https://yoksis.yok.gov.tr/student');
    harness.dom.window.confirm = () => true;
    let resets = 0;
    harness.dom.window.document.getElementById('reset').onclick = () => {
        resets += 1;
        harness.dom.window.document.body.innerHTML = `<table><tr><td>Kabul Mektup ID</td><td><input id="fresh-code" title="Kabul Mektup ID"></td><td><button>Kabul Mektup ID ile Ara</button></td></tr></table>`;
    };

    try {
        const response = await harness.send({ action: 'searchWithId', kabulId: 'NEW-123-ID', requestId: 'new-record-reset', waitForForm: false });

        assert.equal(resets, 1, JSON.stringify(response));
        assert.equal(harness.dom.window.document.getElementById('fresh-code').value, 'NEW-123-ID');
        assert.equal(response.searchTriggered, true);
    } finally { harness.close(); }
});

test('an approved reset that leaves the previous student form populated stops before searching', async () => {
    const harness = createContentHarness(`<table><tr><td>Anne Adı</td><td><input value="PREVIOUS"></td></tr>
        <tr><td>Belge No</td><td><input value="PREVIOUS"></td></tr><tr><td>Kabul Mektup ID</td>
        <td><input title="Kabul Mektup ID"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr>
        <tr><td><button id="save">Kaydet</button><button id="reset">Temizle</button></td></tr></table>`,
    'https://yoksis.yok.gov.tr/student');
    harness.dom.window.confirm = () => true;
    let resetAttempts = 0;
    let searches = 0;
    harness.dom.window.document.getElementById('reset').addEventListener('click', () => { resetAttempts += 1; });
    harness.dom.window.document.getElementById('search').addEventListener('click', () => { searches += 1; });

    try {
        const response = await harness.send({ action: 'searchWithId', kabulId: 'NEW-123-ID', requestId: 'reset-not-applied', waitForForm: false });

        assert.equal(resetAttempts, 1);
        assert.equal(searches, 0);
        assert.equal(response.success, false);
        assert.match(response.message, /temiz|sıfır|kilit|önceki/i);
    } finally { harness.close(); }
});

test('a reset that clears values but leaves the previous student form read-only stops before searching', async () => {
    const harness = createContentHarness(`<table><tr><td>Anne Adı</td><td><input id="mother" value="PREVIOUS"></td></tr>
        <tr><td>Belge No</td><td><input value="PREVIOUS"></td></tr><tr><td>Kabul Mektup ID</td>
        <td><input title="Kabul Mektup ID"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr>
        <tr><td><button id="save">Kaydet</button><button id="reset">Temizle</button></td></tr></table>`,
    'https://yoksis.yok.gov.tr/student');
    harness.dom.window.confirm = () => true;
    let searches = 0;
    harness.dom.window.document.getElementById('reset').addEventListener('click', () => {
        const mother = harness.dom.window.document.getElementById('mother');
        mother.value = '';
        mother.readOnly = true;
    });
    harness.dom.window.document.getElementById('search').addEventListener('click', () => { searches += 1; });

    try {
        const response = await harness.send({ action: 'searchWithId', kabulId: 'NEW-456-ID', requestId: 'reset-still-locked', waitForForm: false });

        assert.equal(searches, 0);
        assert.equal(response.success, false);
        assert.match(response.message, /kilit|önceki/i);
    } finally { harness.close(); }
});

for (const previousValue of ['', 'SYNTHETIC-PREVIOUS']) {
    test(`blank locked controls are skipped and populated locked records reset before search (${previousValue ? 'populated' : 'blank'} values)`, async () => {
        const harness = createContentHarness(`<fieldset><legend>Öğrenci Bilgileri</legend><table>
            <tr><td>Adı</td><td><input id="prior-first" disabled readonly value="${previousValue}"></td></tr>
            <tr><td>Soyadı</td><td><input id="prior-last" disabled readonly value="${previousValue}"></td></tr>
            <tr><td><button>Kaydet</button></td><td><button id="new-record">Temizle</button></td></tr>
            </table></fieldset><table><tr><td>Kabul Mektup Id</td><td><input id="acceptance" title="Kabul Mektup Id" value="OLD-123-ID"></td>
            <td><button id="search-new">Kabul Mektup Id İle Ara</button></td></tr></table>`, 'https://yoksis.yok.gov.tr/student');
        const { document } = harness.dom.window;
        assert.equal(harness.dom.window.YknFieldTargets.find({ root: document, labels: ['Adı'], kind: 'text' }), null);
        assert.equal(harness.dom.window.YknFieldTargets.find({ root: document, labels: ['Adı'], kind: 'existing-text' }).disabled, true);
        const operations = [];
        document.getElementById('new-record').onclick = () => {
            operations.push('reset');
            assert.equal(document.getElementById('acceptance').value, 'OLD-123-ID');
            for (const input of document.querySelectorAll('input:disabled')) {
                input.disabled = false;
                input.readOnly = false;
                input.value = '';
            }
        };
        document.getElementById('search-new').onclick = () => {
            operations.push('search');
            assert.equal(document.getElementById('acceptance').value, 'NEW-456-ID');
        };

        try {
            const response = await harness.send({ action: 'searchWithId', kabulId: 'NEW-456-ID', requestId: 'completed-record', waitForForm: false });

            assert.equal(response.searchTriggered, true, JSON.stringify(response));
            assert.deepEqual(operations, previousValue ? ['reset', 'search'] : ['search']);
            assert.equal(Boolean(harness.dom.window.YknFieldTargets.find({ root: document, labels: ['Adı'], kind: 'text' })), Boolean(previousValue));
        } finally { harness.close(); }
    });
}

function installInnerText(window) {
    Object.defineProperty(window.Element.prototype, 'innerText', {
        configurable: true,
        get() {
            return this.textContent || '';
        },
        set(value) {
            this.textContent = value;
        }
    });
}

function createDataTransfer(window) {
    return class MockDataTransfer {
        constructor() {
            this.files = [];
            this.items = {
                add: (file) => this.files.push(file)
            };
        }
    };
}

function createContentHarness(markup, url, storedData = {}) {
    const dom = new JSDOM(markup, { url, runScripts: 'outside-only' });
    const { window } = dom;
    let messageHandler = null;
    const storage = { ...storedData };

    window.chrome = {
        runtime: {
            id: 'mock-extension',
            lastError: null,
            onMessage: {
                addListener(handler) {
                    messageHandler = handler;
                }
            },
            sendMessage(message, callback) {
                const response = message.action === 'YOKSIS_ZK_COMMAND' ? window.YknZkForm.execute(message.command) : Promise.resolve({ success: true });
                if (callback) void response.then(callback);
                return response;
            }
        },
        storage: {
            local: {
                get(_keys, callback) {
                    callback(storage);
                },
                set(values, callback) {
                    Object.assign(storage, values);
                    if (callback) callback();
                }
            }
        }
    };
    window.DataTransfer = createDataTransfer(window);
    window.PointerEvent = window.MouseEvent;
    installInnerText(window);
    window.eval(fieldTargetsSource);
    window.eval(zkControlsSource);
    window.eval(studentIdentitySource);
    window.eval(contentSource);

    return {
        dom,
        close() {
            dom.window.close();
        },
        async send(request) {
            assert.ok(messageHandler, 'content message listener was not registered');
            return new Promise((resolveResponse) => {
                const isAsync = messageHandler(request, {}, resolveResponse);
                assert.equal(isAsync, true);
            });
        }
    };
}

function makeFileInputWritable(input) {
    Object.defineProperty(input, 'files', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: []
    });
}

function createBackgroundHarness(mainResult, searchResult, options = {}) {
    const optionsForTarget = options.targetHarness;
    const calls = [];
    const timingLogs = [];
    let messageHandler = null;
    let verificationCount = 0;
    let hasYoksisTab = options.hasYoksisTab !== false;
    const storageValues = {};
    const yoksisTab = {
        id: 42,
        url: 'https://yoksis.yok.gov.tr/student',
        active: true,
        windowId: 7
    };
    const yoksisTabs = options.yoksisTabs || [yoksisTab];
    const createdYoksisTab = {
        id: options.createdYoksisTabId || 99,
        url: 'https://yoksis.yok.gov.tr/',
        active: false,
        windowId: 8
    };
    const sessionStorage = options.sessionStorage || {};
    let readinessCallCount = 0;
    const activeIntervals = new Set();
    const trackedSetInterval = (fn, ms, ...args) => {
        const id = setInterval(fn, ms, ...args);
        activeIntervals.add(id);
        return id;
    };
    const trackedClearInterval = (id) => {
        activeIntervals.delete(id);
        return clearInterval(id);
    };

    const chrome = {
        runtime: {
            lastError: null,
            getPlatformInfo(callback) {
                callback?.({});
            },
            getManifest() {
                return {
                    content_scripts: [{ js: ['bridge.js'], matches: ['http://localhost/*', 'http://127.0.0.1/*'] }]
                };
            },
            onStartup: { addListener() {} },
            onInstalled: { addListener() {} },
            onMessage: {
                addListener(handler) {
                    messageHandler = handler;
                }
            }
        },
        storage: {
            session: {
                set(values, callback) {
                    Object.assign(sessionStorage, values);
                    callback();
                },
                get(key, callback) {
                    callback({ [key]: sessionStorage[key] });
                }
            },
            local: {
                set(_values, callback) {
                    Object.assign(storageValues, _values);
                    callback();
                },
                get(_keys, callback) {
                    callback(storageValues);
                },
                remove(keys, callback) {
                    for (const key of keys) delete storageValues[key];
                    callback();
                }
            }
        },
        scripting: {
            async executeScript(options) {
                calls.push({ type: 'script', options });
                if (options.world === 'MAIN' && options.func && optionsForTarget?.dom) {
                    const execute = optionsForTarget.dom.window.eval(`(${options.func.toString()})`);
                    return [{ result: await execute(...(options.args || [])) }];
                }
                if (options.files?.includes('zk-form-controls.js')) return [];
                if (options.func?.name === 'executeYoksisZkCommand') return [{ result: { success: true, verified: true } }];
                if (options.world === 'MAIN') return [{ result: mainResult }];
                return [];
            }
        },
        tabs: {
            onUpdated: { addListener() {} },
            query(queryInfo, callback) {
                if (Array.isArray(queryInfo.url) || queryInfo.url === '*://yoksis.yok.gov.tr/*') {
                    callback(hasYoksisTab ? yoksisTabs : []);
                    return;
                }
                callback([]);
            },
            get(tabId, callback) {
                const tab = yoksisTabs.find((candidate) => candidate.id === tabId);
                chrome.runtime.lastError = tab ? null : { message: 'No tab with id' };
                callback(tab || null);
            },
            create(createProperties, callback) {
                calls.push({ type: 'create-tab', createProperties });
                hasYoksisTab = true;
                yoksisTabs.push({ ...createdYoksisTab, ...createProperties });
                callback({ ...createdYoksisTab, ...createProperties });
            },
            update(tabId, updateProperties, callback) {
                calls.push({ type: 'update-tab', tabId, updateProperties });
                const matchingTab = yoksisTabs.find((tab) => tab.id === tabId) || yoksisTab;
                callback({ ...matchingTab, ...updateProperties });
            },
            sendMessage(tabId, message, optionsOrCallback, maybeCallback) {
                const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback;
                const messageOptions = typeof optionsOrCallback === 'function' ? undefined : optionsOrCallback;
                calls.push({ type: 'message', tabId, message, options: messageOptions });
                chrome.runtime.lastError = null;
                if (message.action === 'PING') {
                    const targetTab = yoksisTabs.find((tab) => tab.id === tabId) || yoksisTab;
                    callback({ ready: true, pageKind: 'yoksis', url: targetTab.url });
                    return;
                }
                if (options.liveTarget && ['searchWithId', 'GET_YOKSIS_FORM_STATE', 'WAIT_YOKSIS_FORM'].includes(message.action)) {
                    void optionsForTarget.send(message).then(callback);
                    return;
                }
                if (message.action === 'searchWithId') {
                    callback(searchResult);
                    return;
                }
                if (message.action === 'GET_YOKSIS_FORM_STATE') {
                    callback(options.formState || { success: true, fingerprint: 'previous-student', domRevision: 7, hasPopulatedStudentForm: false });
                    return;
                }
                if (message.action === 'YOKSIS_GOCNET_QUERY') {
                    callback({ requestId: message.requestId, state: options.gocnetState || 'unknown' });
                    return;
                }
                if (message.action === 'WAIT_YOKSIS_FORM') {
                    const responses = options.formReadyResponses || [];
                    const response = responses[Math.min(readinessCallCount, responses.length - 1)];
                    readinessCallCount += 1;
                    callback(response || { success: true, formReady: true });
                    return;
                }
                if (message.action === 'CHECK_MANUAL_YOKSIS_FILL' && options.targetHarness) {
                    void options.targetHarness.send(message).then(callback);
                    return;
                }
                if (message.action === 'CHECK_MANUAL_YOKSIS_FILL') {
                    callback(options.manualOverrideCheck || { success: true, manualOverrideAllowed: true });
                    return;
                }
                if (message.action === 'verifyYoksisFields') {
                    if (options.targetHarness) {
                        void options.targetHarness.send(message).then(callback);
                        return;
                    }
                    verificationCount += 1;
                    callback((verificationCount > 1 ? options.finalVerificationResult : null) || options.verificationResult || {
                        success: Array.isArray(mainResult?.filledFields) && mainResult.filledFields.length > 0,
                        filledFields: mainResult?.filledFields || [],
                        missingFields: mainResult?.missingFields || []
                    });
                    return;
                }
                if (message.action === 'fillRemainingData') {
                    if (options.targetHarness) {
                        void options.targetHarness.send(message).then(callback);
                        return;
                    }
                    callback(typeof options.contentResult === 'function'
                        ? options.contentResult(message)
                        : options.contentResult || { success: true, filledFields: [], missingFields: [] });
                    return;
                }
                callback({ success: true });
            }
        },
        windows: {
            async update(windowId, updateProperties) {
                calls.push({ type: 'focus-window', windowId, updateProperties });
            }
        }
    };

    if (options.sendMessageArityZero) {
        Object.defineProperty(chrome.tabs.sendMessage, 'length', { value: 0 });
    }

    const backgroundContext = vm.createContext({
        chrome,
        URL,
        console: {
            ...console,
            info(...args) {
                timingLogs.push(args);
            }
        },
        __YKN_DIAGNOSTICS_ENABLED__: options.diagnostics === true,
        Promise,
        Date,
        Error,
        setTimeout,
        clearTimeout,
        setInterval: trackedSetInterval,
        clearInterval: trackedClearInterval
    });
    backgroundContext.importScripts = (...scriptNames) => {
        const sourceByName = {
            'portal-security.js': portalSecuritySource,
            'storage-lifecycle.js': storageLifecycleSource
        };
        for (const scriptName of scriptNames) {
            vm.runInContext(sourceByName[scriptName], backgroundContext);
        }
    };
    vm.runInContext(backgroundSource, backgroundContext);

    return {
        calls,
        timingLogs,
        storageValues,
        getActiveIntervalCount() {
            return activeIntervals.size;
        },
        sendTabMessage(tabId, message, messageOptions) {
            return backgroundContext.sendTabMessage(tabId, message, messageOptions);
        },
        async send(request) {
            assert.ok(messageHandler, 'background message listener was not registered');
            return new Promise((resolveResponse) => {
                const isAsync = messageHandler(request, {
                    tab: { id: 1, url: 'http://localhost:5173/yetkili/' }
                }, resolveResponse);
                assert.equal(isAsync, true);
            });
        },
        async sendFrom(request, senderUrl, frameId) {
            assert.ok(messageHandler, 'background message listener was not registered');
            return new Promise((resolveResponse) => {
                messageHandler(request, { tab: { id: 2, url: senderUrl }, frameId }, resolveResponse);
            });
        }
    };
}

test('YÖKSİS frame targeting survives browser APIs that report sendMessage arity zero', async () => {
    const harness = createBackgroundHarness({}, {}, { sendMessageArityZero: true });

    const response = await harness.sendTabMessage(42, { action: 'PING', pageKind: 'yoksis' }, { frameId: 0 });

    assert.equal(response.ready, true);
    assert.deepEqual(harness.calls.at(-1).options, { frameId: 0 });
});

test('extension rejects staff bridge messages from an untrusted page before running workflows', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true }
    );

    const response = await harness.sendFrom({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'untrusted-request',
        data: { yoksisId: 'AB-123-CD' }
    }, 'https://evil.example/yetkili/');

    assert.equal(response.success, false);
    assert.equal(response.error, 'İstek doğrulanamadı. Yetkili portalı yenileyip tekrar deneyin.');
    assert.equal(harness.calls.some((call) => call.type === 'message' && call.message.action === 'searchWithId'), false);
});

test('background forwards the audit start to one controller preflight without a duplicate queue check', async () => {
    const harness = createBackgroundHarness({}, {});

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'START_YOKSIS_DOCUMENT_AUDIT',
        requestId: 'audit-start-once',
        scanId: 'audit-scan-once'
    });

    assert.equal(response.success, true);
    assert.equal(response.yoksisTabId, 42);
    assert.deepEqual(
        harness.calls.filter((call) => call.type === 'message').map((call) => call.message.action),
        ['YOKSIS_DOCUMENT_AUDIT_START']
    );
});

test('background binds the read-only GöçNet query to the verified YÖKSİS tab and portal request', async () => {
    const harness = createBackgroundHarness({}, {}, { gocnetState: 'no_match' });
    const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'CHECK_GOCNET_TRANSFER',
        requestId: 'gocnet-query-1', applicationNumber: '2099-12-99999999' });
    await Promise.resolve();
    const query = harness.calls.find((call) => call.type === 'message' && call.message.action === 'YOKSIS_GOCNET_QUERY');
    assert.equal(response.success, true);
    assert.equal(response.state, 'no_match');
    assert.equal(response.yoksisTabId, 42);
    assert.equal(query.tabId, 42);
    assert.equal(query.message.portalTabId, 1);
    assert.equal(query.message.applicationNumber, '2099-12-99999999');
    assert.equal(query.message.phase, 'history');
    assert.equal(harness.getActiveIntervalCount(), 0);
});

test('country commands require the YÖKSİS main frame, a known field and a bounded request', async () => {
    for (const [url, frameId, override] of [
        ['https://evil.example/', 0, {}], ['https://yoksis.yok.gov.tr/student', 1, {}],
        ['https://yoksis.yok.gov.tr/student', 0, { field: 'arbitrary-input' }],
        ['https://yoksis.yok.gov.tr/student', 0, { requestId: '' }],
        ['https://yoksis.yok.gov.tr/student', 0, { value: 'x'.repeat(101) }]
    ]) {
        const harness = createBackgroundHarness({}, {});

        const response = await harness.sendFrom({ action: 'YOKSIS_ZK_COMMAND', command: {
            action: 'selectCountry', field: 'birthCountry', value: 'Türkiye', requestId: 'validated-country', ...override
        } }, url, frameId);

        assert.equal(response.success, false);
        assert.equal(harness.calls.some(call => call.type === 'script'), false);
    }
    const harness = createBackgroundHarness({}, {});
    const response = await harness.sendFrom({ action: 'YOKSIS_ZK_COMMAND', command: {
        action: 'selectCountry', field: 'birthCountry', value: 'Türkiye', requestId: 'validated-country'
    } }, 'https://yoksis.yok.gov.tr/student', 0);
    assert.equal(response.success, true);
});

test('YÖKSİS search handles ZK-labelled controls and confirms delayed form readiness', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Kabul Mektup ID</td><td><input id="tGDP49-chdextr" class="z-textbox" title="Kabul Mektup Id veya YÖKSİS Id" value="PREVIOUS-STUDENT-CODE"></td><td><button id="tGDPa9" class="s-button s-button-submit z-button">Kabul Mektup ID ile Ara</button></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    let clickCount = 0;
    harness.dom.window.document.getElementById('tGDPa9').addEventListener('click', () => {
        clickCount += 1;
        setTimeout(() => {
            harness.dom.window.document.body.insertAdjacentHTML('beforeend', `
                <table id="student-form">
                    <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                    <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                </table>
            `);
        }, 25);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'AB-123-CD',
            requestId: 'workflow-1'
        });

        assert.equal(response.success, true);
        assert.equal(response.formReady, true);
        assert.equal(harness.dom.window.document.getElementById('tGDP49-chdextr').value, 'AB-123-CD');
        assert.equal(clickCount, 1);
    } finally {
        harness.close();
    }
});

test('YKN request navigation opens the menu once and activates the destination once', async () => {
    const harness = createContentHarness(`
        <nav>
            <a id="student-menu" class="z-menu" href="#">Öğrenci İşlemleri</a>
            <div id="student-menu-popup" style="display:none">
                <a id="ykn-request-entry" class="z-menu-item" href="#">Göç İdaresinden YKN Talebi V2</a>
            </div>
        </nav>
    `, 'https://yoksis.yok.gov.tr/');
    const document = harness.dom.window.document;
    const menu = document.getElementById('student-menu');
    const popup = document.getElementById('student-menu-popup');
    const entry = document.getElementById('ykn-request-entry');
    let menuOpenTransitions = 0;
    let navigationClicks = 0;
    menu.addEventListener('mouseover', () => {
        if (popup.style.display === 'none') menuOpenTransitions += 1;
        popup.style.display = 'block';
    });
    menu.addEventListener('click', (event) => {
        event.preventDefault();
        popup.style.display = popup.style.display === 'none' ? 'block' : 'none';
    });
    entry.addEventListener('click', (event) => {
        event.preventDefault();
        navigationClicks += 1;
        document.body.innerHTML = `
            <table><tr><td>Kabul Mektup ID</td><td><input title="Kabul Mektup ID"></td>
            <td><button>Kabul Mektup ID ile Ara</button></td></tr></table>
        `;
    });

    try {
        const response = await harness.send({
            action: 'OPEN_YOKSIS_YKN_REQUEST',
            requestId: 'navigation-single-flight'
        });

        assert.equal(response.success, true);
        assert.equal(response.alreadyOpen, false);
        assert.equal(menuOpenTransitions, 1);
        assert.equal(navigationClicks, 1);
    } finally {
        harness.close();
    }
});

test('YKN request navigation reuses the already-open acceptance search screen', async () => {
    const harness = createContentHarness(`
        <table><tr>
            <td>Kabul Mektup ID</td>
            <td><input title="Kabul Mektup ID"></td>
            <td><button>Kabul Mektup ID ile Ara</button></td>
        </tr></table>
    `, 'https://yoksis.yok.gov.tr/student');

    try {
        const response = await harness.send({
            action: 'OPEN_YOKSIS_YKN_REQUEST',
            requestId: 'navigation-already-open'
        });

        assert.equal(response.success, true);
        assert.equal(response.alreadyOpen, true);
    } finally {
        harness.close();
    }
});

test('YKN navigation waits for a visible delayed entry instead of clicking a stale hidden one', async () => {
    const harness = createContentHarness(`
        <nav>
            <a id="student-menu" class="z-menu" href="#">Öğrenci İşlemleri</a>
            <div style="display:none"><a id="stale-entry" class="z-menu-item" href="#">Göç İdaresinden YKN Talebi V2</a></div>
            <div id="student-menu-popup" style="display:none"></div>
        </nav>
    `, 'https://yoksis.yok.gov.tr/');
    const document = harness.dom.window.document;
    const menu = document.getElementById('student-menu');
    const popup = document.getElementById('student-menu-popup');
    let staleClicks = 0;
    let visibleClicks = 0;
    document.getElementById('stale-entry').addEventListener('click', () => { staleClicks += 1; });
    menu.addEventListener('mouseover', () => {
        setTimeout(() => {
            popup.style.display = 'block';
            popup.innerHTML = '<a id="visible-entry" class="z-menu-item" href="#">Göç İdaresinden YKN Talebi V2</a>';
            popup.firstElementChild.addEventListener('click', (event) => {
                event.preventDefault();
                visibleClicks += 1;
                document.body.insertAdjacentHTML('beforeend', '<input title="Kabul Mektup ID"><button>Kabul Mektup ID ile Ara</button>');
            });
        }, 30);
    });

    try {
        const response = await harness.send({
            action: 'OPEN_YOKSIS_YKN_REQUEST',
            requestId: 'navigation-delayed-menu'
        });

        assert.equal(response.success, true);
        assert.equal(staleClicks, 0);
        assert.equal(visibleClicks, 1);
    } finally {
        harness.close();
    }
});

test('YÖKSİS search uses the ZK button cell beside the acceptance input once', async () => {
    const harness = createContentHarness(`
        <table>
            <tr>
                <td>Kabul Mektup Id</td>
                <td><input class="z-textbox" title="Kabul Mektup Id veya YÖKSİS ID"></td>
                <td class="z-button-cm"><table class="z-button"><tbody><tr><td><span>Kabul Mektup Id ile Ara</span></td></tr></tbody></table></td>
            </tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    let clickCount = 0;
    const button = harness.dom.window.document.querySelector('table.z-button');
    button.addEventListener('click', () => {
        clickCount += 1;
        setTimeout(() => {
            harness.dom.window.document.body.insertAdjacentHTML('beforeend', `
                <table id="student-form">
                    <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                    <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                </table>
            `);
        }, 25);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: '821 EC2 34',
            requestId: 'workflow-zk-button'
        });

        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
        assert.equal(response.buttonFound, true);
        assert.equal(harness.dom.window.document.querySelector('input.z-textbox').value, '821-EC2-34');
        assert.equal(clickCount, 1);
    } finally {
        harness.close();
    }
});

test('YÖKSİS search ignores hidden controls left by the previous student', async () => {
    const harness = createContentHarness(`
        <table id="old-search" style="display: none">
            <tr><td>Kabul Mektup ID</td><td><input id="old-acceptance-id"></td><td><button id="old-search-button">Kabul Mektup ID ile Ara</button></td></tr>
        </table>
        <table id="current-search">
            <tr><td>Kabul Mektup ID</td><td><input id="current-acceptance-id"></td><td><button id="current-search-button">Kabul Mektup ID ile Ara</button></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    let oldSearchClicks = 0;
    let currentSearchClicks = 0;
    harness.dom.window.document.getElementById('old-search-button').addEventListener('click', () => {
        oldSearchClicks += 1;
    });
    harness.dom.window.document.getElementById('current-search-button').addEventListener('click', () => {
        currentSearchClicks += 1;
        setTimeout(() => {
            harness.dom.window.document.body.insertAdjacentHTML('beforeend', `
                <table id="new-student-form">
                    <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                    <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                </table>
            `);
        }, 25);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'ZX-987-KL',
            requestId: 'workflow-hidden-previous-student'
        });

        assert.equal(response.success, true);
        assert.equal(oldSearchClicks, 0);
        assert.ok(currentSearchClicks > 0);
        assert.equal(harness.dom.window.document.getElementById('current-acceptance-id').value, 'ZX-987-KL');
    } finally {
        harness.close();
    }
});

test('YÖKSİS araması, onChange sonrası yeniden oluşturulan kabul alanına kodu tekrar yazar', async () => {
    const harness = createContentHarness(`
        <div id="search-host">
            <table><tr><td>Kabul Mektup ID</td><td><input id="acceptance-id"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr></table>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');
    const host = harness.dom.window.document.getElementById('search-host');
    let rerendered = false;
    let clickCount = 0;

    const bindSearchControls = () => {
        const input = harness.dom.window.document.getElementById('acceptance-id');
        const button = harness.dom.window.document.getElementById('search');
        input.addEventListener('change', () => {
            if (rerendered) return;
            rerendered = true;
            host.innerHTML = '<table><tr><td>Kabul Mektup ID</td><td><input id="acceptance-id"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr></table>';
            bindSearchControls();
        });
        button.addEventListener('click', () => {
            clickCount += 1;
            setTimeout(() => {
                harness.dom.window.document.body.insertAdjacentHTML('beforeend', `
                    <table id="student-form">
                        <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                        <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                    </table>
                `);
            }, 25);
        });
    };
    bindSearchControls();

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'AB-123-CD',
            requestId: 'workflow-zk-rerender'
        });

        assert.equal(response.success, true);
        assert.equal(harness.dom.window.document.getElementById('acceptance-id').value, 'AB-123-CD');
        assert.equal(clickCount, 1);
    } finally {
        harness.close();
    }
});

test('YÖKSİS ikinci aramada aynı parmak izli formun gerçekten yenilendiğini doğrular', async () => {
    const studentForm = `
        <table id="student-form">
            <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
        </table>
    `;
    const harness = createContentHarness(`
        <table>
            <tr><td>Kabul Mektup ID</td><td><input id="acceptance-id"></td><td><button id="search">Kabul Mektup ID ile Ara</button></td></tr>
        </table>
        ${studentForm}
    `, 'https://yoksis.yok.gov.tr/student');
    const search = harness.dom.window.document.getElementById('search');
    search.addEventListener('click', () => {
        setTimeout(() => {
            // Yeni öğrencinin formu aynı id/etiketler ve boş değerlerle gelebilir.
            // Sadece fingerprint kullanan eski yaklaşım bunu önceki form sanıyordu.
            harness.dom.window.document.getElementById('student-form').outerHTML = studentForm;
        }, 25);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'ZX-456-YW',
            requestId: 'workflow-second-student'
        });

        assert.equal(response.success, true);
        assert.equal(response.formReady, true);
        assert.equal(harness.dom.window.document.getElementById('acceptance-id').value, 'ZX-456-YW');
    } finally {
        harness.close();
    }
});

test('YÖKSİS hazır kontrolü önceki formu yeni aramanın sonucu saymaz', async () => {
    const harness = createContentHarness(`
        <table id="student-form">
            <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');

    const readinessDiagnostics = [];
    harness.dom.window.console.warn = (...args) => readinessDiagnostics.push(args);

    try {
        const state = await harness.send({ action: 'GET_YOKSIS_FORM_STATE', requestId: 'old-form-state' });
        const response = await harness.send({
            action: 'WAIT_YOKSIS_FORM',
            timeoutMs: 250,
            afterFingerprint: state.fingerprint,
            afterDomRevision: state.domRevision,
            requireFreshResult: true,
            requestId: 'must-not-accept-old-form'
        });

        assert.equal(response.success, false);
        assert.equal(response.formReady, false);
        assert.equal(readinessDiagnostics[0]?.[0], '[YKN_FORM_READINESS] Öğrenci formu doğrulanamadı.');
        const diagnostic = JSON.parse(readinessDiagnostics[0]?.[1]);
        assert.equal(diagnostic.formSignals, 2);
        assert.ok(diagnostic.failureReasons.includes('no_fresh_search_result'));
        assert.equal(Object.hasOwn(diagnostic, 'fingerprint'), false);
    } finally {
        harness.close();
    }
});

test('manuel YÖKSİS aktarımı yalnızca güncel arama ve çelişmeyen düzenlenebilir form için açılır', async () => {
    const harness = createContentHarness(`
        <table><tr><td>Kabul Mektup ID</td><td><input id="acceptance-id"></td>
            <td><button id="search">Kabul Mektup ID ile Ara</button></td></tr></table>
        <table>
            <tr><td>Adı</td><td><input id="student-name"></td></tr>
            <tr><td>Soyadı</td><td><input id="student-surname"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');

    try {
        const search = await harness.send({ action: 'searchWithId', kabulId: 'ZX-456-YW',
            requestId: 'manual-search', waitForForm: false });
        const student = { passportNo: 'EXPECTED-PASSPORT', firstName: 'ALPHA', lastName: 'BETA' };
        const allowed = await harness.send({ action: 'CHECK_MANUAL_YOKSIS_FILL', requestId: 'manual-fill',
            searchRequestId: 'manual-search', expectedKabulId: 'ZX-456-YW', expectedStudent: student });

        assert.equal(search.searchTriggered, true);
        assert.equal(allowed.manualOverrideAllowed, true);

        harness.dom.window.document.getElementById('student-name').value = 'OTHER';
        harness.dom.window.document.getElementById('student-surname').value = 'STUDENT';
        harness.dom.window.document.getElementById('document-number').value = 'OTHER-PASSPORT';
        const mismatch = await harness.send({ action: 'CHECK_MANUAL_YOKSIS_FILL', requestId: 'manual-fill-mismatch',
            searchRequestId: 'manual-search', expectedKabulId: 'ZX-456-YW', expectedStudent: student });

        assert.equal(mismatch.manualOverrideAllowed, false);
    } finally {
        harness.close();
    }
});

test('Apply pasaport araması, yan sekmedeki arama alanına tam Enter zincirini gönderir', async () => {
    const harness = createContentHarness(`
        <input class="inputDatatableSearch" type="search" placeholder="Tabloda ara">
        <table><tbody></tbody></table>
    `, 'https://apply.topkapi.edu.tr/panel/applications');
    const searchInput = harness.dom.window.document.querySelector('.inputDatatableSearch');
    const receivedEvents = [];
    for (const type of ['keydown', 'keypress', 'keyup']) {
        searchInput.addEventListener(type, (event) => receivedEvents.push([type, event.key]));
    }

    try {
        const response = await harness.send({
            action: 'SEARCH_IN_APPLY',
            passportNo: 'P123456',
            requestId: 'apply-enter-search'
        });
        await new Promise((resolve) => setTimeout(resolve, 100));

        assert.equal(response.success, true);
        assert.equal(searchInput.value, 'P123456');
        assert.deepEqual(receivedEvents, [
            ['keydown', 'Enter'],
            ['keypress', 'Enter'],
            ['keyup', 'Enter']
        ]);
    } finally {
        harness.close();
    }
});

test('YÖKSİS form readiness waits for a form that appears after the search response', async () => {
    const harness = createContentHarness('<div id="loading">Yükleniyor</div>', 'https://yoksis.yok.gov.tr/student');
    const formTimer = setTimeout(() => {
        harness.dom.window.document.body.innerHTML = `
            <table>
                <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                <tr><td>Belge No</td><td><input id="document-number"></td></tr>
            </table>
        `;
    }, 50);

    try {
        const response = await harness.send({
            action: 'WAIT_YOKSIS_FORM',
            timeoutMs: 1000,
            requestId: 'workflow-2'
        });

        assert.equal(response.success, true);
        assert.equal(response.formReady, true);
    } finally {
        clearTimeout(formTimer);
        harness.close();
    }
});

test('YÖKSİS retains acceptance fields while filling blank remaining fields and photo', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Adı</td><td><input id="first-name" readonly value="TEST"></td></tr>
            <tr><td>Soyadı</td><td><input id="last-name" readonly value="STUDENT"></td></tr>
            <tr><td>Doğum Tarihi</td><td><input id="birth-date" readonly value="04.03.2000"></td></tr>
            <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
            <tr><td>Baba Adı</td><td><input id="father-name"></td></tr>
            <tr><td>Uyruğu</td><td><select id="nationality"><option>Türkiye</option></select></td></tr>
            <tr><td>Doğum Uyruğu</td><td><select id="birth-nationality"><option>Türkiye</option></select></td></tr>
            <tr><td>Doğum Yeri Ülkesi</td><td><select id="birth-country"><option>Türkiye</option></select></td></tr>
            <tr><td>Belgeyi Veren Ülke</td><td><select id="issue-country"><option>Türkiye</option></select></td></tr>
            <tr><td>Doğum Yeri Açıklaması</td><td><input id="birth-place"></td></tr>
            <tr><td>Belgeyi Veren Makam</td><td><input id="authority"></td></tr>
            <tr><td>Telefon No</td><td><input id="phone"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number" placeholder="Belge No" readonly value="P123456"></td></tr>
            <tr><td>Belge Düzenleme Tarihi</td><td><input id="issue-date"></td></tr>
            <tr><td>Belge Geçerlilik Tarihi</td><td><input id="expiry-date"></td></tr>
            <tr><td>Fotoğraf Adı</td><td><button id="photo-upload">Fotoğraf Yükle</button><input id="photo-file" type="file"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    makeFileInputWritable(harness.dom.window.document.getElementById('photo-file'));

    try {
        const response = await harness.send({
            action: 'fillRemainingData',
            data: {
                firstName: 'TEST',
                birthDate: '2000-03-04',
                lastName: 'STUDENT',
                anneAdi: 'ANNE',
                babaAdi: 'BABA',
                uyruk: 'Türkiye',
                dogumUlkesi: 'Türkiye',
                pasaportNo: 'P123456',
                birthPlace: 'ISTANBUL',
                issuingAuthority: 'NVI',
                issueDate: '2024-01-02',
                expiryDate: '2034-01-02',
                croppedPhotoBase64: 'data:image/jpeg;base64,AA==',
                photoFileName: 'student.jpg'
            }
        });

        assert.equal(response.success, true);
        assert.equal(response.photoUploaded, true);
        assert.equal(harness.dom.window.document.getElementById('birth-date').value, '04.03.2000');
        assert.equal(harness.dom.window.document.getElementById('first-name').value, 'TEST');
        assert.equal(harness.dom.window.document.getElementById('last-name').value, 'STUDENT');
        assert.equal(harness.dom.window.document.getElementById('mother-name').value, 'ANNE');
        assert.equal(harness.dom.window.document.getElementById('document-number').value, 'P123456');
        assert.equal(harness.dom.window.document.getElementById('issue-date').value, '02.01.2024');
        assert.equal(harness.dom.window.document.getElementById('expiry-date').value, '02.01.2034');
        assert.equal(harness.dom.window.document.getElementById('photo-file').files.length, 1);
    } finally {
        harness.close();
    }
});

test('photo-only MAIN result falls back to student fields and remains partial when a source field is still missing', async () => {
    const harness = createBackgroundHarness(
        { success: true, filledFields: [], missingFields: [], photoUploaded: true },
        { success: true, searchTriggered: true, formReady: true },
        {
            verificationResult: { success: false, filledFields: [], missingFields: ['Adı', 'Soyadı', 'Anne Adı', 'Baba Adı'] },
            finalVerificationResult: { success: false, filledFields: ['Belge Türü', 'Adı', 'Soyadı', 'Anne Adı'], missingFields: ['Baba Adı'] },
            contentResult: {
                success: true,
                filledFields: ['Belge Türü', 'Adı', 'Soyadı', 'Anne Adı'],
                missingFields: ['Baba Adı'],
                photoUploaded: false
            }
        }
    );
    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'photo-only-main-fallback',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            firstName: 'TEST',
            lastName: 'STUDENT',
            anneAdi: 'ANNE',
            babaAdi: 'BABA',
            croppedPhotoBase64: 'data:image/jpeg;base64,AA=='
        }
    });

    const fallback = harness.calls.find((call) => call.type === 'message' && call.message.action === 'fillRemainingData');
    assert.ok(fallback);
    assert.equal(fallback.message.data.croppedPhotoBase64, '');
    assert.equal(fallback.message.data.firstName, 'TEST');
    assert.equal(response.success, true);
    assert.equal(response.partial, true);
    assert.equal(response.photoUploaded, true);
    assert.deepEqual(Array.from(response.missingFields), ['Baba Adı']);
    assert.equal(response.fieldResults.find(({ label }) => label === 'Adı').status, 'verified');
    assert.equal(response.fieldResults.find(({ label }) => label === 'Baba Adı').status, 'missing');
});

test('photo alone never counts as a successful student-field transfer', async () => {
    const harness = createBackgroundHarness(
        { success: false, filledFields: [], missingFields: [], photoUploaded: true },
        { success: true, searchTriggered: true, formReady: true },
        {
            verificationResult: { success: false, filledFields: [], missingFields: ['Adı', 'Soyadı'] },
            contentResult: { success: false, filledFields: [], missingFields: ['Adı', 'Soyadı'], photoUploaded: false }
        }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'photo-is-not-data-success',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            firstName: 'TEST',
            lastName: 'STUDENT',
            croppedPhotoBase64: 'data:image/jpeg;base64,AA=='
        }
    });

    assert.equal(response.success, false);
    assert.equal(response.partial, true);
    assert.equal(response.photoUploaded, true);
    assert.deepEqual(Array.from(response.missingFields), ['Belge Türü', 'Adı', 'Soyadı']);
});

test('unsettled ZK verification fails closed without running a competing fallback', async () => {
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Adı'], missingFields: [], photoUploaded: true },
        { success: true, searchTriggered: true, formReady: true },
        {
            verificationResult: {
                success: false,
                filledFields: [],
                missingFields: ['Adı', 'Soyadı'],
                failedFields: ['Adı', 'Soyadı'],
                error: 'YÖKSİS güncellemesi zamanında tamamlanmadı; alanlar doğrulanamadı.'
            }
        }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'zk-update-timeout',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            firstName: 'TEST',
            lastName: 'STUDENT',
            croppedPhotoBase64: 'data:image/jpeg;base64,AA=='
        }
    });

    assert.equal(response.success, false);
    assert.equal(response.partial, true);
    assert.match(response.error, /zamanında tamamlanmadı/);
    assert.equal(harness.calls.some((call) => call.type === 'message' && call.message.action === 'fillRemainingData'), false);
});

test('YÖKSİS field verifier detects values removed by a simulated photo postback', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Adı</td><td><input id="first-name" value="TEST"></td></tr>
            <tr><td>Soyadı</td><td><input id="last-name" value="STUDENT"></td></tr>
            <tr><td>Anne Adı</td><td><input id="mother-name" value="ANNE"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    const firstNameInput = harness.dom.window.document.getElementById('first-name');
    firstNameInput.value = '';

    try {
        const response = await harness.send({
            action: 'verifyYoksisFields',
            data: { firstName: 'TEST', lastName: 'STUDENT', anneAdi: 'ANNE' }
        });

        assert.equal(response.success, false);
        assert.deepEqual(Array.from(response.filledFields), ['Soyadı', 'Anne Adı']);
        assert.deepEqual(Array.from(response.missingFields), ['Adı', 'Belge Türü']);
    } finally {
        harness.close();
    }
});

test('YÖKSİS field verification waits for an active ZK postback to finish', async () => {
    const harness = createContentHarness(`
        <table><tr><td>Adı</td><td><input id="first-name" value="TEST"></td></tr></table>
    `, 'https://yoksis.yok.gov.tr/student');
    harness.dom.window.zk = { processing: true };
    const finishPostback = setTimeout(() => { harness.dom.window.zk.processing = false; }, 120);
    const startedAt = Date.now();

    try {
        const response = await harness.send({
            action: 'verifyYoksisFields',
            data: { firstName: 'TEST', croppedPhotoBase64: 'data:image/jpeg;base64,AA==' }
        });

        assert.deepEqual(Array.from(response.filledFields), ['Adı']);
        assert.deepEqual(Array.from(response.missingFields), ['Belge Türü'], 'the form has no document type field');
        assert.ok(Date.now() - startedAt >= 100);
    } finally {
        clearTimeout(finishPostback);
        harness.close();
    }
});

test('consecutive students update the open form without reloading the YÖKSİS page', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Adı</td><td><input id="first-name"></td></tr>
            <tr><td>Soyadı</td><td><input id="last-name"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');

    try {
        await harness.send({ action: 'fillRemainingData', data: { firstName: 'ILK', lastName: 'OGRENCI' } });
        const secondResponse = await harness.send({ action: 'fillRemainingData', data: { firstName: 'IKINCI', lastName: 'OGRENCI' } });

        assert.equal(secondResponse.success, true);
        assert.equal(harness.dom.window.document.getElementById('first-name').value, 'IKINCI');
        assert.equal(harness.dom.window.document.getElementById('last-name').value, 'OGRENCI');
    } finally {
        harness.close();
    }
});

test('repeated YÖKSİS fill avoids duplicate field commits and duplicate photo assignment', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Adı</td><td><input id="first-name"></td></tr>
            <tr><td>Fotoğraf Adı</td><td><button id="photo-upload">Fotoğraf Yükle</button><input id="photo-file" type="file"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    const firstNameInput = harness.dom.window.document.getElementById('first-name');
    const fileInput = harness.dom.window.document.getElementById('photo-file');
    makeFileInputWritable(fileInput);
    let fieldChanges = 0;
    let photoChanges = 0;
    firstNameInput.addEventListener('change', () => { fieldChanges += 1; });
    fileInput.addEventListener('change', () => { photoChanges += 1; });
    const data = {
        firstName: 'TEST',
        croppedPhotoBase64: 'data:image/jpeg;base64,AA==',
        photoFileName: 'student.jpg'
    };

    try {
        await harness.send({ action: 'fillRemainingData', data });
        const firstCounts = { fieldChanges, photoChanges };
        const repeatResponse = await harness.send({ action: 'fillRemainingData', data });

        assert.equal(repeatResponse.photoUploaded, true);
        assert.deepEqual({ fieldChanges, photoChanges }, firstCounts);
        assert.equal(fileInput.files.length, 1);
    } finally {
        harness.close();
    }
});

test('YÖKSİS form readiness recognizes Ana Adı and photo button immediately without 10s delay', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Ana Adı</td><td><input id="mother-name"></td></tr>
            <tr><td>Baba Adı</td><td><input id="father-name"></td></tr>
            <tr><td>Fotoğraf Adı</td><td><button id="photo-upload">Fotoğraf Yükle</button><input id="photo-file" type="file"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    makeFileInputWritable(harness.dom.window.document.getElementById('photo-file'));

    const start = Date.now();
    try {
        const response = await harness.send({
            action: 'WAIT_YOKSIS_FORM',
            timeoutMs: 5000,
            requestId: 'test-fast-ana-adi'
        });

        const elapsed = Date.now() - start;
        assert.equal(response.success, true);
        assert.equal(response.formReady, true);
        assert.ok(elapsed < 1000, `Expected fast resolution under 1000ms, took ${elapsed}ms`);
    } finally {
        harness.close();
    }
});

test('YÖKSİS fillRemainingData fills open form immediately without 10s timeout', async () => {
    const harness = createContentHarness(`
        <table>
            <tr><td>Ana Adı</td><td><input id="mother-name"></td></tr>
            <tr><td>Baba Adı</td><td><input id="father-name"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number" placeholder="Belge No"></td></tr>
            <tr><td>Fotoğraf Adı</td><td><button id="photo-upload">Fotoğraf Yükle</button><input id="photo-file" type="file"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    makeFileInputWritable(harness.dom.window.document.getElementById('photo-file'));

    const start = Date.now();
    try {
        const response = await harness.send({
            action: 'fillRemainingData',
            data: {
                anneAdi: 'FATMA',
                babaAdi: 'MEHMET',
                pasaportNo: 'A12345678'
            }
        });

        const elapsed = Date.now() - start;
        assert.equal(response.success, true);
        assert.equal(harness.dom.window.document.getElementById('mother-name').value, 'FATMA');
        assert.equal(harness.dom.window.document.getElementById('father-name').value, 'MEHMET');
        assert.equal(harness.dom.window.document.getElementById('document-number').value, 'A12345678');
        assert.ok(elapsed < 1000, `Expected fast fill under 1000ms, took ${elapsed}ms`);
    } finally {
        harness.close();
    }
});

test('Apply document discovery returns real acceptance and passport candidates', async () => {
    const harness = createContentHarness(`
        <input name="mothersName" value="ANNE">
        <input name="fathersName" value="BABA">
        <input name="passportNumber" value="P123456">
        <input name="birthDate" value="02.01.2000">
        <label>Uyruk<select><option selected>Türkiye</option></select></label>
        <label>Doğduğunuz ülke<select><option selected>Türkiye</option></select></label>
        <div class="card"><h5 class="card-title">Oluşturulan Dosyalar</h5><a href="/uploads/acceptance-letters/letter.pdf">Resmi Kabul Mektubu</a></div>
        <div class="card"><h5 class="card-title">Yüklenen Dosyalar</h5><a href="/uploads/passport/passport.pdf">Pasaport</a></div>
    `, 'https://apply.topkapi.edu.tr/panel/applications/123');

    try {
        const response = await harness.send({
            action: 'GET_KABUL_CODE_OR_DOCUMENT',
            requestId: 'workflow-3'
        });

        assert.equal(response.success, true);
        assert.deepEqual(Array.from(response.acceptanceCandidates), ['https://apply.topkapi.edu.tr/uploads/acceptance-letters/letter.pdf']);
        assert.deepEqual(Array.from(response.passportCandidates), ['https://apply.topkapi.edu.tr/uploads/passport/passport.pdf']);
        assert.equal(response.data.pasaportNo, 'P123456');
        assert.equal(response.data.birthDate, '2000-01-02');
    } finally {
        harness.close();
    }
});

test('Apply document discovery returns all uploaded files as crop sources', async () => {
    const harness = createContentHarness(`
        <input name="mothersName" value="ANNE">
        <input name="fathersName" value="BABA">
        <input name="passportNumber" value="P123456">
        <input name="birthDate" value="02.01.2000">
        <div class="card">
            <h5>Yüklenen Dosyalar</h5>
            <div class="document-item"><span class="title">Diploma</span><a href="/uploads/diploma.pdf">İndir</a></div>
            <div class="document-item"><span class="title">Transkript</span><a href="/uploads/transkript.pdf">İndir</a></div>
            <div class="document-item"><span class="title">Pasaport</span><a href="/uploads/passport.pdf">İndir</a></div>
        </div>
        <div class="card">
            <h5>Oluşturulan Dosyalar</h5>
            <div class="document-item"><span class="title">Kabul Mektubu</span><a href="/uploads/kabul.pdf">İndir</a></div>
        </div>
    `, 'https://apply.topkapi.edu.tr/panel/applications/123');

    try {
        const response = await harness.send({
            action: 'GET_KABUL_CODE_OR_DOCUMENT',
            requestId: 'crop-sources-test'
        });

        assert.equal(response.success, true);
        const urls = (response.cropSources || []).map(s => s.url);
        assert.ok(urls.includes('https://apply.topkapi.edu.tr/uploads/passport.pdf'), 'passport should be in crop sources');
        assert.ok(urls.includes('https://apply.topkapi.edu.tr/uploads/diploma.pdf'), 'diploma should be in crop sources');
        assert.ok(urls.includes('https://apply.topkapi.edu.tr/uploads/transkript.pdf'), 'transcript should be in crop sources');
        assert.equal(urls.includes('https://apply.topkapi.edu.tr/uploads/kabul.pdf'), false, 'acceptance letter should not be a crop source');
    } finally {
        harness.close();
    }
});

test('background transfer accepts only a fresh content-search result or a fresh MAIN-world fallback', async () => {
    const contentHarness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true }
    );
    const contentResponse = await contentHarness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-content',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(contentResponse.success, true);
    assert.equal(contentResponse.formReady, true);
    assert.ok(!contentHarness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));

    const mainHarness = createBackgroundHarness(
        { inputFound: true, buttonFound: true, searchTriggered: true },
        { success: false, searchTriggered: false, formReady: false }
    );
    const mainResponse = await mainHarness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-main',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(mainResponse.success, true);
    assert.equal(mainResponse.formReady, true);
    assert.ok(mainHarness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));
    assert.ok(mainHarness.calls.some((call) => call.type === 'message' && call.message.action === 'GET_YOKSIS_FORM_STATE'));
    const readinessCall = mainHarness.calls.find((call) => call.type === 'message' && call.message.action === 'WAIT_YOKSIS_FORM');
    assert.equal(readinessCall.message.requireFreshResult, true);
    assert.equal(readinessCall.message.afterFingerprint, 'previous-student');
});

test('background retries a claimed content click only when the form is unchanged and still empty', async () => {
    const harness = createBackgroundHarness(
        { inputFound: true, buttonFound: true, searchTriggered: true },
        {
            success: false,
            searchTriggered: true,
            formReady: false,
            formFingerprintBeforeSearch: 'previous-student',
            domRevisionBeforeSearch: 7
        },
        { formReadyResponses: [{ success: true, formReady: false }, { success: true, formReady: true }] }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-click-not-applied',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, true);
    assert.equal(response.searchTriggered, true);
    assert.ok(harness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));
});

test('background does not retry when YÖKSİS changed after the content click', async () => {
    const harness = createBackgroundHarness(
        { inputFound: true, buttonFound: true, searchTriggered: true },
        {
            success: false,
            searchTriggered: true,
            formReady: false,
            formFingerprintBeforeSearch: 'previous-student',
            domRevisionBeforeSearch: 7
        },
        {
            formState: { success: true, fingerprint: 'changed-dom', domRevision: 8, hasPopulatedStudentForm: false },
            formReadyResponses: [{ success: true, formReady: false }]
        }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-no-duplicate-search',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, false);
    assert.ok(!harness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));
});

test('YKN timing diagnostics report stage metrics without acceptance or student data', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        {
            success: true,
            searchTriggered: true,
            formReady: true,
            timing: {
                inputReadyDurationMs: 8,
                inputWriteDurationMs: 56,
                searchClickDurationMs: 2,
                formWaitDurationMs: 180
            }
        },
        { diagnostics: true }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'diagnostics-no-personal-data',
        data: {
            yoksisId: 'PRIVATE-ACCEPTANCE-CODE',
            fullName: 'PRIVATE STUDENT NAME',
            passportNo: 'PRIVATE-PASSPORT'
        }
    });
    const logText = JSON.stringify(harness.timingLogs);

    assert.equal(response.success, true);
    assert.ok(logText.includes('acceptance-input-readiness'));
    assert.ok(logText.includes('search-trigger'));
    assert.ok(logText.includes('fresh-form-wait-content'));
    assert.ok(logText.includes('diagnostics-no-personal-data'));
    assert.ok(!logText.includes('PRIVATE-ACCEPTANCE-CODE'));
    assert.ok(!logText.includes('PRIVATE STUDENT NAME'));
    assert.ok(!logText.includes('PRIVATE-PASSPORT'));
});

test('background transfer waits for a delayed fresh form after the search click', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        {
            success: false,
            searchTriggered: true,
            formReady: false,
            formFingerprintBeforeSearch: 'previous-student',
            domRevisionBeforeSearch: 6
        }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-delayed-form',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, true);
    assert.equal(response.formReady, true);
    assert.ok(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'WAIT_YOKSIS_FORM'
        && call.message.requireFreshResult === true
        && call.message.afterFingerprint === 'previous-student'
        && call.message.afterDomRevision === 6));
    assert.ok(!harness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));
});

test('acceptance search activates its target before navigation and search timers run', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true },
        { hasYoksisTab: false }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-open-yoksis',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, true);
    assert.ok(harness.calls.some((call) => call.type === 'create-tab'
        && call.createProperties.url === 'https://yoksis.yok.gov.tr/'));
    assert.ok(harness.calls.some((call) => call.type === 'create-tab'
        && call.createProperties.active === false));
    assert.ok(harness.calls.some((call) => call.type === 'update-tab'
        && call.updateProperties.active === true));
    const activation = harness.calls.findIndex(call => call.type === 'update-tab' && call.updateProperties.active === true);
    const navigation = harness.calls.findIndex(call => call.message?.action === 'OPEN_YOKSIS_YKN_REQUEST');
    assert.ok(activation < navigation);
    assert.ok(activation < harness.calls.findIndex(call => call.message?.action === 'PING'));
    assert.ok(harness.calls.some((call) => call.type === 'focus-window'));
});

test('son YÖKSİS doldurma adımı sekmeyi öne alır', async () => {
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'workflow-final-fill',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            fullName: 'Test Student'
        }
    });

    assert.equal(response.success, true);
    assert.ok(harness.calls.some((call) => call.type === 'update-tab'
        && call.updateProperties.active === true));
    assert.ok(harness.calls.some((call) => call.type === 'focus-window'));
});

test('YÖKSİS hedef sekmesi service worker yeniden başladığında korunur', async () => {
    const sessionStorage = {};
    const tabs = [
        { id: 42, url: 'https://yoksis.yok.gov.tr/student', active: true, windowId: 7 },
        { id: 43, url: 'https://yoksis.yok.gov.tr/student', active: false, windowId: 7 }
    ];
    const searchWorker = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true },
        { yoksisTabs: tabs, sessionStorage }
    );
    const searchResponse = await searchWorker.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'worker-restart-search',
        data: { yoksisId: 'AB-123-CD' }
    });
    tabs[0].active = false;
    tabs[1].active = true;

    const restartedWorker = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true },
        { yoksisTabs: tabs, sessionStorage }
    );
    const fillResponse = await restartedWorker.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'worker-restart-fill',
        data: {
            yoksisReady: true,
            yoksisTabId: searchResponse.yoksisTabId,
            yoksisTabUrl: searchResponse.yoksisTabUrl,
            fullName: 'Test Student'
        }
    });

    assert.equal(searchResponse.success, true);
    assert.equal(searchResponse.yoksisTabId, 42);
    assert.equal(searchResponse.yoksisTabUrl, 'https://yoksis.yok.gov.tr/student');
    assert.equal(fillResponse.success, true);
    assert.equal(sessionStorage.activeYoksisTabId, 42);
    assert.ok(restartedWorker.calls.some((call) => call.type === 'update-tab'
        && call.tabId === 42
        && call.updateProperties.active === true));
    assert.ok(restartedWorker.calls.some((call) => call.type === 'message'
        && call.tabId === 42
        && call.message.action === 'WAIT_YOKSIS_FORM'));
});

test('arama sekmesi kapalıysa doldurma başka açık YÖKSİS sekmesine düşmez', async () => {
    const sessionStorage = { activeYoksisTabId: 42 };
    const validTab = {
        id: 43,
        url: 'https://yoksis.yok.gov.tr/student',
        active: true,
        windowId: 7
    };
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true },
        { yoksisTabs: [validTab], sessionStorage }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'stale-tab-replaced',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            fullName: 'Test Student'
        }
    });

    assert.equal(response.success, false);
    assert.match(response.error, /YÖKSİS sekmesi değişti veya kapandı/);
    assert.equal(sessionStorage.activeYoksisTabId, 42);
    assert.equal(harness.calls.some((call) => call.type === 'update-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'WAIT_YOKSIS_FORM'), false);
});

test('arama sekmesi kapalıysa doldurma için boş YÖKSİS sekmesi açılmaz', async () => {
    const sessionStorage = { activeYoksisTabId: 42 };
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true },
        { hasYoksisTab: false, yoksisTabs: [], sessionStorage, createdYoksisTabId: 99 }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'closed-tab-replaced',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            fullName: 'Test Student'
        }
    });

    assert.equal(response.success, false);
    assert.match(response.error, /YÖKSİS sekmesi değişti veya kapandı/);
    assert.equal(sessionStorage.activeYoksisTabId, 42);
    assert.equal(harness.calls.some((call) => call.type === 'create-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'update-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'WAIT_YOKSIS_FORM'), false);
});

test('arama sekmesi aynı kimlikle başka sayfaya yönlenmişse form doldurulmaz', async () => {
    const redirectedTab = {
        id: 42,
        url: 'https://yoksis.yok.gov.tr/another-page',
        active: true,
        windowId: 7
    };
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true },
        { yoksisTabs: [redirectedTab] }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'redirected-tab-fill',
        data: {
            yoksisReady: true,
            yoksisTabId: 42,
            yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            fullName: 'Test Student'
        }
    });

    assert.equal(response.success, false);
    assert.match(response.error, /YÖKSİS sekmesi değişti veya kapandı/);
    assert.equal(harness.calls.some((call) => call.type === 'update-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'WAIT_YOKSIS_FORM'), false);
});

test('doğrulanmış arama sekmesi bilgisi olmadan form doldurma başlamaz', async () => {
    const harness = createBackgroundHarness(
        { success: true, filledFields: ['Ad'], missingFields: [], photoUploaded: false },
        { success: true, searchTriggered: true, formReady: true }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'FILL_YOKSIS_FORM',
        requestId: 'missing-target-fill',
        data: { yoksisReady: true, fullName: 'Test Student' }
    });

    assert.equal(response.success, false);
    assert.match(response.error, /Doğrulanmış YÖKSİS hedef sekmesi yok/);
    assert.equal(harness.calls.some((call) => call.type === 'create-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'update-tab'), false);
    assert.equal(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'WAIT_YOKSIS_FORM'), false);
});

test('ardışık YÖKSİS aramaları requestId ile birbirine karışmaz', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true }
    );

    const requests = Array.from({ length: 15 }, (_, index) => ({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: `workflow-student-${index + 1}`,
        data: { yoksisId: `AB-${String(index + 123)}-${String.fromCharCode(67 + index)}D` }
    }));
    const responses = await Promise.all(requests.map((request) => harness.send(request)));

    assert.deepEqual(responses.map((response) => response.success), Array(15).fill(true));
    const searchMessages = harness.calls
        .filter((call) => call.type === 'message' && call.message.action === 'searchWithId')
        .map((call) => ({ requestId: call.message.requestId, kabulId: call.message.kabulId }));
    assert.deepEqual(searchMessages, requests.map((request) => ({
        requestId: request.requestId,
        kabulId: request.data.yoksisId
    })));
});

test('popup search also activates the shared YÖKSİS target', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true }
    );

    const response = await harness.send({
        action: 'SEARCH_YOKSIS_FROM_POPUP',
        requestId: 'popup-search-background',
        data: { yoksisId: 'EF-456-GH' }
    });

    assert.equal(response.success, true);
    assert.ok(harness.calls.some((call) => call.type === 'update-tab'
        && call.updateProperties.active === true));
});

test('eklenti popup araması da Tek Tık ile aynı YÖKSİS aktarım yolunu kullanır', async () => {
    const harness = createBackgroundHarness(
        { inputFound: false, buttonFound: false },
        { success: true, searchTriggered: true, formReady: true },
        { hasYoksisTab: false }
    );

    const response = await harness.send({
        action: 'SEARCH_YOKSIS_FROM_POPUP',
        requestId: 'popup-search',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, true);
    assert.ok(harness.calls.some((call) => call.type === 'create-tab'));
    assert.ok(harness.calls.some((call) => call.type === 'message'
        && call.message.action === 'searchWithId'));
});

test('ten students search and receive fields/photo in the same page without F5 or old controls', async () => {
    const harness = createContentHarness('<div id="searches"></div><div id="forms"></div><button id="reset">Temizle</button>', 'https://yoksis.yok.gov.tr/student');
    const { window } = harness.dom;
    const codes = Array.from({ length: 10 }, (_, studentIndex) => `TEST-${studentIndex}-CODE`);
    const searches = [];
    const uploads = [];
    const usedInputs = [];
    let resets = 0;
    let approvals = 0;
    let index = 0;
    function appendSearch() {
        const host = window.document.getElementById('searches');
        host.insertAdjacentHTML('beforeend', `<table id="search-${index}"><tr><td>Kabul Mektup ID</td><td><input title="Kabul Mektup ID"></td><td><button>Kabul Mektup ID ile Ara</button></td></tr></table>`);
        const panel = host.lastElementChild;
        const input = panel.querySelector('input');
        usedInputs.push(input);
        panel.querySelector('button').onclick = () => {
            searches.push(input.value);
            window.document.getElementById('forms').insertAdjacentHTML('beforeend', `<table id="form-${index}">
                <tr><td>Adı</td><td><input value="TEST${index}"></td></tr><tr><td>Soyadı</td><td><input value="SYNTHETIC"></td></tr>
                <tr><td>Anne Adı</td><td><input></td></tr><tr><td>Belge No</td><td><input></td></tr>
                <tr><td>Fotoğraf Adı</td><td><button>Fotoğraf Yükle</button><input type="file"></td></tr></table>`);
            const photo = window.document.getElementById(`form-${index}`).querySelector('input[type="file"]');
            makeFileInputWritable(photo);
            photo.addEventListener('change', () => uploads.push(index));
        };
    }
    window.confirm = () => { approvals += 1; return true; };
    window.document.getElementById('reset').onclick = () => {
        resets += 1;
        window.document.getElementById(`search-${index}`).hidden = true;
        window.document.getElementById(`form-${index}`).hidden = true;
        index += 1;
        appendSearch();
    };
    appendSearch();

    try {
        for (const [studentIndex, code] of codes.entries()) {
            const student = { firstName: `TEST${studentIndex}`, lastName: 'SYNTHETIC', anneAdi: `MOTHER${studentIndex}`,
                passportNo: `FAKE${studentIndex}`, croppedPhotoBase64: 'data:image/jpeg;base64,AA==', photoFileName: 'synthetic.jpg' };

            const searched = await harness.send({ action: 'searchWithId', kabulId: code, requestId: `student-${studentIndex}`, expectedStudent: student });
            const bound = await harness.send({ action: 'WAIT_YOKSIS_FORM', requireBoundSearch: true, expectedKabulId: code, expectedStudent: student });
            const filled = await harness.send({ action: 'fillRemainingData', data: student, requestId: `student-${studentIndex}` });
            const repeated = await harness.send({ action: 'fillRemainingData', data: student, requestId: `student-${studentIndex}` });

            assert.equal(searched.formReady, true);
            assert.equal(bound.formReady, true);
            assert.equal(filled.photoUploaded, true);
            assert.equal(repeated.photoUploaded, true);
            assert.equal(window.document.getElementById(`form-${studentIndex}`).querySelector('input').value, student.firstName);
        }
        assert.deepEqual(searches, codes);
        assert.deepEqual(uploads, codes.map((_, studentIndex) => studentIndex));
        assert.equal(resets, codes.length - 1);
        assert.equal(approvals, codes.length - 1);
        assert.deepEqual(usedInputs.map((input) => input.value), codes);
    } finally { harness.close(); }
});

test('a restarted page/controller cannot fill a different student using stored old data or old form readiness', async () => {
    const harness = createContentHarness('<table><tr><td>Anne Adı</td><td><input value="OLD"></td></tr><tr><td>Belge No</td><td><input value="OLD-DOC"></td></tr></table>',
        'https://yoksis.yok.gov.tr/student', { studentData: { anneAdi: 'OLD', passportNo: 'OLD-DOC' } });

    try {
        const bound = await harness.send({ action: 'WAIT_YOKSIS_FORM', requireBoundSearch: true, expectedKabulId: 'NEW-123-ID' });
        const missingPayload = await harness.send({ action: 'fillRemainingData', requestId: 'new-workflow' });

        assert.equal(bound.formReady, false);
        assert.equal(missingPayload.success, false);
        assert.equal(harness.dom.window.document.querySelector('input').value, 'OLD');
    } finally { harness.close(); }
});

test('Apply selected radio label and disabled marital dropdown remain authoritative without option-code mapping', async () => {
    const harness = createContentHarness('<input name="firstName" value="SYNTHETIC"><input name="lastName" value="TEST">' +
        '<fieldset><label><input name="gender" type="radio" value="1" checked>Female</label><label><input name="gender" type="radio" value="2">Male</label></fieldset>' +
        '<label for="marital">Marital Status</label><select disabled id="marital"><option value="2" selected>Single</option></select>', 'https://apply.topkapi.edu.tr/panel/student');

    try {
        const result = await harness.send({ action: 'copyData' });

        assert.equal(result.data.cinsiyet, 'Kadın');
        assert.equal(result.data.genderSource, 'apply');
        assert.equal(result.data.medeniHali, 'Bekar');
        assert.equal(result.data.maritalSource, 'apply');
    } finally { harness.close(); }
});

test('Apply student number is read from the side panel and stays empty when it is absent or unclear', async () => {
    const panel = (value, label = 'OIS Öğrenci No') => `<label><span><span>icon</span><span><span>${value}</span>\n<span>${label}</span></span></span></label>`;
    for (const [markup, expected] of [
        [panel('26000000001') + panel('52435', 'OIS Öğrenci ID'), '26000000001'],
        [panel('52435', 'OIS Öğrenci ID'), ''],
        [panel(''), ''],
        [panel('26000000001') + panel('26000000002'), '']
    ]) {
        const harness = createContentHarness(markup, 'https://apply.topkapi.edu.tr/panel/applications/edit/1');
        try {
            assert.equal((await harness.send({ action: 'copyData' })).data.studentNumber, expected);
        } finally { harness.close(); }
    }
});

test('Apply gender is read from the selected profile tab while its tab pane is inactive', async () => {
    const harness = createContentHarness('<div id="personal-info" class="tab-pane fade" style="display:none">' +
        '<div class="col-md-6"><label>Cinsiyet</label><select name="gender" aria-hidden="true">' +
        '<option value="Female" selected>Kadın</option><option value="Male">Erkek</option></select></div></div>',
    'https://apply.topkapi.edu.tr/panel/student');

    try {
        const result = await harness.send({ action: 'copyData' });

        assert.equal(result.data.cinsiyet, 'Kadın');
        assert.equal(result.data.genderSource, 'apply');
    } finally { harness.close(); }
});

test('fallback field claims are discarded when the final AU verification finds an empty form', async () => {
    const harness = createBackgroundHarness({ filledFields: [], photoUploaded: true }, {}, {
        verificationResult: { filledFields: [], missingFields: ['Adı'] },
        contentResult: { success: true, filledFields: ['Adı'], missingFields: [] },
        finalVerificationResult: { success: false, filledFields: [], missingFields: ['Adı'] }
    });

    const result = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'fallback-lost',
        data: { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', firstName: 'SYNTHETIC' } });

    assert.equal(result.success, false);
    assert.ok(result.missingFields.includes('Adı'));
});

test('unverified missing source demographics cannot be reported as a complete transfer', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Adı'] }, {}, {
        verificationResult: { success: true, filledFields: ['Adı'], missingFields: [] },
        contentResult: { success: true, filledFields: ['Adı'], missingFields: [] }
    });

    const result = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'manual-required',
        data: { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', firstName: 'SYNTHETIC',
            cinsiyet: '', genderSource: 'unverified', medeniHali: '', maritalSource: 'unverified' } });

    assert.equal(result.partial, true);
    assert.ok(result.missingFields.includes('Cinsiyet'));
    assert.ok(result.missingFields.includes('Medeni Hali'));
});

test('YÖKSİS araması, üstteki grup başlığını değil inputun altındaki "Kabul Mektup Id İle Ara" butonunu tetikler', async () => {
    const harness = createContentHarness(`
        <div class="z-groupbox">
            <div class="z-caption"><a id="caption-link" href="#">Kabul Mektup ID ile Sorgula</a></div>
            <div class="z-groupbox-cnt">
                <table>
                    <tbody>
                        <tr class="z-row">
                            <td class="z-row-inner"><span class="z-label">Kabul Mektup Id</span></td>
                            <td class="z-row-inner"><input id="kabul-id" class="z-textbox" type="text"></td>
                        </tr>
                        <tr class="z-row">
                            <td class="z-row-inner" colspan="2">
                                <span id="search-btn" class="z-button">
                                    <table cellspacing="0" cellpadding="0" border="0">
                                        <tbody>
                                            <tr><td class="z-button-cm">Kabul Mektup Id İle Ara</td></tr>
                                        </tbody>
                                    </table>
                                </span>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');
    for (const element of harness.dom.window.document.querySelectorAll('a, input, span, table, tr, td')) {
        element.getBoundingClientRect = () => ({ width: 120, height: 28, top: 10, left: 10, right: 130, bottom: 38 });
    }
    let captionClicks = 0;
    let searchButtonClicks = 0;
    harness.dom.window.document.getElementById('caption-link').addEventListener('click', (e) => {
        e.preventDefault();
        captionClicks += 1;
    });
    harness.dom.window.document.getElementById('search-btn').addEventListener('click', () => {
        searchButtonClicks += 1;
        setTimeout(() => {
            harness.dom.window.document.body.insertAdjacentHTML('beforeend', `
                <table id="student-form">
                    <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                    <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                </table>
            `);
        }, 20);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: '821-EC2-34',
            requestId: 'workflow-underneath-button'
        });

        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
        assert.equal(response.formReady, true);
        assert.equal(captionClicks, 0);
        assert.equal(searchButtonClicks, 1);
        assert.equal(harness.dom.window.document.getElementById('kabul-id').value, '821-EC2-34');
    } finally {
        harness.close();
    }
});

test('YÖKSİS araması, DOM click yanıt üretmediğinde MAIN-world ZK Button widget onClick olayını tetikler', async () => {
    const harness = createContentHarness(`
        <div class="z-vbox">
            <div class="z-hbox">
                <span class="z-label">Kabul Mektup Id</span>
                <input id="kabul-id" class="z-textbox" type="text">
            </div>
            <div class="z-hbox">
                <span id="search-btn" class="z-button">
                    <span class="z-button-cm">Kabul Mektup Id İle Ara</span>
                </span>
            </div>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');
    const { window } = harness.dom;
    for (const element of window.document.querySelectorAll('input, span, div')) {
        element.getBoundingClientRect = () => ({ width: 120, height: 28, top: 10, left: 10, right: 130, bottom: 38 });
    }
    const inputEl = window.document.getElementById('kabul-id');
    const buttonEl = window.document.getElementById('search-btn');
    const firedInputEvents = [];
    const firedButtonEvents = [];
    const inputWidget = {
        _value: '',
        _lastValue: '',
        setValue(val) {
            this._value = val;
        },
        fire(eventName, data) {
            firedInputEvents.push({ eventName, data });
        }
    };
    const buttonWidget = {
        fire(eventName) {
            firedButtonEvents.push(eventName);
            if (eventName === 'onClick') {
                setTimeout(() => {
                    window.document.body.insertAdjacentHTML('beforeend', `
                        <table id="student-form">
                            <tr><td>Anne Adı</td><td><input id="mother-name"></td></tr>
                            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
                        </table>
                    `);
                }, 15);
            }
        }
    };
    window.zk = {
        processing: false,
        Widget: {
            $(el) {
                if (el === inputEl) return inputWidget;
                if (el === buttonEl) return buttonWidget;
                return null;
            }
        }
    };

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: '991-AB7-12',
            requestId: 'workflow-zk-widget-button-below'
        });

        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
        assert.equal(response.formReady, true);
        assert.equal(inputEl.value, '991-AB7-12');
        assert.equal(inputWidget._value, '991-AB7-12');
        assert.equal(firedInputEvents.some((ev) => ev.eventName === 'onChange' && ev.data?.value === '991-AB7-12'), true);
        assert.deepEqual(firedButtonEvents, ['onClick']);
    } finally {
        harness.close();
    }
});

test('background, ilk boş YÖKSİS arama ekranında (fingerprint === "") tıklama sonuç üretmezse MAIN-world fallback çalıştırır', async () => {
    const harness = createBackgroundHarness(
        { inputFound: true, buttonFound: true, searchTriggered: true },
        {
            success: false,
            searchTriggered: true,
            formReady: false,
            formFingerprintBeforeSearch: '',
            domRevisionBeforeSearch: 0
        },
        {
            formState: { success: true, fingerprint: '', domRevision: 0, hasPopulatedStudentForm: false },
            formReadyResponses: [{ success: true, formReady: false }, { success: true, formReady: true }]
        }
    );

    const response = await harness.send({
        source: 'IKAMET_PORTAL',
        action: 'TRANSFER_TO_YOKSIS',
        requestId: 'workflow-empty-initial-fingerprint-retry',
        data: { yoksisId: 'AB-123-CD' }
    });

    assert.equal(response.success, true);
    assert.equal(response.searchTriggered, true);
    assert.equal(response.formReady, true);
    assert.ok(harness.calls.some((call) => call.type === 'script' && call.options.world === 'MAIN'));
});

test('önceki öğrencinin salt okunur alanları Temizle sonrası kalsa bile yeni öğrenci araması bloklanmadan devam eder', async () => {
    const harness = createContentHarness(`
        <div id="search-box">
            <table><tr>
                <td>Kabul Mektup Id</td>
                <td><input id="kabul-id" class="z-textbox" value=""></td>
                <td><button id="search-btn">Kabul Mektup Id İle Ara</button></td>
            </tr></table>
        </div>
        <div id="student-container">
            <table>
                <tr><td>Adı</td><td><input id="ad" value="GULJEMAL"></td></tr>
                <tr><td>Soyadı</td><td><input id="soyad" value="SOYEKOVA" readonly></td></tr>
                <tr><td>Doğum Tarihi</td><td><input id="birth-date" value="19.06.2003"></td></tr>
                <tr><td>Belge No</td><td><input id="belge-no" value="A2697635" readonly></td></tr>
                <tr>
                    <td><button id="kaydet-btn" class="z-button">Kaydet</button></td>
                    <td><button id="temizle-btn" class="z-button">Temizle</button></td>
                </tr>
            </table>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');
    const { window } = harness.dom;
    let resetClicked = 0;
    let searchClicked = 0;

    // Kabul mektubundan gelen salt-okunur alanlar kalabilir, ancak form değişmeli
    // ve yeni öğrenci aramasından önce eski düzenlenebilir değer kalmamalıdır.
    window.document.getElementById('temizle-btn').addEventListener('click', () => {
        resetClicked += 1;
        window.document.getElementById('ad').value = '';
        // soyad ve belge-no bilerek bırakılıyor (kullanıcının karşılaştığı YÖKSİS durumu)
    });

    window.document.getElementById('search-btn').addEventListener('click', () => {
        searchClicked += 1;
        setTimeout(() => {
            window.document.getElementById('student-container').innerHTML = `
                <table>
                    <tr><td>Adı</td><td><input id="ad" value="NEWSTUDENT"></td></tr>
                    <tr><td>Soyadı</td><td><input id="soyad" value="NEWSURNAME"></td></tr>
                    <tr><td>Doğum Tarihi</td><td><input id="birth-date" value="19.06.2003"></td></tr>
                    <tr><td>Belge No</td><td><input id="belge-no" value="B9999999"></td></tr>
                    <tr>
                        <td><button id="kaydet-btn" class="z-button">Kaydet</button></td>
                        <td><button id="temizle-btn" class="z-button">Temizle</button></td>
                    </tr>
                </table>
            `;
        }, 20);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'NEW-999-ID',
            requestId: 'second-student-transition',
            expectedStudent: { studentName: 'NEWSTUDENT', studentSurname: 'NEWSURNAME', birthDate: '19.06.2003', passportNo: 'B9999999' }
        });

        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
        assert.equal(response.formReady, true);
        assert.equal(resetClicked, 1);
        assert.equal(searchClicked, 1);
        assert.equal(window.document.getElementById('kabul-id').value, 'NEW-999-ID');
        assert.equal(window.document.getElementById('ad').value, 'NEWSTUDENT');
    } finally {
        harness.close();
    }
});

test('ZK AU kuyruğunda ertelenmiş onChange olsa bile arama butonu 8 saniye beklemeden hemen tetiklenir', async () => {
    const harness = createContentHarness(`
        <div class="z-groupbox">
            <table>
                <tr>
                    <td>Kabul Mektup Id</td>
                    <td><input id="kabul-id" class="z-textbox" value=""></td>
                </tr>
                <tr>
                    <td colspan="2"><span id="search-btn" class="z-button">Kabul Mektup Id İle Ara</span></td>
                </tr>
            </table>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');
    const { window } = harness.dom;
    const desktop = {};
    window.zAu = {
        processing: () => false,
        getAuRequests: () => [{ cmd: 'onChange', data: { value: 'CODE-123' } }] // deferrable queued request
    };
    window.zk = {
        processing: false,
        mounting: false,
        loading: 0,
        Desktop: { all: { d1: desktop } },
        Widget: {
            $: (el) => {
                if (el.id === 'kabul-id') {
                    return {
                        _value: '',
                        setValue(v) { this._value = v; },
                        fire(evt, data) {}
                    };
                }
                if (el.id === 'search-btn' || el.closest('#search-btn')) {
                    return {
                        fire(evt) {
                            if (evt === 'onClick') {
                                searchTriggered += 1;
                                window.document.body.insertAdjacentHTML('beforeend', `
                                    <table id="student-form">
                                        <tr><td>Adı</td><td><input id="ad" value="FAST"></td></tr>
                                        <tr><td>Belge No</td><td><input id="belge" value="P123"></td></tr>
                                    </table>
                                `);
                            }
                        }
                    };
                }
                return null;
            }
        }
    };
    let searchTriggered = 0;
    const start = Date.now();

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: 'CODE-123',
            requestId: 'fast-search-test',
            expectedStudent: { studentName: 'FAST', passportNo: 'P123' }
        });

        const elapsed = Date.now() - start;
        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
        assert.ok(searchTriggered >= 1);
        assert.ok(elapsed < 2000, `Expected search to trigger rapidly under 2000ms, took ${elapsed}ms`);
    } finally {
        harness.close();
    }
});

test('YÖKSİS araması, Belge Sorgula (Pasaport) butonunu değil yalnızca Kabul Mektup Id İle Ara butonunu tetikler', async () => {
    const harness = createContentHarness(`
        <div id="sidebar">
            <div id="belge-sorgula-box">
                <span>Belge Sorgula (Pasaport ile Giriş Bilgisi Sorgulama)</span>
                <input id="belge-no-inp" placeholder="Pasaport/Belge No" type="text">
                <button id="btn-belge-sorgula">Belge Sorgula</button>
            </div>
            <div id="kabul-sorgula-box">
                <span>Kabul Mektup ID ile Sorgula</span>
                <input id="kabul-id-inp" class="z-textbox" type="text">
                <button id="btn-kabul-ara">Kabul Mektup Id İle Ara</button>
            </div>
        </div>
    `, 'https://yoksis.yok.gov.tr/student');

    const win = harness.dom.window;
    for (const el of win.document.querySelectorAll('div, span, input, button')) {
        el.getBoundingClientRect = () => ({ width: 140, height: 30, top: 10, left: 10, right: 150, bottom: 40 });
    }

    let belgeSorgulaClicks = 0;
    let kabulAraClicks = 0;

    win.document.getElementById('btn-belge-sorgula').addEventListener('click', () => {
        belgeSorgulaClicks += 1;
    });

    win.document.getElementById('btn-kabul-ara').addEventListener('click', () => {
        kabulAraClicks += 1;
        setTimeout(() => {
            win.document.body.insertAdjacentHTML('beforeend', `
                <table id="student-form">
                    <tr><td>Adı</td><td><input id="ad" value="ADAM"></td></tr>
                    <tr><td>Belge No</td><td><input id="belge" value="A4069288"></td></tr>
                </table>
            `);
        }, 10);
    });

    try {
        const response = await harness.send({
            action: 'searchWithId',
            kabulId: '6A5-CF8-84',
            requestId: 'test-exclude-belge-sorgula',
            expectedStudent: { studentName: 'ADAM', passportNo: 'A4069288' }
        });

        assert.equal(belgeSorgulaClicks, 0, 'Belge Sorgula butonu kesinlikle tetiklenmemelidir!');
        assert.equal(kabulAraClicks, 1, 'Yalnızca Kabul Mektup Id İle Ara butonu tetiklenmelidir!');
        assert.equal(response.success, true);
        assert.equal(response.searchTriggered, true);
    } finally {
        harness.close();
    }
});



test('serial student reset sends one MAIN-world command even after a fast ZK response', async () => {
    const harness = createContentHarness(`<div><table><tr><td>Anne Adı</td><td><input value="PREVIOUS"></td></tr></table>
        <button id="save">Kaydet</button><button id="reset">Temizle</button></div>`, 'https://yoksis.yok.gov.tr/student');
    const { window } = harness.dom;
    let resetEvents = 0;
    const widget = { fire() { resetEvents += 1;
        window.document.querySelector('input').value = '';
        window.document.body.insertAdjacentHTML('beforeend', '<label>Kabul Mektup ID<input title="Kabul Mektup ID"></label><button>Kabul Mektup ID ile Ara</button>');
        window.queueMicrotask(() => { for (const listener of listeners) listener.onResponse(); });
    } };
    const listeners = new Set();
    window.zk = { Widget: { $: element => element?.id === 'reset' ? widget : null }, Desktop: { all: {} } };
    window.zAu = { processing: () => false };
    window.zWatch = { listen: ({ onResponse }) => listeners.add(onResponse), unlisten: ({ onResponse }) => listeners.delete(onResponse) };

    try {
        await harness.send({ action: 'searchWithId', kabulId: 'FAST-RESET', requestId: 'fast-reset', waitForForm: false });

        assert.equal(resetEvents, 1);
    } finally { harness.close(); }
});

test('extension cropper verifies all fields and reports a partial transfer after photo postback', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Adı'], missingFields: [], photoUploaded: true }, {}, {
        verificationResult: { success: true, filledFields: ['Adı'], missingFields: ['Soyadı'] },
        finalVerificationResult: { success: true, filledFields: ['Adı'], missingFields: ['Soyadı'] },
        contentResult: { success: true, filledFields: ['Adı'], missingFields: ['Soyadı'] }
    });
    // The harness exposes storage only to prepare a synthetic, already verified search.
    Object.assign(harness.storageValues, { studentData: { yoksisReady: true, yoksisTabId: 42,
        yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', firstName: 'TEST', lastName: 'STUDENT' } });

    const response = await harness.send({ action: 'CROPPED_PHOTO_CONFIRMED', requestId: 'crop-transfer',
        photoBase64: 'data:image/jpeg;base64,AA==', fileName: 'synthetic.jpg' });

    assert.equal(response.partial, true);
    assert.equal(response.photoUploaded, true);
    assert.ok(Array.from(response.missingFields).includes('Soyadı'));
    assert.ok(harness.calls.some(call => call.message?.action === 'fillRemainingData'));
});


test('photo starts only after field verification and is followed by postback verification', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Belge Türü', 'Adı'], missingFields: [], photoUploaded: true }, {});
    const student = { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
        firstName: 'SYNTHETIC', croppedPhotoBase64: 'data:image/jpeg;base64,AA==' };

    const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'ordered-fill', data: student });

    const operations = harness.calls.flatMap(call => call.type === 'script' && call.options.args?.[1]
        ? [call.options.args[1]] : call.message?.action === 'verifyYoksisFields' ? ['verify'] : []);
    assert.deepEqual(operations, ['fields', 'verify', 'photo', 'verify']);
    assert.equal(response.partial, false);
    assert.equal(response.photoUploaded, true);
});

for (const [profile, label, field, value] of [
    [{ cinsiyet: 'Kadın' }, 'Cinsiyet', 'gender', 'Kadın'],
    [{ medeniHali: 'Bekar' }, 'Medeni Hali', 'marital', 'Bekar']
]) {
    test(`cropped-photo transfer preserves ${label} and correlates its single selection`, async () => {
        const harness = createBackgroundHarness({ success: true, filledFields: ['Belge Türü', 'Adı', label],
            missingFields: [], photoUploaded: true }, {});
        const student = { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            firstName: 'SYNTHETIC', croppedPhotoBase64: 'data:image/jpeg;base64,AA==', ...profile };

        const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM',
            requestId: 'profile-photo-transfer', data: student });

        assert.equal(response.success, true);
        assert.equal(response.partial, false);
        assert.equal(response.photoUploaded, true);
        const selections = harness.calls.filter(call => call.type === 'script'
            && call.options.func?.name === 'executeYoksisZkCommand'
            && call.options.args?.[0]?.action === 'selectRadio');
        assert.equal(selections.length, 1);
        assert.deepEqual(JSON.parse(JSON.stringify(selections[0].options.args[0])), {
            action: 'selectRadio', field, value, requestId: 'profile-photo-transfer'
        });
    });
}

test('cropped-photo transfer still completes missing fields when gender is present', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Adı'],
        missingFields: ['Soyadı'], photoUploaded: true }, {}, {
        verificationResult: { success: true, filledFields: ['Adı', 'Cinsiyet'], missingFields: ['Soyadı'] },
        finalVerificationResult: { success: true, filledFields: ['Adı', 'Cinsiyet'], missingFields: ['Soyadı'] },
        contentResult: { success: true, filledFields: ['Adı', 'Cinsiyet'], missingFields: ['Soyadı'] }
    });
    Object.assign(harness.storageValues, { studentData: { yoksisReady: true, yoksisTabId: 42,
        yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', firstName: 'SYNTHETIC', lastName: 'STUDENT', cinsiyet: 'Kadın' } });

    const response = await harness.send({ action: 'CROPPED_PHOTO_CONFIRMED', requestId: 'crop-profile-fallback',
        photoBase64: 'data:image/jpeg;base64,AA==', fileName: 'synthetic.jpg' });

    assert.equal(response.partial, true);
    assert.equal(response.photoUploaded, true);
    assert.ok(harness.calls.some(call => call.message?.action === 'fillRemainingData'));
    assert.equal(response.error, undefined);
});

test('extension cropper without a bound search refuses to upload a photo', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Adı'], photoUploaded: true }, {});
    harness.storageValues.studentData = { firstName: 'SYNTHETIC' };

    const response = await harness.send({ action: 'CROPPED_PHOTO_CONFIRMED', requestId: 'unbound-crop',
        photoBase64: 'data:image/jpeg;base64,AA==' });

    assert.equal(response.success, false);
    assert.match(response.error, /doğrulanmış/);
    assert.equal(harness.calls.some(call => call.type === 'script'), false);
});

test('successful acceptance search stores the verified target for the extension cropper', async () => {
    const harness = createBackgroundHarness({}, { success: true, searchTriggered: true, formReady: true });

    const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'TRANSFER_TO_YOKSIS', requestId: 'bound-search',
        data: { yoksisId: 'SYNTHETIC-CODE', firstName: 'SYNTHETIC' } });

    assert.equal(response.success, true);
    assert.equal(harness.storageValues.studentData.yoksisReady, true);
    assert.equal(harness.storageValues.studentData.yoksisTabId, 42);
    assert.equal(harness.storageValues.studentData.firstName, 'SYNTHETIC');
});

test('explicit manual YÖKSİS fill ignores stale form readiness and verifies the written fields', async () => {
    const target = createContentHarness(`
        <table><tr><td>Kabul Mektup ID</td><td><input id="acceptance-id"></td>
            <td><button id="search">Kabul Mektup ID ile Ara</button></td></tr></table>
        <table>
            <tr><td>Adı</td><td><input id="student-name"></td></tr>
            <tr><td>Soyadı</td><td><input id="student-surname"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    const search = await target.send({ action: 'searchWithId', kabulId: 'ZX-456-YW',
        requestId: 'manual-search', waitForForm: false });
    const background = createBackgroundHarness({}, {}, {
        targetHarness: target,
        formReadyResponses: [{ success: false, formReady: false }]
    });
    const student = { yoksisReady: false, yoksisManualOverrideAvailable: true,
        yoksisSearchRequestId: 'manual-search', yoksisId: 'ZX-456-YW', yoksisTabId: 42,
        yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', firstName: 'SYNTHETIC', lastName: 'STUDENT' };

    try {
        assert.equal(search.searchTriggered, true);
        const response = await background.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM',
            requestId: 'manual-fill', data: student, manualOverrideConfirmed: true });

        assert.equal(response.success, true, JSON.stringify(response));
        assert.deepEqual(JSON.parse(JSON.stringify(response.filledFields)), ['Adı', 'Soyadı']);
        assert.equal(target.dom.window.document.getElementById('student-name').value, 'SYNTHETIC');
        assert.equal(target.dom.window.document.getElementById('student-surname').value, 'STUDENT');
        assert.equal(background.calls.some(call => call.message?.action === 'CHECK_MANUAL_YOKSIS_FILL'), false);
    } finally {
        target.close();
    }
});


test('MAIN field phase leaves photo untouched and photo phase preserves the settled field values', async () => {
    const background = createBackgroundHarness({ success: true, filledFields: ['Adı'], photoUploaded: true }, {});
    const student = { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
        firstName: 'SYNTHETIC', croppedPhotoBase64: 'data:image/jpeg;base64,AA==' };
    const content = createContentHarness(`<table><tr><td>Adı</td><td><input id="name"></td></tr>
        <tr><td>Fotoğraf Adı</td><td><button>Fotoğraf Yükle</button><input id="photo" type="file"></td></tr></table>`,
        'https://yoksis.yok.gov.tr/student');
    const { window } = content.dom;
    const input = window.document.getElementById('name');
    const photo = window.document.getElementById('photo');
    makeFileInputWritable(photo);
    try {
        await background.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'phased-dom', data: student });
        const scripts = background.calls.filter(call => call.type === 'script' && ['fields', 'photo'].includes(call.options.args?.[1]));
        const fieldResult = window.eval(`(${scripts[0].options.func.toString()})`)(student, 'fields');

        assert.equal(input.value, 'SYNTHETIC');
        assert.equal(photo.files.length, 0);
        assert.equal(fieldResult.photoUploaded, false);
        input.value = 'SETTLED';
        const photoResult = window.eval(`(${scripts[1].options.func.toString()})`)(student, 'photo');
        assert.equal(input.value, 'SETTLED');
        assert.equal(photo.files.length, 1);
        assert.equal(photoResult.photoUploaded, true);
    } finally { content.close(); }
});


test('missing field verification response stops before photo upload or fallback', async () => {
    const harness = createBackgroundHarness({ success: true, filledFields: ['Adı'], photoUploaded: true }, {}, { verificationResult: {} });

    const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'missing-verification',
        data: { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
            firstName: 'SYNTHETIC', croppedPhotoBase64: 'data:image/jpeg;base64,AA==' } });

    assert.equal(response.success, false);
    assert.equal(response.partial, true);
    assert.equal(harness.calls.some(call => call.type === 'script' && call.options.args?.[1] === 'photo'), false);
    assert.equal(harness.calls.some(call => call.message?.action === 'fillRemainingData'), false);
});


test('serial search dismisses a prior YÖKSİS result modal with one click', async () => {
    const harness = createContentHarness(`<div class="z-messagebox"><button id="dismiss">Tamam</button></div>
        <table><tr><td>Kabul Mektup ID</td><td><input title="Kabul Mektup ID"></td><td><button>Kabul Mektup ID ile Ara</button></td></tr></table>`,
        'https://yoksis.yok.gov.tr/student');
    let dismissals = 0;
    harness.dom.window.document.getElementById('dismiss').onclick = () => { dismissals += 1; };
    try {
        await harness.send({ action: 'searchWithId', kabulId: 'NEXT-STUDENT', requestId: 'modal-dismiss', waitForForm: false });

        assert.equal(dismissals, 1);
    } finally { harness.close(); }
});


test('replaying an old acceptance request never replaces the next student temporary data', async () => {
    const harness = createBackgroundHarness({}, { success: true, searchTriggered: true, formReady: true });
    const first = { source: 'IKAMET_PORTAL', action: 'TRANSFER_TO_YOKSIS', requestId: 'first-search',
        data: { yoksisId: 'FIRST-STUDENT', firstName: 'FIRST' } };
    const second = { ...first, requestId: 'second-search', data: { yoksisId: 'SECOND-STUDENT', firstName: 'SECOND' } };

    await harness.send(first);
    await harness.send(second);
    await harness.send(first);

    assert.equal(harness.storageValues.studentData.yoksisId, 'SECOND-STUDENT');
    assert.equal(harness.calls.filter(call => call.message?.action === 'searchWithId').length, 2);
});


test('a late fill from the previous student cannot replace current temporary data', async () => {
    const harness = createBackgroundHarness({}, {}, { formReadyResponses: [{ success: false, formReady: false }] });
    harness.storageValues.studentData = { yoksisId: 'CURRENT-STUDENT', firstName: 'CURRENT' };

    const response = await harness.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM', requestId: 'late-old-fill',
        data: { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student', yoksisId: 'OLD-STUDENT', firstName: 'OLD' } });

    assert.equal(response.success, false);
    assert.equal(harness.storageValues.studentData.yoksisId, 'CURRENT-STUDENT');
    assert.equal(harness.calls.some(call => call.type === 'script' && call.options.args?.[1] === 'fields'), false);
});

test('real MAIN and content transfer keep nested student fields distinct across photo postback', async () => {
    const row = (label, id, kind = 'input') => `<td><span id="label-${id}">${label}</span></td><td>${kind === 'select'
        ? `<select id="${id}"><option value=""></option><option value="tr">Türkiye</option></select>`
        : `<input id="${id}">`}</td>`;
    const markup = `<table><tr><td id="outer-layout"><table><tr><td><fieldset><legend>Belge Sorgula</legend>
        <table><tr><td>Belge No</td><td><input id="search" placeholder="Pasaport/Belge No" value="KEEP-SEARCH"></td></tr></table></fieldset></td>
        <td><fieldset><legend>Öğrenci Bilgileri</legend><table>
        <tr>${row('Adı', 'first')}${row('Soyadı', 'last')}</tr>
        <tr>${row('Anne Adı', 'mother')}${row('Baba Adı', 'father')}</tr>
        <tr>${row('Doğum Tarihi', 'birth')}${row('Belge No', 'passport')}</tr>
        <tr>${row('Belge Düzenleme Tarihi', 'issue')}${row('Belge Geçerlilik Tarihi', 'expiry')}</tr>
        <tr>${row('Uyruğu', 'nationality', 'select')}${row('Doğum Uyruğu', 'birth-nationality', 'select')}</tr>
        <tr>${row('Doğum Yeri Ülkesi', 'birth-country', 'select')}${row('Belgeyi Veren Ülke', 'issuer-country', 'select')}</tr>
        <tr><td>Belge Türü</td><td><select id="document-type"><option value=""></option><option value="1">Umuma Mahsus Pasaport</option><option value="2">Hususi Pasaport</option></select></td></tr>
        <tr>${row('Doğum Yeri Açıklaması', 'birth-place')}${row('Belgeyi Veren Makam', 'authority')}</tr>
        <tr><td>Fotoğraf Adı</td><td><button>Fotoğraf Yükle</button><input id="photo" type="file"></td></tr>
        </table></fieldset></td></tr></table></td></tr></table>`;
    const target = createContentHarness(markup, 'https://yoksis.yok.gov.tr/student');
    const document = target.dom.window.document;
    const countryFramework = installCountryFramework(target.dom.window);
    makeFileInputWritable(document.getElementById('photo'));
    let photoUploads = 0;
    let searchChanges = 0;
    let countriesBeforePhoto = [];
    document.getElementById('search').addEventListener('change', () => { searchChanges += 1; });
    document.getElementById('photo').addEventListener('change', () => {
        photoUploads += 1;
        countriesBeforePhoto = Array.from(document.querySelectorAll('select')).map(select => select.value);
        document.getElementById('last').value = '';
        for (const select of document.querySelectorAll('select')) {
            target.dom.window.zk.Widget.$(select).setSelectedIndex(0);
            countryFramework.serverValues.set(select.id, '');
        }
    });
    const background = createBackgroundHarness({}, {}, { targetHarness: target });
    const student = { yoksisReady: true, yoksisTabId: 42, yoksisTabUrl: 'https://yoksis.yok.gov.tr/student',
        firstName: 'SYNTHETIC', lastName: 'STUDENT', anneAdi: 'MOTHER', babaAdi: 'FATHER',
        birthDate: '01.01.2000', issueDate: '02.02.2024', expiryDate: '03.03.2034', pasaportNo: 'SYNTHETIC-PASSPORT',
        uyruk: 'Türkiye', dogumUlkesi: 'Türkiye', dogumYeriAciklamasi: 'CITY', verenMakam: 'AUTHORITY',
        croppedPhotoBase64: 'data:image/jpeg;base64,AA==' };

    try {
        const response = await background.send({ source: 'IKAMET_PORTAL', action: 'FILL_YOKSIS_FORM',
            requestId: 'real-nested-transfer', data: student });

        assert.equal(response.success, true, JSON.stringify(response));
        assert.equal(response.partial, false, JSON.stringify(response));
        assert.equal(response.photoUploaded, true);
        assert.equal(photoUploads, 1);
        assert.deepEqual(countriesBeforePhoto, ['tr', 'tr', 'tr', 'tr', '2']);
        assert.deepEqual([...countryFramework.serverValues.values()], ['tr', 'tr', 'tr', 'tr', '2']);
        assert.equal(countryFramework.events.length, 10);
        assert.equal(searchChanges, 0);
        assert.equal(document.getElementById('search').value, 'KEEP-SEARCH');
        for (const [id, expected] of Object.entries({ first: 'SYNTHETIC', last: 'STUDENT', mother: 'MOTHER', father: 'FATHER',
            birth: '01.01.2000', issue: '02.02.2024', expiry: '03.03.2034', passport: 'SYNTHETIC-PASSPORT',
            'birth-place': 'CITY', authority: 'AUTHORITY' })) {
            assert.equal(document.getElementById(id).value, expected, id);
        }
        assert.equal(background.calls.filter(call => call.message?.action === 'fillRemainingData').length, 1);
    } finally { target.close(); }
});

test('manual YÖKSİS fill succeeds without prior completion notification or bound tab id', async () => {
    const target = createContentHarness(`
        <table>
            <tr><td>Adı</td><td><input id="student-name"></td></tr>
            <tr><td>Soyadı</td><td><input id="student-surname"></td></tr>
            <tr><td>Belge No</td><td><input id="document-number"></td></tr>
        </table>
    `, 'https://yoksis.yok.gov.tr/student');
    const background = createBackgroundHarness({}, {}, {
        targetHarness: target,
        formReadyResponses: [{ success: false, formReady: false }]
    });
    const student = {
        yoksisReady: false,
        yoksisId: 'ZX-456-YW',
        firstName: 'SYNTHETIC',
        lastName: 'STUDENT'
    };

    try {
        const response = await background.send({
            source: 'IKAMET_PORTAL',
            action: 'FILL_YOKSIS_FORM',
            requestId: 'manual-fill-without-ready-msg',
            data: student,
            manualOverrideConfirmed: true
        });

        assert.equal(response.success, true, JSON.stringify(response));
        assert.deepEqual(JSON.parse(JSON.stringify(response.filledFields)), ['Adı', 'Soyadı']);
        assert.equal(target.dom.window.document.getElementById('student-name').value, 'SYNTHETIC');
        assert.equal(target.dom.window.document.getElementById('student-surname').value, 'STUDENT');
    } finally {
        target.close();
    }
});

// Ekran düzeni 22.12.2026 tarihli YÖKSİS ekranından alındı; "Belge Sorgula" sonrasındaki yanıtlar varsayımdır.
const DOCUMENT_QUERY_NOTICE = 'Kabul mektubundaki belge numarası ve uyruk \'Belge Sorgula\' bölümüne aktarıldı. Belge düzenleyen ülkeyi kontrol edip ülkeye giriş tarihini girdikten sonra \'Belge Sorgula\' butonuna basınız. Öğrencinin kimlik ve belge bilgileri yalnızca belge sorgulamasıyla doldurulur.';

function createDocumentQueryTarget(options = {}) {
    const field = (label, id) => `<td>${label}</td><td><input id="${id}" disabled></td>`;
    const dateRow = options.stackedDate
        ? '<tr><td><span>Ülkeye Giriş Tarihi</span></td></tr><tr><td><span class="z-datebox"><input id="entry"></span></td></tr>'
        : options.missingDate ? '' : '<tr><td><span>Ülkeye Giriş Tarihi</span></td><td><span class="z-datebox"><input id="entry"></span></td></tr>';
    const target = createContentHarness(`<div class="z-window-embedded"><table><tr><td>
        <table><tr><td>Kabul Mektup Id</td><td><input id="code" title="Kabul Mektup Id"></td></tr>
            <tr><td><button id="search" type="button">Kabul Mektup Id İle Ara</button></td></tr></table>
        <fieldset><legend>Belge Sorgula (Pasaport ile Giriş Bilgisi Sorgulama)</legend><table>
            <tr><td>Belge No</td><td><input id="query-number"></td></tr>
            <tr><td>Belge Düzenleyen Ülke</td><td><input id="query-country"></td></tr>${dateRow}
            <tr><td><button id="query" type="button">Belge Sorgula</button></td></tr></table></fieldset></td>
        <td><fieldset><legend>Öğrenci Bilgileri</legend><table>
            <tr>${field('Adı', 'first')}${field('Soyadı', 'last')}</tr><tr>${field('Anne Adı', 'mother')}${field('Belge No', 'passport')}</tr>
        </table><button id="save" type="button">Kaydet</button></fieldset></td></tr></table></div>`, 'https://yoksis.yok.gov.tr/menu/menu.zul');
    const { window } = target.dom;
    const { document } = window;
    const listeners = new Set();
    const clicks = { search: 0, query: 0, save: 0, notice: 0 };
    const serverDates = [];
    const openDialog = (text) => {
        document.body.insertAdjacentHTML('beforeend', `<div class="z-messagebox-window z-window-highlighted" role="dialog"><div class="z-window-header">Bilgi</div>
            <div class="z-window-content"><div class="z-messagebox"><span class="z-label">${text}</span></div><button class="ok" type="button">Tamam</button></div></div>`);
    };
    const fillStudent = (student) => {
        for (const [id, value] of Object.entries(student)) document.getElementById(id).value = value;
        if (!options.lockedAfterQuery) for (const id of Object.keys(student)) document.getElementById(id).disabled = false;
    };
    const handlers = {
        search() {
            clicks.search += 1;
            document.getElementById('query-number').value = 'SYNTHETIC-PASSPORT';
            document.getElementById('query-country').value = 'SYNTHETIC-COUNTRY';
            setTimeout(() => openDialog(DOCUMENT_QUERY_NOTICE), options.noticeDelayMs || 0);
        },
        query() { clicks.query += 1; options.onQuery({ openDialog, fillStudent }); },
        save() { clicks.save += 1; }
    };
    const respond = (work) => window.setTimeout(() => {
        work();
        for (const listener of [...listeners]) listener.onResponse();
    }, 5);
    const dispatch = (id) => respond(handlers[id]);
    const closeDialog = (button) => respond(() => { clicks.notice += 1; button.closest('[role="dialog"]')?.remove(); });
    window.zk = { Desktop: { all: {} }, Widget: { $: (element) => {
        if (element?.id === 'entry') return {
            getFormat: () => options.dateFormat || 'dd.MM.yyyy',
            coerceFromString_: (text) => options.parseDate ? options.parseDate(text) : ({ parsedFrom: text }),
            fire(name, data) {
                respond(() => {
                    serverDates.push({ name, ...data });
                    if (options.rejectDate) element.closest('.z-datebox').insertAdjacentHTML('beforeend', '<span class="z-errorbox">x</span>');
                });
            }
        };
        if (handlers[element?.id]) return { fire: () => dispatch(element.id) };
        if (element?.classList?.contains('ok')) return { fire: () => closeDialog(element) };
        return null;
    } } };
    window.zAu = { processing: () => false, getAuRequests: () => [], sendNow() {} };
    window.zWatch = { listen: ({ onResponse }) => listeners.add(onResponse), unlisten: ({ onResponse }) => listeners.delete(onResponse) };
    // Content script yalıtılmış dünyada çalışır; ZK'ye değil DOM tıklamasına dayanan yolu da aynı işleyiciye bağla.
    for (const id of Object.keys(handlers)) document.getElementById(id).addEventListener('click', () => dispatch(id));
    return { ...target, document, clicks, serverDates, background: createBackgroundHarness({}, {}, { targetHarness: target, liveTarget: true }) };
}

const DOCUMENT_QUERY_REQUEST = {
    source: 'IKAMET_PORTAL', action: 'TRANSFER_TO_YOKSIS', requestId: 'document-query', lastEntryDate: '2025-11-05',
    data: { yoksisId: '821-EC2-34', firstName: 'SYNTHETIC', lastName: 'STUDENT', passportNo: 'SYNTHETIC-PASSPORT' }
};
const SYNTHETIC_RECORD = { first: 'SYNTHETIC', last: 'STUDENT', mother: 'MOTHER', passport: 'SYNTHETIC-PASSPORT' };

for (const [name, options] of [
    ['alanlar açılır', {}],
    ['kimlik alanları kilitli dolar', { lockedAfterQuery: true }],
    ['bilgi penceresi geç gelir', { noticeDelayMs: 1_900 }],
    ['tarih etiketi kutunun üstündedir', { stackedDate: true }],
    ['tarih kutusu eğik çizgi kullanır', { dateFormat: 'dd/MM/yyyy' }]
]) {
    test(`belge sorgusu: pencere kapatılır, tarih yazılır, sorgu bir kez gönderilir (${name})`, async () => {
        const page = createDocumentQueryTarget({ ...options, onQuery: ({ fillStudent }) => fillStudent(SYNTHETIC_RECORD) });
        try {
            const response = await page.background.send(DOCUMENT_QUERY_REQUEST);

            assert.equal(response.success, true, JSON.stringify(response));
            assert.equal(response.formReady, true);
            assert.deepEqual(page.clicks, { search: 1, query: 1, save: 0, notice: 1 });
            assert.equal(page.serverDates.length, 1);
            assert.equal(page.serverDates[0].value, options.dateFormat ? '05/11/2025' : '05.11.2025');
        } finally { page.close(); }
    });
}

test('belge sorgusu: YÖKSİS kayıt bulamazsa mesajı aynen döner ve arama yinelenmez', async () => {
    const page = createDocumentQueryTarget({ onQuery: ({ openDialog }) => openDialog('Girilen bilgilere ait giriş kaydı bulunamadı.') });
    try {
        const response = await page.background.send(DOCUMENT_QUERY_REQUEST);

        assert.equal(response.success, false);
        assert.equal(response.code, 'YOKSIS_DOCUMENT_QUERY_FAILED');
        assert.equal(response.error, 'YÖKSİS: Girilen bilgilere ait giriş kaydı bulunamadı.');
        assert.equal(page.clicks.search, 1);
        assert.equal(page.clicks.query, 1);
        assert.equal(page.clicks.save, 0);
    } finally { page.close(); }
});

test('belge sorgusu: başka öğrencinin kaydı gelirse zincir durur', async () => {
    const page = createDocumentQueryTarget({ onQuery: ({ fillStudent }) => fillStudent({ first: 'OTHER', last: 'PERSON', mother: 'X', passport: 'OTHER-PASSPORT' }) });
    try {
        const response = await page.background.send(DOCUMENT_QUERY_REQUEST);

        assert.equal(response.success, false);
        assert.match(response.error, /eşleşmeyen/);
        assert.equal(page.clicks.search, 1);
    } finally { page.close(); }
});

for (const [name, options, request, pattern] of [
    ['tarih gönderilmediyse', {}, { lastEntryDate: undefined }, /son giriş tarihini istiyor/],
    ['tarih alanı bulunamazsa', { missingDate: true }, {}, /alanı bulunamadı/],
    ['YÖKSİS tarihi reddederse', { rejectDate: true }, {}, /kabul etmedi/],
    ['YÖKSİS günü ve ayı ters okursa', { parseDate: () => new Date(2025, 4, 11) }, {}, /kabul etmedi/],
    ['tarih kutusunun biçimi doğrulanamazsa', { dateFormat: 'MM/dd/yyyy' }, {}, /kabul etmedi/]
]) {
    test(`belge sorgusu: ${name} "Belge Sorgula"ya basılmaz`, async () => {
        const page = createDocumentQueryTarget({ ...options, onQuery: () => {} });
        try {
            const response = await page.background.send({ ...DOCUMENT_QUERY_REQUEST, ...request });

            assert.equal(response.success, false);
            assert.equal(response.code, 'YOKSIS_DOCUMENT_QUERY_FAILED');
            assert.match(response.error, pattern);
            assert.equal(page.clicks.search, 1);
            assert.equal(page.clicks.query, 0);
        } finally { page.close(); }
    });
}

test('belge sorgusu: soldaki Belge No alanının dolması öğrenci formu sayılmaz', async () => {
    const page = createDocumentQueryTarget({ onQuery: () => {} });
    try {
        page.document.querySelectorAll('legend')[1].remove();
        page.document.getElementById('query-number').value = 'SYNTHETIC-PASSPORT';
        const response = await page.send({ action: 'WAIT_YOKSIS_FORM', requestId: 'left-box', timeoutMs: 400,
            expectedStudent: { passportNo: 'SYNTHETIC-PASSPORT' } });

        assert.equal(response.formReady, false);
    } finally { page.close(); }
});

test('belge sorgusu: giriş tarihi günlüğe ve geçici öğrenci verisine yazılmaz', () => {
    for (const source of [backgroundSource, contentSource, zkControlsSource]) {
        for (const call of source.match(/console\??\.\w+\??\.?\([^;]*;/g) || []) {
            assert.doesNotMatch(call, /lastEntryDate|entryDate|dateInput/);
        }
        assert.doesNotMatch(source, /storage\.\w+\.set\([^;]*lastEntryDate/);
    }
});
