import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC_DIR = join(ROOT_DIR, 'public');
const SW_SOURCE = readFileSync(join(PUBLIC_DIR, 'sw.js'), 'utf8');

function createMockResponse({ status = 200, type = 'basic', body = 'ok' } = {}) {
    const response = {
        status,
        type,
        body,
        clone() {
            return createMockResponse({ status: this.status, type: this.type, body: this.body });
        }
    };
    return response;
}

function createSwHarness({ initialCacheName = 'ikamet-cache-v12', initialEntries = {}, fetchImpl } = {}) {
    const listeners = new Map();
    const cacheStorage = new Map();

    const ensureCache = (name) => {
        if (!cacheStorage.has(name)) {
            cacheStorage.set(name, new Map());
        }
        const store = cacheStorage.get(name);
        return {
            async addAll(paths) {
                for (const p of paths) {
                    store.set(p, createMockResponse({ body: `precached:${p}` }));
                }
            },
            async put(request, response) {
                const key = typeof request === 'string' ? request : request.url;
                store.set(key, response);
            },
            async match(request) {
                const key = typeof request === 'string' ? request : request.url;
                return store.get(key);
            }
        };
    };

    if (Object.keys(initialEntries).length > 0) {
        const store = new Map(Object.entries(initialEntries));
        cacheStorage.set(initialCacheName, store);
    }

    const caches = {
        async open(name) {
            return ensureCache(name);
        },
        async keys() {
            return [...cacheStorage.keys()];
        },
        async delete(name) {
            return cacheStorage.delete(name);
        },
        async match(request) {
            const key = typeof request === 'string' ? request : request.url;
            for (const store of cacheStorage.values()) {
                if (store.has(key)) {
                    return store.get(key);
                }
            }
            return undefined;
        }
    };

    const fetchCalls = [];
    const fetchMock = async (request) => {
        const url = typeof request === 'string' ? request : request.url;
        fetchCalls.push(url);
        if (fetchImpl) {
            return fetchImpl(request);
        }
        return createMockResponse({ body: `network:${url}` });
    };

    const selfObj = {
        location: { origin: 'https://topkapiunigoc.com' },
        skipWaitingCalled: false,
        clientsClaimCalled: false,
        skipWaiting() {
            selfObj.skipWaitingCalled = true;
        },
        clients: {
            async claim() {
                selfObj.clientsClaimCalled = true;
            }
        },
        addEventListener(type, handler) {
            listeners.set(type, handler);
        }
    };

    const context = vm.createContext({
        self: selfObj,
        caches,
        fetch: fetchMock,
        URL,
        Promise
    });

    vm.runInContext(SW_SOURCE, context, { filename: 'public/sw.js' });

    const dispatchInstall = async () => {
        const waitPromises = [];
        const handler = listeners.get('install');
        assert.ok(handler, 'install listener must be registered');
        handler({
            waitUntil(p) {
                waitPromises.push(p);
            }
        });
        await Promise.all(waitPromises);
    };

    const dispatchActivate = async () => {
        const waitPromises = [];
        const handler = listeners.get('activate');
        assert.ok(handler, 'activate listener must be registered');
        handler({
            waitUntil(p) {
                waitPromises.push(p);
            }
        });
        await Promise.all(waitPromises);
    };

    const dispatchFetch = async (url, { method = 'GET' } = {}) => {
        const handler = listeners.get('fetch');
        assert.ok(handler, 'fetch listener must be registered');
        let responded = false;
        let responsePromise = null;
        handler({
            request: { url, method },
            respondWith(promise) {
                responded = true;
                responsePromise = Promise.resolve(promise);
            }
        });
        return {
            responded,
            response: responded ? await responsePromise : undefined
        };
    };

    return {
        selfObj,
        cacheStorage,
        fetchCalls,
        dispatchInstall,
        dispatchActivate,
        dispatchFetch
    };
}

test('every path in PRECACHE_ASSETS exists in public/ and uses ikamet-cache-v12', async () => {
    const harness = createSwHarness();
    await harness.dispatchInstall();

    assert.equal(harness.selfObj.skipWaitingCalled, true);
    assert.ok(harness.cacheStorage.has('ikamet-cache-v12'), 'Expected CACHE_NAME to be ikamet-cache-v12');

    const precachedPaths = [...harness.cacheStorage.get('ikamet-cache-v12').keys()];
    assert.ok(precachedPaths.length > 0, 'PRECACHE_ASSETS must not be empty');
    assert.equal(precachedPaths.includes('/header_logo.jpg'), false, 'Missing /header_logo.jpg must not be precached');
    assert.equal(precachedPaths.includes('/icon.png'), false, 'Oversized /icon.png must not be precached');

    for (const assetPath of precachedPaths) {
        assert.ok(assetPath.startsWith('/'), `Precache path must start with "/": ${assetPath}`);
        const diskPath = join(PUBLIC_DIR, assetPath.slice(1));
        assert.equal(existsSync(diskPath), true, `Precached asset does not exist in public/: ${assetPath}`);
        assert.ok(statSync(diskPath).size > 0, `Precached asset is empty: ${assetPath}`);
    }
});

test('activate removes outdated caches and preserves ikamet-cache-v12', async () => {
    const harness = createSwHarness({
        initialCacheName: 'ikamet-cache-v11',
        initialEntries: { '/old.js': createMockResponse({ body: 'old' }) }
    });
    await harness.dispatchInstall();
    await harness.dispatchActivate();

    assert.equal(harness.cacheStorage.has('ikamet-cache-v11'), false);
    assert.equal(harness.cacheStorage.has('ikamet-cache-v12'), true);
});

test('immutable paths (/assets/, /pdfjs-support/, /mediapipe-support/) use Cache-First without background fetch on hit', async () => {
    const immutableUrls = [
        'https://topkapiunigoc.com/assets/main-AbC123.js',
        'https://topkapiunigoc.com/pdfjs-support/pdf.worker.min.mjs',
        'https://topkapiunigoc.com/mediapipe-support/vision_wasm_internal.wasm'
    ];

    const harness = createSwHarness();

    for (const targetUrl of immutableUrls) {
        // First request: cache miss -> fetches from network and populates cache
        const miss = await harness.dispatchFetch(targetUrl);
        assert.equal(miss.responded, true, `SW should handle ${targetUrl}`);
        assert.equal(miss.response.body, `network:${targetUrl}`);
        assert.equal(harness.fetchCalls.length, 1, `Expected 1 network fetch on cache miss for ${targetUrl}`);
        assert.equal(
            harness.cacheStorage.get('ikamet-cache-v12')?.get(targetUrl)?.body,
            `network:${targetUrl}`,
            `Expected cache to store 200 basic response for ${targetUrl}`
        );

        // Second request: cache hit -> returns cached response with ZERO network fetch calls
        harness.fetchCalls.length = 0;
        const hit = await harness.dispatchFetch(targetUrl);
        assert.equal(hit.responded, true, `SW should handle cached ${targetUrl}`);
        assert.equal(hit.response.body, `network:${targetUrl}`);
        assert.equal(
            harness.fetchCalls.length,
            0,
            `Cache-First hit for ${targetUrl} must NOT trigger background fetch()`
        );
    }
});

test('Cache-First does not cache non-200 or non-basic responses for immutable paths', async () => {
    const nonBasicUrl = 'https://topkapiunigoc.com/assets/opaque-123.js';
    const notFoundUrl = 'https://topkapiunigoc.com/pdfjs-support/missing.mjs';

    const harness = createSwHarness({
        fetchImpl: async (request) => {
            if (request.url === nonBasicUrl) {
                return createMockResponse({ status: 200, type: 'cors', body: 'cors-body' });
            }
            return createMockResponse({ status: 404, type: 'basic', body: 'not-found' });
        }
    });

    const nonBasicResult = await harness.dispatchFetch(nonBasicUrl);
    assert.equal(nonBasicResult.responded, true);
    assert.equal(nonBasicResult.response.body, 'cors-body');
    assert.equal(harness.cacheStorage.get('ikamet-cache-v12')?.has(nonBasicUrl) ?? false, false);

    const notFoundResult = await harness.dispatchFetch(notFoundUrl);
    assert.equal(notFoundResult.responded, true);
    assert.equal(notFoundResult.response.status, 404);
    assert.equal(harness.cacheStorage.get('ikamet-cache-v12')?.has(notFoundUrl) ?? false, false);
});

test('non-immutable static assets still use Stale-While-Revalidate and excluded routes bypass SW', async () => {
    const swrUrl = 'https://topkapiunigoc.com/favicon-96x96.png';
    const harness = createSwHarness({
        initialCacheName: 'ikamet-cache-v12',
        initialEntries: {
            [swrUrl]: createMockResponse({ body: 'cached-favicon' })
        }
    });

    const swrResult = await harness.dispatchFetch(swrUrl);
    assert.equal(swrResult.responded, true);
    assert.equal(swrResult.response.body, 'cached-favicon');
    assert.deepEqual(harness.fetchCalls, [swrUrl], 'Non-immutable static asset should revalidate in background');

    const bypassedRequests = [
        { url: 'https://topkapiunigoc.com/', method: 'GET' },
        { url: 'https://topkapiunigoc.com/yetkili/', method: 'GET' },
        { url: 'https://topkapiunigoc.com/basvuru/', method: 'GET' },
        { url: 'https://topkapiunigoc.com/basvurum/', method: 'GET' },
        { url: 'https://topkapiunigoc.com/api/health', method: 'GET' },
        { url: 'https://topkapiunigoc.com/index.html', method: 'GET' },
        { url: 'https://topkapiunigoc.com/assets/main.js', method: 'POST' },
        { url: 'https://cdn.example.com/assets/main.js', method: 'GET' }
    ];

    for (const req of bypassedRequests) {
        const result = await harness.dispatchFetch(req.url, { method: req.method });
        assert.equal(result.responded, false, `Expected SW to bypass ${req.method} ${req.url}`);
    }
});

test('office documents always come from the network and fall back to the cached copy only when offline', async () => {
    const documentUrl = 'https://topkapiunigoc.com/documents/iban_dilekcesi.pdf';
    let isOffline = false;
    const harness = createSwHarness({
        initialEntries: { [documentUrl]: createMockResponse({ body: 'old-form' }) },
        fetchImpl: async () => {
            if (isOffline) throw new TypeError('offline');
            return createMockResponse({ body: 'new-form' });
        }
    });

    const online = await harness.dispatchFetch(documentUrl);
    assert.equal(online.response.body, 'new-form', 'A replaced form must be visible on the first request');

    await new Promise((resolve) => setImmediate(resolve));
    isOffline = true;
    const offline = await harness.dispatchFetch(documentUrl);
    assert.equal(offline.response.body, 'new-form');
});

test('all 6 HTML entry pages use lightweight favicons instead of /icon.png and set header_logo dimensions', () => {
    const htmlPages = [
        'index.html',
        'basvuru/index.html',
        'basvurum/index.html',
        'basvuruya-devam-et/index.html',
        'yetkili/index.html',
        'yazdir/index.html'
    ];

    for (const page of htmlPages) {
        const html = readFileSync(join(ROOT_DIR, page), 'utf8');
        const dom = new JSDOM(html);
        const doc = dom.window.document;
        const iconLinks = [...doc.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')];

        assert.ok(iconLinks.length > 0, `${page} must declare icon link tags`);
        for (const link of iconLinks) {
            const href = link.getAttribute('href') || '';
            assert.equal(
                /^\/icon\.png(?:[?#].*)?$/i.test(href),
                false,
                `${page} must not use oversized /icon.png in <link rel="${link.getAttribute('rel')}"> (found ${href})`
            );
        }

        const hrefs = new Set(iconLinks.map((link) => link.getAttribute('href')));
        assert.equal(hrefs.has('/favicon.ico'), true, `${page} should include /favicon.ico`);
        assert.equal(hrefs.has('/favicon-48x48.png'), true, `${page} should include /favicon-48x48.png`);
        assert.equal(hrefs.has('/favicon-96x96.png'), true, `${page} should include /favicon-96x96.png`);
        assert.equal(hrefs.has('/apple-touch-icon.png'), true, `${page} should include /apple-touch-icon.png`);

        if (page === 'yetkili/index.html') {
            const logoImg = doc.querySelector('img[src="/header_logo.jpg"]');
            assert.ok(logoImg, 'yetkili/index.html must include header_logo.jpg img');
            assert.equal(logoImg.getAttribute('width'), '60');
            assert.equal(logoImg.getAttribute('height'), '60');
        }

        dom.window.close();
    }
});

test('header_logo.jpg is under 50 KB', () => {
    const logoPath = join(ROOT_DIR, 'header_logo.jpg');
    assert.equal(existsSync(logoPath), true, 'header_logo.jpg must exist');
    const sizeBytes = statSync(logoPath).size;
    assert.ok(sizeBytes > 0, 'header_logo.jpg must not be empty');
    assert.ok(
        sizeBytes < 50 * 1024,
        `Expected header_logo.jpg to be under 50 KB, got ${sizeBytes} bytes`
    );
});
