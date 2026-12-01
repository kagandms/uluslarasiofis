import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const extensionRoot = resolve(testDirectory, '../ykn_eklenti-main');
const bridgeSource = await readFile(resolve(extensionRoot, 'bridge.js'), 'utf8');
const portalSecuritySource = await readFile(resolve(extensionRoot, 'portal-security.js'), 'utf8');

function createDeferred() {
    let resolveDeferred;
    let rejectDeferred;
    const promise = new Promise((resolvePromise, rejectPromise) => {
        resolveDeferred = resolvePromise;
        rejectDeferred = rejectPromise;
    });
    return { promise, resolve: resolveDeferred, reject: rejectDeferred };
}

function clonePlain(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

async function flushAsync() {
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));
    await new Promise((resolveImmediate) => setImmediate(resolveImmediate));
}

function createBridgeHarness(context, { fetchImpl, initialNow = 1_700_000_000_000 } = {}) {
    const dom = new JSDOM(
        `<!doctype html><html><body>
            <div id="workspace-content"><div id="view-ykn"></div></div>
            <button id="btn-staff-logout" type="button"><span id="logout-label">Çıkış Yap</span></button>
        </body></html>`,
        {
            url: 'https://portal.test/yetkili/',
            runScripts: 'outside-only'
        }
    );
    context.after(() => {
        dom.window.close();
    });

    const vmContext = dom.getInternalVMContext();
    let currentTime = initialNow;
    vmContext.Date.now = () => currentTime;

    const postedMessages = [];
    const runtimeSentMessages = [];
    const runtimeListeners = [];
    const fetchCalls = [];

    vmContext.postMessage = (message, targetOrigin) => {
        postedMessages.push({ message: clonePlain(message), targetOrigin });
    };

    vmContext.fetch = async (url, options = {}) => {
        fetchCalls.push({
            url,
            options: {
                method: options.method,
                credentials: options.credentials,
                cache: options.cache
            }
        });
        return fetchImpl(url, options, fetchCalls.length);
    };

    vmContext.chrome = {
        runtime: {
            id: 'test-extension-id',
            lastError: null,
            sendMessage(message, callback) {
                runtimeSentMessages.push(clonePlain(message));
                if (typeof callback === 'function') {
                    callback({ ok: true, echoedAction: message.action });
                }
            },
            onMessage: {
                addListener(listener) {
                    runtimeListeners.push(listener);
                }
            }
        }
    };

    vm.runInContext(portalSecuritySource, vmContext);
    vm.runInContext(bridgeSource, vmContext);

    function dispatchWebAppMessage(payload) {
        const event = new dom.window.MessageEvent('message', {
            data: { source: 'WEB_APP', payload },
            origin: dom.window.location.origin,
            source: dom.window
        });
        dom.window.dispatchEvent(event);
    }

    function dispatchRuntimeMessage(request) {
        assert.equal(runtimeListeners.length, 1);
        return new Promise((resolveResponse) => {
            let settled = false;
            const keepOpen = runtimeListeners[0](request, {}, (response) => {
                settled = true;
                resolveResponse({ keepOpen, response: clonePlain(response) });
            });
            if (!keepOpen && !settled) {
                resolveResponse({ keepOpen, response: undefined });
            }
        });
    }

    return {
        dom,
        postedMessages,
        runtimeSentMessages,
        fetchCalls,
        getSessionFetchCalls: () => fetchCalls.filter(({ url }) => url === '/api/session'),
        getOcrFetchCalls: () => fetchCalls.filter(({ url }) => url === '/api/ocr'),
        advanceTime: (deltaMs) => {
            currentTime += deltaMs;
        },
        dispatchWebAppMessage,
        dispatchRuntimeMessage
    };
}

test('consecutive bridge messages within 30s TTL reuse a single /api/session fetch', async (context) => {
    const harness = createBridgeHarness(context, {
        fetchImpl: async (url) => {
            assert.equal(url, '/api/session');
            return { ok: true, status: 200 };
        }
    });

    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);
    assert.deepEqual(harness.getSessionFetchCalls()[0].options, {
        method: undefined,
        credentials: 'same-origin',
        cache: 'no-store'
    });
    assert.equal(harness.postedMessages.length, 1);
    assert.equal(harness.postedMessages[0].message.type, 'PONG');

    harness.advanceTime(10_000);
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'ping-1' });
    await flushAsync();

    harness.advanceTime(10_000);
    harness.dispatchWebAppMessage({ action: 'SEARCH_STUDENT', requestId: 'search-1', passportNo: 'P12345' });
    await flushAsync();

    harness.advanceTime(9_999);
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'ping-2' });
    await flushAsync();

    assert.equal(harness.getSessionFetchCalls().length, 1);
    assert.equal(harness.runtimeSentMessages.length, 1);
    assert.equal(harness.runtimeSentMessages[0].action, 'SEARCH_STUDENT');
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'PONG' && message.requestId === 'ping-1'));
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'PONG' && message.requestId === 'ping-2'));
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'RESPONSE' && message.requestId === 'search-1'));
});

test('concurrent bridge messages share one in-flight /api/session fetch', async (context) => {
    const deferredSession = createDeferred();
    const harness = createBridgeHarness(context, {
        fetchImpl: () => deferredSession.promise
    });

    assert.equal(harness.getSessionFetchCalls().length, 1);

    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'concurrent-ping-1' });
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'concurrent-ping-2' });
    const auditPromise = harness.dispatchRuntimeMessage({
        source: 'YOKSIS_DOCUMENT_AUDIT',
        action: 'YOKSIS_DOCUMENT_AUDIT_RECORD',
        requestId: 'audit-req-1',
        scanId: 'scan-1',
        portalTabId: 5,
        data: {
            type: 'record',
            index: 1,
            total: 1,
            entry: { applicationNumber: '2026-00-0000001', studentNumber: '2600000001' },
            result: {
                status: 'verified',
                identity: {
                    applicationNumber: '2026-00-0000001',
                    studentNumber: '2600000001',
                    firstName: 'TEST',
                    lastName: 'STUDENT',
                    phone: '5000000000'
                },
                applicationStatus: 'Eksik Belge Bekliyor',
                documents: []
            }
        }
    });

    assert.equal(harness.getSessionFetchCalls().length, 1);

    deferredSession.resolve({ ok: true, status: 200 });
    const auditResult = await auditPromise;
    await flushAsync();

    assert.equal(harness.getSessionFetchCalls().length, 1);
    assert.deepEqual(auditResult.response, { success: true });
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'PONG' && message.requestId === 'concurrent-ping-1'));
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'PONG' && message.requestId === 'concurrent-ping-2'));
    assert.ok(harness.postedMessages.some(({ message }) => message.action === 'YOKSIS_DOCUMENT_AUDIT_RECORD' && message.requestId === 'audit-req-1'));
});

test('bridge re-verifies /api/session once the 30s TTL expires', async (context) => {
    const harness = createBridgeHarness(context, {
        fetchImpl: async () => ({ ok: true, status: 200 })
    });

    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);

    harness.advanceTime(29_999);
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'before-expiry' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);

    harness.advanceTime(1);
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'at-expiry' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 2);
    assert.ok(harness.postedMessages.some(({ message }) => message.type === 'PONG' && message.requestId === 'at-expiry'));
});

test('unauthenticated 401 responses are never cached and re-check immediately on next action', async (context) => {
    let authenticated = false;
    const harness = createBridgeHarness(context, {
        fetchImpl: async () => (authenticated ? { ok: true, status: 200 } : { ok: false, status: 401 })
    });

    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);
    assert.equal(harness.postedMessages.length, 0);

    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'unauth-ping' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 2);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.action === 'REQUEST_FAILED'
        && message.code === 'STAFF_SESSION_REQUIRED'
        && message.requestId === 'unauth-ping'
    )));

    authenticated = true;
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'post-login-ping' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 3);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.type === 'PONG'
        && message.ready === true
        && message.requestId === 'post-login-ping'
    )));

    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'cached-after-login' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 3);
});

test('clicking #btn-staff-logout immediately invalidates the cached staff session', async (context) => {
    let authenticated = true;
    const harness = createBridgeHarness(context, {
        fetchImpl: async () => (authenticated ? { ok: true, status: 200 } : { ok: false, status: 401 })
    });

    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);

    const logoutLabel = harness.dom.window.document.getElementById('logout-label');
    const logoutButton = harness.dom.window.document.getElementById('btn-staff-logout');
    logoutButton.addEventListener('click', (event) => {
        event.stopPropagation();
    });

    authenticated = false;
    logoutLabel.dispatchEvent(new harness.dom.window.MouseEvent('click', { bubbles: true }));

    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'after-logout' });
    await flushAsync();

    assert.equal(harness.getSessionFetchCalls().length, 2);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.action === 'REQUEST_FAILED'
        && message.code === 'STAFF_SESSION_REQUIRED'
        && message.requestId === 'after-logout'
    )));
});

test('clicking #btn-staff-logout during an in-flight /api/session check prevents stale cache population', async (context) => {
    const initialCheck = createDeferred();
    let sessionCallCount = 0;
    const harness = createBridgeHarness(context, {
        fetchImpl: async () => {
            sessionCallCount += 1;
            if (sessionCallCount === 1) {
                return initialCheck.promise;
            }
            return { ok: false, status: 401 };
        }
    });

    assert.equal(harness.getSessionFetchCalls().length, 1);

    const logoutButton = harness.dom.window.document.getElementById('btn-staff-logout');
    logoutButton.dispatchEvent(new harness.dom.window.MouseEvent('click', { bubbles: true }));

    initialCheck.resolve({ ok: true, status: 200 });
    await flushAsync();

    assert.equal(harness.postedMessages.length, 0);

    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'after-inflight-logout' });
    await flushAsync();

    assert.equal(harness.getSessionFetchCalls().length, 2);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.action === 'REQUEST_FAILED'
        && message.code === 'STAFF_SESSION_REQUIRED'
        && message.requestId === 'after-inflight-logout'
    )));
});

test('OCR 401/403 responses immediately invalidate the cached staff session', async (context) => {
    let sessionOk = true;
    let ocrStatus = 401;
    const harness = createBridgeHarness(context, {
        fetchImpl: async (url) => {
            if (url === '/api/session') {
                return sessionOk ? { ok: true, status: 200 } : { ok: false, status: 401 };
            }
            if (url === '/api/ocr') {
                return {
                    ok: false,
                    status: ocrStatus,
                    async json() {
                        return {};
                    }
                };
            }
            throw new Error(`Unexpected URL: ${url}`);
        }
    });

    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 1);

    const ocr401 = await harness.dispatchRuntimeMessage({
        action: 'OCR_IMAGE',
        imageBase64: 'data:image/png;base64,AAAA'
    });
    assert.equal(harness.getSessionFetchCalls().length, 1);
    assert.equal(harness.getOcrFetchCalls().length, 1);
    assert.equal(ocr401.response.success, false);
    assert.match(ocr401.response.error, /Yetkili oturumu gerekli/);

    sessionOk = false;
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'after-ocr-401' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 2);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.action === 'REQUEST_FAILED'
        && message.code === 'STAFF_SESSION_REQUIRED'
        && message.requestId === 'after-ocr-401'
    )));

    sessionOk = true;
    ocrStatus = 403;
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'relogin-before-403' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 3);

    const ocr403 = await harness.dispatchRuntimeMessage({
        action: 'OCR_IMAGE',
        imageBase64: 'data:image/png;base64,AAAA'
    });
    assert.equal(ocr403.response.success, false);
    assert.equal(harness.getSessionFetchCalls().length, 3);

    sessionOk = false;
    harness.dispatchWebAppMessage({ action: 'PING', requestId: 'after-ocr-403' });
    await flushAsync();
    assert.equal(harness.getSessionFetchCalls().length, 4);
    assert.ok(harness.postedMessages.some(({ message }) => (
        message.action === 'REQUEST_FAILED'
        && message.code === 'STAFF_SESSION_REQUIRED'
        && message.requestId === 'after-ocr-403'
    )));
});
