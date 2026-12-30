import assert from 'node:assert/strict';
import test from 'node:test';
import { connectPc, PC_1, PC_2, SECRET, SECRET_2, startRelay, until } from './simulations/office-ocr-helpers.mjs';

const BINDINGS = { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 };

/** Behaves like office_agent.py: reports once and answers each command when `onCommand` is done. */
async function connectListener(relay, secret, onCommand = () => {}) {
    const response = await relay.openControl(secret);
    assert.equal(response.status, 101);
    const { webSocket } = response;
    webSocket.addEventListener('message', async (event) => {
        const message = typeof event.data === 'string' && event.data.startsWith('{') ? JSON.parse(event.data) : null;
        if (message?.type !== 'command') return;
        await onCommand(message);
        webSocket.send(JSON.stringify({ type: 'result', id: message.id, outcome: 'done' }));
    });
    webSocket.accept();
    return webSocket;
}

test('managing the PCs and reading student forms work side by side on two PCs', { timeout: 60_000 }, async (context) => {
    const relay = await startRelay({ bindings: BINDINGS });
    context.after(() => relay.dispose());
    const first = await connectPc(relay, SECRET, { name: 'one', hold: true });
    const second = await connectPc(relay, SECRET_2, { name: 'two', hold: true });
    // Closing the reader on the first PC ends its reading link, as on the real PC.
    await connectListener(relay, SECRET, ({ service, action }) => { if (service === 'reader' && action === 'stop') first.close(); });
    await connectListener(relay, SECRET_2);
    await until(async () => (await relay.controls()).length === 2);

    const pages = [relay.read('form-a', 'other'), relay.read('form-b', 'other')];
    await until(() => first.release && second.release);
    // Waiting student page first, staff page after it: staff still goes first.
    const waitingStudent = relay.read('form-c', 'other');
    await until(async () => (await relay.status()).every(({ state }) => state === 'reading'));
    const staff = relay.read('staff');

    // A command that does not concern reading leaves every page alone.
    assert.deepEqual(await relay.command(PC_1, 'scanner', 'stop'), { status: 'done' });
    assert.equal(first.closed, null);
    assert.equal(second.closed, null);

    // Closing the reader on one PC hands its page to the other; nothing is lost.
    assert.deepEqual(await relay.command(PC_1, 'reader', 'stop'), { status: 'done' });
    const results = Promise.all([...pages, waitingStudent, staff]);
    const seen = new Set();
    let isDone = false;
    void results.then(() => { isDone = true; });
    await until(() => {
        if (second.release && !seen.has(second.release)) { seen.add(second.release); second.release(); }
        return isDone;
    });
    assert.ok((await results).every(({ status }) => status === 'ok'));
    assert.ok(second.pages.indexOf('staff') < second.pages.indexOf('form-c'), second.pages.join());
    assert.deepEqual((await relay.status()).map(({ name, state }) => [name, state]), [[PC_1, 'offline'], [PC_2, 'ready']]);
    assert.ok((await relay.controls()).every(({ connected }) => connected));

    // With both readers closed the student gets a clear answer at once, while management stays reachable.
    second.close();
    await until(async () => (await relay.status()).every(({ state }) => state === 'offline'));
    assert.deepEqual(await relay.read('form-d', 'other'), { status: 'offline' });
    assert.deepEqual(await relay.command(PC_2, 'reader', 'start'), { status: 'done' });
});
