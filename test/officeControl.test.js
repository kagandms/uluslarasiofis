import assert from 'node:assert/strict';
import test from 'node:test';
import { CONTROL_LIMITS, OfficeControl } from '../workers/office-ocr/office-control.js';
import { readControlReport } from '../src/shared/officeControl.js';
import { connectPc, createClock, createSocket, PC_1, PC_2, PC_KEYS, SECRET, SECRET_2, startRelay, until } from './simulations/office-ocr-helpers.mjs';

const REPORT = { services: { scanner: { state: 'running', reason: null, last_at: '2026-12-28T10:00:00Z', today: 3 }, reader: { state: 'off' } },
    program: 'e85299b', program_at: '2026-12-28T09:00:00Z', update: 'available', print_program: 'same' };

function createControl() {
    const clock = createClock();
    const sockets = [];
    const stored = new Map();
    const context = { getWebSockets: () => [...sockets], acceptWebSocket: (socket) => sockets.push(socket),
        getWebSocketAutoResponseTimestamp: (socket) => socket.seenAt ?? null,
        storage: { kv: { get: (key) => stored.get(key), put: (key, value) => stored.set(key, value) } } };
    const control = new OfficeControl(context, { now: () => clock.time, setTimer: (run, ms) => clock.set(run, ms), clearTimer: (id) => clock.clear(id) });
    control.usePcs(new Map(Object.entries(PC_KEYS)));
    const connect = (name = PC_1) => {
        const socket = createSocket();
        control.connect(socket, { name, key: PC_KEYS[name] });
        return socket;
    };
    const say = (socket, value) => control.receive(socket, JSON.stringify(value));
    return { clock, control, connect, say, stored, last: (socket) => JSON.parse(socket.sent.at(-1)) };
}

test('only the fixed commands are sent, and only the PC\'s own answer ends one', async () => {
    const { clock, control, connect, say, last } = createControl();
    const socket = connect();
    const other = connect(PC_2);
    assert.deepEqual(last(socket), { type: 'hello', now: clock.time });
    for (const [service, action] of [['scanner', 'restart'], ['cmd', 'start'], ['constructor', 'start'], [undefined, 'stop'], [['scanner'], 'stop']]) {
        assert.deepEqual(await control.command(PC_1, service, action), { status: 'failed' });
    }
    assert.equal(socket.sent.length, 1);

    const result = control.command(PC_1, 'scanner', 'stop');
    const command = last(socket);
    assert.deepEqual(Object.keys(command), ['type', 'id', 'service', 'action', 'issued_at', 'expires_at']);
    assert.equal(command.expires_at - clock.time, CONTROL_LIMITS.commandMs);
    assert.deepEqual(await control.command(PC_1, 'reader', 'stop'), { status: 'busy' });
    say(other, { type: 'result', id: command.id, outcome: 'done' });
    say(socket, { type: 'result', id: 'old', outcome: 'done' });
    say(socket, { type: 'result', id: command.id, outcome: 'great' });
    say(socket, { type: 'result', id: command.id, outcome: 'failed', report: REPORT });
    assert.deepEqual(await result, { status: 'failed' });
    assert.equal(control.status()[0].report.program, 'e85299b');
    assert.equal(clock.timers.size, 0);
});

test('a silent, lost or unreachable PC never counts as success and no command waits for it', async () => {
    const { clock, control, connect, last } = createControl();
    assert.deepEqual(await control.command(PC_1, 'scanner', 'stop'), { status: 'offline' });
    assert.deepEqual(await control.command('okul-pc-runner-9', 'scanner', 'stop'), { status: 'offline' });
    const socket = connect();
    assert.equal(last(socket).type, 'hello');

    const silent = control.command(PC_1, 'scanner', 'stop');
    await clock.advance(CONTROL_LIMITS.answerMs);
    assert.deepEqual(await silent, { status: 'unknown' });
    // It has been quiet for longer than an idle PC may be.
    assert.deepEqual(await control.command(PC_1, 'scanner', 'stop'), { status: 'offline' });
    assert.equal(control.status()[0].connected, false);

    socket.seenAt = new Date(clock.time);
    const lost = control.command(PC_1, 'scanner', 'stop');
    control.disconnect(socket);
    assert.deepEqual(await lost, { status: 'unknown' });
    const again = connect();
    assert.equal(again.sent.length, 1);

    control.usePcs(new Map([[PC_2, PC_KEYS[PC_2]]]));
    assert.equal(again.closed, 1012);
    assert.deepEqual(control.status(), []);
});

test('a report keeps only the fixed fields', () => {
    const { control, connect, say, stored } = createControl();
    const socket = connect();
    say(socket, { type: 'report', report: { ...REPORT, user: 'x', path: 'C:\\x', program: 'C:\\x', print_program: 'x',
        services: { ...REPORT.services, other: { state: 'running' }, printer: { state: 'problem', reason: 'free text', last_at: 'yesterday', today: -1, log: 'x' } } } });
    assert.deepEqual(control.status()[0].report, { services: {
        scanner: REPORT.services.scanner, reader: { state: 'off', reason: null, last_at: null, today: null },
        printer: { state: 'problem', reason: null, last_at: null, today: null } },
    program: null, program_at: REPORT.program_at, update: 'available', print_program: null });
    for (const value of [null, 1, 'x', {}, { services: null }, { services: { scanner: { state: 'x' } } }]) assert.equal(readControlReport(value), null);
    control.receive(socket, 'x'.repeat(5000));
    control.receive(socket, new ArrayBuffer(2));
    assert.deepEqual([...stored.keys()].sort(), [`report:${PC_1}`, `seen:${PC_1}`]);
});

test('in the real relay a control link never touches the same PC\'s reading link', { timeout: 60_000 }, async (context) => {
    const relay = await startRelay({ bindings: { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 } });
    context.after(() => relay.dispose());
    assert.equal((await relay.openControl('t'.repeat(43))).status, 401);
    assert.deepEqual(await relay.controls(), []);

    const reader = await connectPc(relay, SECRET, { name: 'one', hold: true });
    const read = relay.read(new TextEncoder().encode('a'));
    await until(() => reader.pages.length === 1);
    const open = async () => {
        const { webSocket } = await relay.openControl(SECRET, { 'X-Office-Pc': PC_2 });
        const messages = [];
        webSocket.addEventListener('message', ({ data }) => messages.push(data === 'pong' ? data : JSON.parse(data)));
        webSocket.accept();
        await until(() => messages.length === 1);
        return { webSocket, messages };
    };
    await open();
    // A second control link replaces the first one; the page being read stays where it is.
    const { webSocket, messages } = await open();
    assert.equal(reader.closed, null);
    const answer = relay.command(PC_1, 'printer', 'start');
    const command = await until(() => messages.find(({ type }) => type === 'command'));
    webSocket.send(JSON.stringify({ type: 'result', id: command.id, outcome: 'done', report: REPORT }));
    assert.deepEqual(await answer, { status: 'done' });
    webSocket.send('ping');
    await until(() => messages.includes('pong'));
    const [entry, ...others] = await relay.controls();
    assert.deepEqual([entry.name, entry.connected, entry.report.services.scanner.state, others.length], [PC_1, true, 'running', 0]);

    webSocket.close(1000, 'done');
    await until(async () => (await relay.controls())[0].connected === false);
    assert.deepEqual(await relay.command(PC_1, 'printer', 'start'), { status: 'offline' });
    assert.equal(reader.closed, null);
    assert.deepEqual((await relay.status()).map(({ name, state }) => [name, state]), [[PC_1, 'reading']]);
    reader.release();
    assert.equal((await read).lines[0][0], 'one:a');
});
