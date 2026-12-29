// Shared by the office reading tests and simulations: a virtual clock, fake sockets, and the relay in the local Worker runtime.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { OfficeLink } from '../../workers/office-ocr/office-link.js';

export const [SECRET, SECRET_2] = ['s'.repeat(43), 'z'.repeat(43)];
export const [PC_1, PC_2] = ['okul-pc-runner-1', 'okul-pc-runner-2'];
export const PC_KEYS = { [PC_1]: 'key-1', [PC_2]: 'key-2' };
export const readId = (frame) => new TextDecoder().decode(frame.subarray(0, 36));

/** Runs timers in order without real waiting. */
export function createClock(time = 1_000_000) {
    const timers = new Map();
    let last = 0;
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return {
        time, timers,
        set(run, ms) { timers.set(last += 1, { at: this.time + ms, run }); return last; },
        clear(id) { timers.delete(id); },
        async advance(ms) {
            const end = this.time + ms;
            await settle();
            for (;;) {
                const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] ?? [];
                if (!timer || timer.at > end) break;
                timers.delete(id);
                this.time = timer.at;
                timer.run();
                await settle();
            }
            this.time = end;
        }
    };
}

export function createSocket() {
    return { readyState: 1, sent: [], closed: null, onSend: null,
        send(frame) { if (this.readyState !== 1) throw new Error('closed'); this.sent.push(frame); this.onSend?.(frame); },
        close(code) { this.readyState = 3; this.closed ??= code; },
        serializeAttachment(value) { this.attachment = structuredClone(value); },
        deserializeAttachment() { return structuredClone(this.attachment ?? null); } };
}

/** The real queue over fake sockets. `wake()` builds it again from the attachments alone, as after hibernation. */
export function createOffice(limits = {}) {
    const clock = createClock();
    const sockets = [];
    const stored = new Map();
    // Like the runtime, the list may still hold a socket that is closing.
    const context = { getWebSockets: () => [...sockets], acceptWebSocket: (socket) => sockets.push(socket),
        getWebSocketAutoResponseTimestamp: (socket) => socket.seenAt ?? null,
        storage: { kv: { get: (key) => stored.get(key), put: (key, value) => stored.set(key, value) } } };
    const office = { clock, sockets, stored,
        wake(keys = PC_KEYS) {
            clock.timers.clear();
            office.link = new OfficeLink(context, { now: () => clock.time, setTimer: (run, ms) => clock.set(run, ms), clearTimer: (id) => clock.clear(id), ...limits });
            office.link.usePcs(new Map(Object.entries(keys)));
        },
        connect(name = PC_1) {
            const socket = createSocket();
            office.link.connect(socket, { name, key: PC_KEYS[name] });
            return socket;
        },
        answer(socket, frame = socket.sent.at(-1), text = 'ok') {
            office.link.receive(socket, JSON.stringify({ id: readId(frame), ok: true, lines: [[text, 0, 0, 1, 1]] }));
        } };
    office.wake();
    return office;
}

// Both come with the pinned Wrangler; resolve them from there so no new dependency is needed.
const requireFromWrangler = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const CALLER = `export default { async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/status') return Response.json(await env.OFFICE_OCR.status());
    if (url.pathname === '/controls') return Response.json(await env.OFFICE_OCR.controls());
    if (url.pathname === '/command') return Response.json(await env.OFFICE_OCR.command(...await request.json()));
    const page = new Uint8Array(await request.arrayBuffer());
    // Without a priority this is exactly the call of the portal that is live today.
    const priority = url.searchParams.get('priority');
    return Response.json(await (priority ? env.OFFICE_OCR.read(page, { priority }) : env.OFFICE_OCR.read(page)));
} };`;

/** Starts the real relay in workerd. `limits` replaces time limits for a scaled run; the production entry has no such switch. */
export async function startRelay({ bindings = { OFFICE_OCR_SECRET: SECRET }, limits, port } = {}) {
    const { Miniflare, convertV4MiniflareOptions } = requireFromWrangler('miniflare');
    const { build } = requireFromWrangler('esbuild');
    const entry = fileURLToPath(new URL('../../workers/office-ocr/index.js', import.meta.url));
    const scaled = `import { OfficeOcrHub as Hub } from ${JSON.stringify(entry)};
        export { default, PortalEntrypoint } from ${JSON.stringify(entry)};
        export class OfficeOcrHub extends Hub { constructor(...values) { super(...values); Object.assign(this.link.limits, ${JSON.stringify(limits)}); } }`;
    const bundle = await build({ ...(limits ? { stdin: { contents: scaled, resolveDir: '/' } } : { entryPoints: [entry] }),
        bundle: true, write: false, format: 'esm', external: ['cloudflare:workers'] });
    const common = { modules: true, compatibilityDate: '2026-09-28' };
    const relay = new Miniflare(convertV4MiniflareOptions({ ...(port === undefined ? {} : { host: '127.0.0.1', port }), workers: [
        { ...common, name: 'portal', script: CALLER, serviceBindings: { OFFICE_OCR: { name: 'goc-okuma', entrypoint: 'PortalEntrypoint' } } },
        { ...common, name: 'goc-okuma', script: bundle.outputFiles[0].text, bindings,
            routes: ['*/link', '*/control'], durableObjects: { HUB: { className: 'OfficeOcrHub', useSQLite: true } } }
    ] }));
    return Object.assign(relay, {
        open: (secret, headers = {}) => relay.dispatchFetch('http://relay.test/link', {
            headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}`, ...headers } }),
        read: async (body, priority) => (await relay.dispatchFetch(`http://portal.test/${priority ? `?priority=${priority}` : ''}`, { method: 'POST', body })).json(),
        status: async () => (await relay.dispatchFetch('http://portal.test/status')).json(),
        openControl: (secret, headers = {}) => relay.dispatchFetch('http://relay.test/control', {
            headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}`, ...headers } }),
        controls: async () => (await relay.dispatchFetch('http://portal.test/controls')).json(),
        command: async (...values) => (await relay.dispatchFetch('http://portal.test/command', { method: 'POST', body: JSON.stringify(values) })).json(),
        evict: (webSockets = 'hibernate') => relay.unsafeEvictDurableObject('goc-okuma', 'OfficeOcrHub', { name: 'office-pc', webSockets })
    });
}

/** Behaves like the installed ocr_link.py: keep-alives only while idle, one page after another, an answer for each page. */
export async function connectPc(relay, secret, { readMs = 0, name = '', hold = false } = {}) {
    const response = await relay.open(secret);
    if (!response.webSocket) throw new Error(`refused ${response.status}`);
    const { webSocket } = response;
    const pc = { webSocket, pages: [], closed: null, release: null, close: () => webSocket.close(1000, 'done') };
    let work = Promise.resolve();
    webSocket.addEventListener('close', (event) => { pc.closed = event.code; });
    webSocket.addEventListener('message', (event) => {
        if (typeof event.data === 'string') return;
        work = work.then(async () => {
            const frame = new Uint8Array(event.data instanceof Blob ? await event.data.arrayBuffer() : event.data);
            const page = frame.subarray(36);
            pc.pages.push(page.length > 8 ? page.length : new TextDecoder().decode(page));
            if (hold) await new Promise((resolve) => { pc.release = resolve; });
            else if (readMs) await new Promise((resolve) => setTimeout(resolve, readMs));
            if (pc.closed === null && webSocket.readyState === 1) {
                webSocket.send(JSON.stringify({ id: readId(frame), ok: true, lines: [[`${name}:${pc.pages.at(-1)}`, 0, 0, 9, 9]] }));
                webSocket.send('ping');
            }
        });
    });
    webSocket.accept();
    webSocket.send('ping');
    return pc;
}

/** @param {() => unknown} check Repeated until it returns a truthy value. */
export async function until(check, ms = 10_000) {
    const end = Date.now() + ms;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) throw new Error('condition not reached');
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
}
