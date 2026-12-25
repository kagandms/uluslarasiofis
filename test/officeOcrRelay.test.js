import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readOnOfficePc } from '../src/server/services/officeOcrReader.js';

// Both come with the pinned Wrangler; resolve them from there so no new dependency is needed.
const requireFromWrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions } = requireFromWrangler('miniflare');
const { build } = requireFromWrangler('esbuild');
const SECRET = 's'.repeat(43);
const CALLER = 'export default { async fetch(request, env) { return Response.json(await env.OFFICE_OCR.read(new Uint8Array(await request.arrayBuffer()))); } };';

async function startRelay() {
    const bundle = await build({ entryPoints: [fileURLToPath(new URL('../workers/office-ocr/index.js', import.meta.url))],
        bundle: true, write: false, format: 'esm', external: ['cloudflare:workers'] });
    const common = { modules: true, compatibilityDate: '2026-09-28' };
    return new Miniflare(convertV4MiniflareOptions({ workers: [
        { ...common, name: 'portal', script: CALLER, serviceBindings: { OFFICE_OCR: { name: 'goc-okuma', entrypoint: 'PortalEntrypoint' } } },
        { ...common, name: 'goc-okuma', script: bundle.outputFiles[0].text, bindings: { OFFICE_OCR_SECRET: SECRET },
            routes: ['*/link'], durableObjects: { HUB: { className: 'OfficeOcrHub', useSQLite: true } } }
    ] }));
}

test('a page travels from the portal to the office PC and back through the real Worker runtime', { timeout: 60_000 }, async (context) => {
    const relay = await startRelay();
    context.after(() => relay.dispose());
    context.mock.method(console, 'log', () => {});
    const open = (secret) => relay.dispatchFetch('http://relay.test/link', {
        headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}` } });
    const read = async (bytes) => (await relay.dispatchFetch('http://portal.test/', { method: 'POST', body: bytes })).json();

    assert.equal((await open('t'.repeat(43))).status, 401);
    assert.deepEqual(await read(new Uint8Array([7])), { status: 'offline' });

    const { webSocket } = await open(SECRET);
    webSocket.accept();
    const pong = new Promise((resolve) => webSocket.addEventListener('message', (event) => resolve(event.data), { once: true }));
    webSocket.send('ping');
    assert.equal(await pong, 'pong');

    const page = new Uint8Array(2_000_000).fill(9);
    webSocket.addEventListener('message', async (event) => {
        const frame = new Uint8Array(event.data instanceof Blob ? await event.data.arrayBuffer() : event.data);
        webSocket.send(JSON.stringify({ id: new TextDecoder().decode(frame.subarray(0, 36)), ok: true, lines: [[`B${frame.length - 36}`, 0, 0, 9, 9]] }));
    });
    const result = await readOnOfficePc(page, { OFFICE_OCR_READ: 'first', OFFICE_OCR: { read } });
    assert.equal(result.responses[0].textAnnotations[0].description, 'B2000000');

    webSocket.close(1000, 'done');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(await read(page), { status: 'offline' });
});
