import assert from 'node:assert/strict';
import test from 'node:test';
import { identifyPc, listOfficePcs, LIMITS } from '../workers/office-ocr/office-link.js';
import { readOnOfficePc, toTextAnnotations } from '../src/server/services/officeOcrReader.js';
import { createOffice, createSocket, PC_1, PC_2, readId, SECRET, SECRET_2 } from './simulations/office-ocr-helpers.mjs';

const PAGE = new Uint8Array([1, 2, 3]);

test('the secret alone decides which PC may open the link', async () => {
    const request = (value) => new Request('https://link.test/link', { headers: value ? { Authorization: value } : {} });
    const both = { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 };
    const name = async (value, environment = both) => (await identifyPc(request(value), environment))?.name ?? null;
    assert.equal(await name(`Bearer ${SECRET}`), PC_1);
    assert.equal(await name(`Bearer ${SECRET_2}`), PC_2);
    for (const value of [null, 'Bearer ', `Bearer ${'t'.repeat(43)}`, `Bearer ${SECRET}x`]) assert.equal(await name(value), null);
    // A missing or malformed secret switches off that PC only.
    assert.equal(await name(`Bearer ${SECRET_2}`, { OFFICE_OCR_SECRET: SECRET }), null);
    assert.equal(await name('Bearer short', { ...both, OFFICE_OCR_SECRET: 'short' }), null);
    assert.equal(await name(`Bearer ${SECRET_2}`, { ...both, OFFICE_OCR_SECRET: 'short' }), PC_2);
    assert.equal(await name('Bearer undefined', {}), null);
    // The same value in two slots names the first PC only.
    const same = { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET };
    assert.deepEqual([...(await listOfficePcs(same)).keys()], [PC_1]);
    assert.equal(await name(`Bearer ${SECRET}`, same), PC_1);
});

test('a PC gets one page at a time and only its own answer counts', async () => {
    const { link, connect } = createOffice();
    const socket = connect();
    const reads = [link.read(PAGE), link.read(PAGE)];
    assert.equal(socket.sent.length, 1);
    const first = readId(socket.sent[0]);
    assert.deepEqual([...socket.sent[0].subarray(36)], [...PAGE]);
    link.receive(socket, 'pong');
    link.receive(createSocket(), JSON.stringify({ id: first, ok: true, lines: [['forged', 0, 0, 1, 1]] }));
    link.receive(socket, JSON.stringify({ id: 'other', ok: true, lines: [] }));
    assert.equal(socket.sent.length, 1);
    link.receive(socket, JSON.stringify({ id: first, ok: false }));
    link.receive(socket, JSON.stringify({ id: readId(socket.sent[1]), ok: true, lines: [['two', 0, 0, 1, 1]] }));
    assert.deepEqual(await Promise.all(reads), [{ status: 'failed' }, { status: 'ok', lines: [['two', 0, 0, 1, 1]] }]);
});

test('an absent, silent, lost, slow or crowded PC answers with a status instead of hanging', async () => {
    const { link, clock, connect, answer } = createOffice();
    assert.deepEqual(await link.read(PAGE), { status: 'offline' });
    assert.deepEqual(await link.read(new Uint8Array()), { status: 'failed' });
    const socket = connect();
    const crowded = Array.from({ length: 5 }, () => link.read(PAGE));
    assert.deepEqual(await link.read(PAGE), { status: 'busy' });
    await clock.advance(LIMITS.timeoutMs);
    assert.deepEqual(await Promise.all(crowded), crowded.map(() => ({ status: 'timeout' })));
    assert.equal(socket.sent.length, 1);
    answer(socket);
    await clock.advance(LIMITS.staleMs);
    assert.deepEqual(await link.read(PAGE), { status: 'offline' });
    socket.seenAt = new Date(clock.time - 1000);
    const alive = [link.read(PAGE), link.read(PAGE)];
    link.disconnect(socket);
    assert.deepEqual(await Promise.all(alive), [{ status: 'offline' }, { status: 'offline' }]);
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
    const run = (read, mode = 'only') => readOnOfficePc(PAGE, { OFFICE_OCR_READ: mode, OFFICE_OCR: { read } }, { limitMs: 20 });
    const ok = async () => ({ status: 'ok', lines: [['GİZLİ', 0, 0, 10, 10]] });
    assert.equal(await run(ok, 'off'), null);
    assert.equal(await readOnOfficePc(PAGE, { OFFICE_OCR_READ: 'only' }), null);
    assert.equal(logs.length, 0);
    assert.ok(await run(ok));
    assert.deepEqual(await run(async () => ({ status: 'ok', lines: [] })), { responses: [{ textAnnotations: [] }] });
    assert.equal(await run(async () => ({ status: 'ok', lines: null })), null);
    for (const read of [async () => ({ status: 'offline' }), async () => { throw new Error('GİZLİ'); }, () => new Promise(() => {}),
        async () => ({ status: 'ok', lines: [['x', 'a', 0, 0, 0]] }), async () => null]) {
        assert.equal(await run(read), null);
    }
    assert.ok(logs.every((line) => !line.includes('GİZLİ')));
});
