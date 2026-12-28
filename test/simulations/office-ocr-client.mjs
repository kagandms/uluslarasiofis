/**
 * Runs the unmodified installed client (scripts/scanner/ocr_link.py) with a fake reader against the relay in the local Worker runtime.
 *
 *     node test/simulations/office-ocr-client.mjs /path/to/venv/bin/python     (the venv needs `websockets`, see requirements-ocr.txt)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PC_1, PC_2, SECRET, SECRET_2, startRelay, until } from './office-ocr-helpers.mjs';

const CLIENT = `
import logging, sys, time
sys.path.insert(0, sys.argv[1])
import ocr_link
logging.basicConfig(level=logging.INFO, format='%(message)s')
def read_lines(page):
    time.sleep(0.3)
    if page == b'bad': raise ValueError('unreadable')
    return [[f'{sys.argv[4]}:{len(page)}:{page[:4].decode()}', 0, 0, 9, 9]], 0
ocr_link.run(sys.argv[2], sys.argv[3], read_lines)
`;
const scanner = fileURLToPath(new URL('../../scripts/scanner', import.meta.url));
const bytes = (text) => new TextEncoder().encode(text);
const relay = await startRelay({ bindings: { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 }, port: 0 });
const { port } = await relay.ready;
const logs = {};
const running = [];
const startClient = (secret, label) => {
    const client = spawn(process.argv[2] ?? 'python3', ['-B', '-c', CLIENT, scanner, `ws://127.0.0.1:${port}/link`, secret, label]);
    logs[label] = '';
    for (const stream of [client.stdout, client.stderr]) stream.on('data', (data) => { logs[label] += data; });
    running.push(client);
    return client;
};
const states = async () => Object.fromEntries((await relay.status()).map(({ name, state }) => [name, state]));
const step = (text) => console.log(`ok  ${text}`);
try {
    const first = startClient(SECRET, 'one');
    await until(async () => (await states())[PC_1] === 'ready');
    assert.deepEqual((await Promise.all(['a', 'b', 'c'].map((text) => relay.read(bytes(text))))).map(({ lines }) => lines[0][0]), ['one:1:a', 'one:1:b', 'one:1:c']);
    assert.equal((await relay.read(new Uint8Array(14_000_000).fill(65))).lines[0][0], 'one:14000000:AAAA');
    assert.deepEqual(await relay.read(bytes('bad')), { status: 'failed' });
    step('one PC: three pages in turn, a 14 MB page, an unreadable page');

    startClient(SECRET_2, 'two');
    await until(async () => (await states())[PC_2] === 'ready');
    const shared = await Promise.all(['a', 'b', 'c', 'd'].map((text) => relay.read(bytes(text))));
    assert.deepEqual(shared.map(({ lines }) => lines[0][0].slice(4)), ['1:a', '1:b', '1:c', '1:d']);
    assert.equal(new Set(shared.map(({ lines }) => lines[0][0].slice(0, 3))).size, 2);
    step('two PCs share four pages');

    const pair = [relay.read(bytes('e')), relay.read(bytes('f'))];
    await until(async () => Object.values(await states()).every((state) => state === 'reading'));
    first.kill('SIGKILL');
    assert.deepEqual((await Promise.all(pair)).map(({ lines }) => lines[0][0]), ['two:1:e', 'two:1:f']);
    step('one PC killed while reading: the other finished its page');

    await relay.evict();
    assert.equal((await relay.read(bytes('g'))).lines[0][0], 'two:1:g');
    step('still connected after hibernation');

    await relay.evict('close');
    await until(async () => (await states())[PC_2] === 'ready', 15_000);
    assert.equal((await relay.read(bytes('h'))).lines[0][0], 'two:1:h');
    step('reconnected by itself after the relay restarted');

    startClient('t'.repeat(43), 'wrong');
    await until(() => logs.wrong.includes('auth_rejected'));
    step('a wrong secret is refused');
} finally {
    for (const client of running) client.kill('SIGKILL');
    await relay.dispose();
    console.log(Object.entries(logs).map(([label, text]) => `--- ${label}\n${text.trim()}`).join('\n'));
}
