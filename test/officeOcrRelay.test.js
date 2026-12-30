import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readOfficeReaders, readOnOfficePc } from '../src/server/services/officeOcrReader.js';
import { connectPc, PC_1, PC_2, SECRET, SECRET_2, startRelay, until } from './simulations/office-ocr-helpers.mjs';

const BOTH = { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 };
const bytes = (text) => new TextEncoder().encode(text);

async function start(context, options) {
    const relay = await startRelay(options);
    context.after(() => relay.dispose());
    return relay;
}

test('the installed client and the live portal call work unchanged with only the first secret', { timeout: 60_000 }, async (context) => {
    const relay = await start(context);
    context.mock.method(console, 'log', () => {});
    assert.equal((await relay.open('t'.repeat(43))).status, 401);
    assert.equal((await relay.open(SECRET_2)).status, 401);
    assert.deepEqual(await relay.read(bytes('x')), { status: 'offline' });
    assert.deepEqual(await relay.status(), []);

    const pc = await connectPc(relay, SECRET);
    const pong = new Promise((resolve) => pc.webSocket.addEventListener('message', (event) => resolve(event.data), { once: true }));
    pc.webSocket.send('ping');
    assert.equal(await pong, 'pong');
    const page = new Uint8Array(2_000_000).fill(9);
    const result = await readOnOfficePc(page, { OFFICE_OCR_READ: 'only', OFFICE_OCR: { read: (value) => relay.read(value) } });
    assert.equal(result.responses[0].textAnnotations[0].description, ':2000000');
    const five = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((text) => relay.read(bytes(text))));
    assert.deepEqual(five.map(({ lines }) => lines[0][0]), [':a', ':b', ':c', ':d', ':e']);

    pc.close();
    await until(async () => (await relay.status())[0].state === 'offline');
    assert.deepEqual(await relay.read(page), { status: 'offline' });
});

test('two PCs read at the same time, a reconnect replaces only its own link and a lost page moves over', { timeout: 60_000 }, async (context) => {
    const relay = await start(context, { bindings: BOTH });
    const first = await connectPc(relay, SECRET, { name: 'one', hold: true });
    const reads = [relay.read(bytes('a'))];
    await until(() => first.pages.length === 1);
    // A forged name cannot take over another PC's place.
    const forged = await relay.open(SECRET_2, { 'X-Office-Pc': PC_1, 'X-Office-Key': 'x' });
    forged.webSocket.accept();
    const second = await connectPc(relay, SECRET_2, { name: 'two', hold: true });
    assert.deepEqual((await relay.status()).map(({ name, state }) => [name, state]), [[PC_1, 'reading'], [PC_2, 'ready']]);
    // The staff page reads the same list through its own checks.
    const readers = await readOfficeReaders({ OFFICE_OCR_READ: 'only', OFFICE_OCR: relay });
    assert.deepEqual(readers.map(({ name, state }) => [name, state]), [[PC_1, 'reading'], [PC_2, 'ready']]);
    reads.push(relay.read(bytes('b')));
    await until(() => second.pages.length === 1);
    assert.deepEqual((await relay.status()).map(({ state }) => state), ['reading', 'reading']);

    const again = await connectPc(relay, SECRET, { name: 'again', hold: true });
    await until(() => first.closed !== null);
    assert.equal(first.closed, 1012);
    assert.equal(second.closed, null);
    await until(() => again.pages.length === 1);
    second.release();
    assert.equal((await reads[1]).lines[0][0], 'two:b');

    again.release();
    assert.equal((await reads[0]).lines[0][0], 'again:a');

    const [left, right] = [relay.read(bytes('c')), relay.read(bytes('d'))];
    await until(() => again.pages.length === 2 && second.pages.length === 2);
    const lost = again.pages[1];
    again.close();
    await until(async () => (await relay.status())[0].state === 'offline');
    second.release();
    await until(() => second.pages.length === 3);
    assert.equal(second.pages[2], lost);
    second.release();
    assert.deepEqual((await Promise.all([left, right])).map(({ lines }) => lines[0][0]), ['two:c', 'two:d']);
    const status = await relay.status();
    assert.deepEqual(status.map(({ name, state }) => [name, state]), [[PC_1, 'offline'], [PC_2, 'ready']]);
    assert.ok(status.every((entry) => Object.keys(entry).join() === 'name,state,last_seen_at' && Date.parse(entry.last_seen_at) > Date.now() - 60_000));
});

test('the link keeps working after the real runtime hibernates it, also with a page still on the PC', { timeout: 60_000 }, async (context) => {
    const relay = await start(context, { bindings: BOTH, limits: { timeoutMs: 300 } });
    const pc = await connectPc(relay, SECRET, { name: 'one', hold: true });
    await relay.evict();
    assert.deepEqual((await relay.status()).map(({ name, state }) => [name, state]), [[PC_1, 'ready']]);
    assert.deepEqual(await relay.read(bytes('a')), { status: 'timeout' });
    await relay.evict();
    assert.equal((await relay.status())[0].state, 'reading');
    const release = pc.release;
    await relay.evict();
    release();
    await until(async () => (await relay.status())[0].state === 'ready');
    const next = relay.read(bytes('b'));
    await until(() => pc.release !== release);
    pc.release();
    assert.equal((await next).lines[0][0], 'one:b');
    // A restart that drops the connections leaves only the name and the last contact.
    await relay.evict('close');
    const [entry] = await relay.status();
    assert.deepEqual([entry.name, entry.state], [PC_1, 'offline']);
    assert.deepEqual(await relay.read(bytes('c')), { status: 'offline' });
});

/** The relay behind a caller that passes any method and arguments on, as the portal does through its binding. */
async function startRelayWithCaller(context) {
    const requireFromWrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
    const { Miniflare, convertV4MiniflareOptions } = requireFromWrangler('miniflare');
    const bundle = await requireFromWrangler('esbuild').build({ entryPoints: [fileURLToPath(new URL('../workers/office-ocr/index.js', import.meta.url))],
        bundle: true, write: false, format: 'esm', external: ['cloudflare:workers'] });
    const common = { modules: true, compatibilityDate: '2026-09-28' };
    const relay = new Miniflare(convertV4MiniflareOptions({ workers: [
        { ...common, name: 'portal', serviceBindings: { OFFICE_OCR: { name: 'goc-okuma', entrypoint: 'PortalEntrypoint' } },
            script: `export default { async fetch(request, { OFFICE_OCR }) {
                const { method, page, values } = await request.json();
                const result = await (method === 'read' ? OFFICE_OCR.read(new TextEncoder().encode(page), ...values) : OFFICE_OCR[method](...values));
                return Response.json(result ?? null);
            } };` },
        { ...common, name: 'goc-okuma', script: bundle.outputFiles[0].text, bindings: { OFFICE_OCR_SECRET: SECRET },
            routes: ['*/link'], durableObjects: { HUB: { className: 'OfficeOcrHub', useSQLite: true } } }
    ] }));
    context.after(() => relay.dispose());
    const call = async (body) => (await relay.dispatchFetch('http://portal.test/', { method: 'POST', body: JSON.stringify(body) })).json();
    return { read: (page, options) => call({ method: 'read', page, values: [options] }),
        estimate: (options) => call({ method: 'estimate', values: [options] }), cancel: (id) => call({ method: 'cancel', values: [id] }),
        open: (secret) => relay.dispatchFetch('http://relay.test/link', { headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}` } }) };
}

test('estimate and cancel work through the portal binding of the real runtime', { timeout: 60_000 }, async (context) => {
    const relay = await startRelayWithCaller(context);
    assert.deepEqual(await relay.estimate({ priority: 'other' }), { status: 'offline' });
    const pc = await connectPc(relay, SECRET, { name: 'one', hold: true });
    const [reading, queued, last] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const options = { priority: 'other', source: 'a'.repeat(64) };
    const reads = [relay.read('a', { ...options, id: reading })];
    await until(() => pc.pages.length === 1);
    // One PC has five places, three of them for one address.
    for (const id of [queued, last]) reads.push(relay.read('b', { ...options, id }));
    await until(async () => (await relay.estimate(options)).status === 'busy');
    const { status, pageMs, waitMs } = await relay.estimate({ priority: 'other' });
    assert.deepEqual([status, pageMs], ['ok', 9_000]);
    assert.ok(waitMs > 18_000 && waitMs <= 27_000);

    for (const id of [queued, last, reading, crypto.randomUUID()]) assert.equal(await relay.cancel(id), null);
    assert.deepEqual(await Promise.all(reads), Array(3).fill({ status: 'cancelled' }));
    const next = relay.read('c', {});
    pc.release();
    await until(() => pc.pages.length === 2);
    assert.deepEqual(pc.pages, ['a', 'c']);
    pc.release();
    assert.equal((await next).lines[0][0], 'one:c');
});
