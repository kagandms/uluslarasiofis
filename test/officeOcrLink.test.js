import assert from 'node:assert/strict';
import test from 'node:test';
import { isLinkAuthorized, MAX_WAITING_PAGES, OfficeLink, STALE_LINK_MS } from '../workers/office-ocr/office-link.js';
import { readOnOfficePc, toTextAnnotations } from '../src/server/services/officeOcrReader.js';

const SECRET = 's'.repeat(43);
const PAGE = new Uint8Array([1, 2, 3]);

function createSocket() {
    return { readyState: 1, sent: [], closed: null, send(frame) { this.sent.push(frame); },
        close(code) { this.readyState = 3; this.closed = code; },
        serializeAttachment(value) { this.attachment = value; }, deserializeAttachment() { return this.attachment; } };
}

function createLink(options = {}) {
    const sockets = [];
    const clock = { time: 1_000_000 };
    const context = { getWebSockets: () => sockets.filter((socket) => socket.readyState === 1),
        acceptWebSocket: (socket) => sockets.push(socket), getWebSocketAutoResponseTimestamp: (socket) => socket.seenAt ?? null };
    return { clock, link: new OfficeLink(context, { now: () => clock.time, ...options }) };
}

const readId = (frame) => new TextDecoder().decode(frame.subarray(0, 36));

test('only the exact office secret may open the link', async () => {
    const request = (value) => new Request('https://link.test/link', { headers: value ? { Authorization: value } : {} });
    assert.equal(await isLinkAuthorized(request(`Bearer ${SECRET}`), SECRET), true);
    for (const value of [null, 'Bearer ', `Bearer ${'t'.repeat(43)}`, `Bearer ${SECRET}x`]) {
        assert.equal(await isLinkAuthorized(request(value), SECRET), false);
    }
    assert.equal(await isLinkAuthorized(request('Bearer '), undefined), false);
});

test('pages and answers are matched by id even when answers arrive out of order', async () => {
    const { link } = createLink();
    const socket = createSocket();
    link.connect(socket);
    const reads = [link.read(PAGE), link.read(PAGE)];
    const [first, second] = socket.sent.map(readId);
    assert.deepEqual([...socket.sent[0].subarray(36)], [...PAGE]);
    link.receive(socket, 'pong');
    link.receive(createSocket(), JSON.stringify({ id: first, ok: true, lines: [['forged', 0, 0, 1, 1]] }));
    link.receive(socket, JSON.stringify({ id: second, ok: true, lines: [['two', 0, 0, 1, 1]] }));
    link.receive(socket, JSON.stringify({ id: first, ok: false }));
    assert.deepEqual(await Promise.all(reads), [{ status: 'failed' }, { status: 'ok', lines: [['two', 0, 0, 1, 1]] }]);
});

test('an absent, silent, lost, slow or crowded PC answers with a status instead of hanging', async () => {
    const { link, clock } = createLink({ timeoutMs: 20 });
    assert.deepEqual(await link.read(PAGE), { status: 'offline' });
    const old = createSocket();
    link.connect(old);
    const interrupted = link.read(PAGE);
    const current = createSocket();
    link.connect(current);
    assert.deepEqual(await interrupted, { status: 'offline' });
    assert.equal(old.closed, 1012);
    const crowded = Array.from({ length: MAX_WAITING_PAGES }, () => link.read(PAGE));
    assert.deepEqual(await link.read(PAGE), { status: 'busy' });
    assert.deepEqual(await Promise.all(crowded), crowded.map(() => ({ status: 'timeout' })));
    assert.deepEqual(await link.read(PAGE), { status: 'busy' });
    for (const frame of current.sent) link.receive(current, JSON.stringify({ id: readId(frame), ok: false }));
    clock.time += STALE_LINK_MS;
    assert.deepEqual(await link.read(PAGE), { status: 'offline' });
    current.seenAt = new Date(clock.time - 1000);
    const alive = link.read(PAGE);
    link.disconnect(current);
    assert.deepEqual(await alive, { status: 'offline' });
});

test('lines become proportional word boxes in the layout the parsers use', () => {
    const [full, ...words] = toTextAnnotations([['Adı  ŞULE', 100, 10, 190, 30], ['X1', 0, 40, 20, 60]]).responses[0].textAnnotations;
    assert.equal(full.description, 'Adı  ŞULE\nX1');
    assert.deepEqual(words.map((word) => [word.description, word.boundingPoly.vertices[0].x, word.boundingPoly.vertices[2].x]),
        [['Adı', 100, 130], ['ŞULE', 150, 190], ['X1', 0, 20]]);
});

test('the portal treats every unusable office answer as no answer', async (context) => {
    const logs = [];
    context.mock.method(console, 'log', (line) => logs.push(line));
    const run = (read, mode = 'first') => readOnOfficePc(PAGE, { OFFICE_OCR_READ: mode, OFFICE_OCR: { read } }, { limitMs: 20 });
    const ok = async () => ({ status: 'ok', lines: [['GİZLİ', 0, 0, 10, 10]] });
    assert.equal(await run(ok, 'off'), null);
    assert.equal(await readOnOfficePc(PAGE, { OFFICE_OCR_READ: 'first' }), null);
    assert.equal(logs.length, 0);
    assert.ok(await run(ok));
    assert.deepEqual(await run(async () => ({ status: 'ok', lines: [] }), 'only'), { responses: [{ textAnnotations: [] }] });
    assert.equal(await run(async () => ({ status: 'ok', lines: null }), 'only'), null);
    for (const read of [async () => ({ status: 'offline' }), async () => { throw new Error('GİZLİ'); }, () => new Promise(() => {}),
        async () => ({ status: 'ok', lines: [] }), async () => ({ status: 'ok', lines: [['x', 'a', 0, 0, 0]] }), async () => null]) {
        assert.equal(await run(read), null);
    }
    assert.ok(logs.every((line) => !line.includes('GİZLİ')));
});
