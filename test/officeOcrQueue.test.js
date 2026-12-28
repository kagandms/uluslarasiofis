import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS } from '../workers/office-ocr/office-link.js';
import { createOffice, PC_1, PC_2, PC_KEYS } from './simulations/office-ocr-helpers.mjs';

const page = (number, length = 1) => new Uint8Array(length).fill(number);
/** Page numbers a PC was given. */
const given = (socket) => socket.sent.map((frame) => frame[36]);
const OK = { status: 'ok', lines: [['ok', 0, 0, 1, 1]] };

test('pages are shared among the PCs and the faster free PC goes first', async () => {
    const { link, clock, connect, answer } = createOffice();
    const [one, two] = [connect(PC_1), connect(PC_2)];
    const reads = [1, 2, 3].map((number) => link.read(page(number)));
    assert.deepEqual([given(one), given(two)], [[1], [2]]);
    await clock.advance(4_000);
    answer(two);
    assert.deepEqual(given(two), [2, 3]);
    await clock.advance(4_000);
    answer(two);
    answer(one);
    reads.push(link.read(page(4)));
    assert.deepEqual(given(two), [2, 3, 4]);
    answer(two);
    assert.deepEqual(await Promise.all(reads), [OK, OK, OK, OK]);
    assert.equal(clock.timers.size, 0);
});

test('staff pages pass waiting student pages, in order within each class', async () => {
    const { link, connect, answer } = createOffice();
    const pc = connect();
    const reads = [link.read(page(1), { priority: 'other' }), link.read(page(2), { priority: 'other' }), link.read(page(3)),
        link.read(page(4), { priority: 'unknown' }), link.read(page(5), { priority: 'other' })];
    assert.deepEqual(await link.read(page(6), { priority: 'other' }), { status: 'busy' });
    // Two student pages wait, but only pages ahead of a staff page count.
    reads.push(link.read(page(7), { priority: 'staff' }));
    for (let count = 0; count < 6; count += 1) answer(pc);
    assert.deepEqual(given(pc), [1, 3, 4, 7, 2, 5]);
    await Promise.all(reads);
});

test('the queue is as long as the PCs can finish in time, by their own speed and within memory', async () => {
    const { link, connect } = createOffice();
    connect(PC_1);
    connect(PC_2);
    for (let count = 0; count < 10; count += 1) link.read(page(count));
    assert.deepEqual(await link.read(page(1)), { status: 'busy' });

    const slow = createOffice();
    const pc = slow.connect();
    for (let count = 0; count < 12; count += 1) {
        slow.link.read(page(1));
        await slow.clock.advance(30_000);
        slow.answer(pc);
    }
    const last = slow.link.read(page(1));
    assert.deepEqual(await slow.link.read(page(2)), { status: 'busy' });
    slow.answer(pc);
    assert.deepEqual(await last, OK);

    const large = createOffice();
    large.connect();
    for (let count = 0; count < 4; count += 1) large.link.read(page(1, 15_000_000));
    assert.deepEqual(await large.link.read(page(1)), { status: 'busy' });
    assert.deepEqual(await large.link.read(page(1, 15_000_001)), { status: 'failed' });
});

test('a page whose PC drops goes once more, first in line, and a second drop ends it', async () => {
    const { link, connect, answer } = createOffice();
    const [one, two] = [connect(PC_1), connect(PC_2)];
    const reads = [1, 2, 3].map((number) => link.read(page(number)));
    one.readyState = 2;
    link.disconnect(one);
    link.disconnect(one);
    answer(two);
    assert.deepEqual(given(two), [2, 1]);
    const three = connect(PC_1);
    assert.deepEqual(given(three), [3]);
    two.readyState = 3;
    link.disconnect(two);
    assert.deepEqual(await reads[0], { status: 'offline' });
    answer(three);
    assert.deepEqual(await Promise.all(reads.slice(1)), [OK, OK]);
});

test('a reconnect replaces only the same PC and continues its page; a failed send moves on', async () => {
    const { link, connect, answer } = createOffice();
    const [one, two] = [connect(PC_1), connect(PC_2)];
    const reads = [link.read(page(1)), link.read(page(2))];
    const again = connect(PC_1);
    assert.deepEqual([one.closed, two.closed, given(again)], [1012, null, [1]]);
    answer(one, one.sent[0], 'late');
    answer(again);
    answer(two);
    assert.deepEqual(await Promise.all(reads), [OK, OK]);
    again.send = () => { throw new Error('broken'); };
    two.send = () => { throw new Error('broken'); };
    assert.deepEqual(await link.read(page(3)), { status: 'offline' });
    assert.deepEqual(link.status().map(({ state }) => state), ['offline', 'offline']);
});

test('a page left unanswered also goes to the other PC; the first valid answer wins', async () => {
    const { link, clock, connect, answer } = createOffice();
    const one = connect(PC_1);
    const read = link.read(page(1));
    await clock.advance(LIMITS.secondTryMs + 1_000);
    assert.equal(one.sent.length, 1);
    const two = connect(PC_2);
    assert.deepEqual(given(two), [1]);
    link.receive(two, JSON.stringify({ id: new TextDecoder().decode(two.sent[0].subarray(0, 36)), ok: false }));
    answer(one);
    assert.deepEqual(await read, OK);

    // A busy second PC takes it before other waiting pages, and the silent PC never gets the same page twice.
    const reads = [link.read(page(2)), link.read(page(3))];
    const [silent, busy] = given(one).at(-1) === 2 ? [one, two] : [two, one];
    await clock.advance(20_000);
    answer(busy);
    reads.push(link.read(page(4)), link.read(page(5)));
    await clock.advance(6_000);
    answer(busy);
    assert.deepEqual(given(busy).slice(-3), [3, 4, 2]);
    answer(busy, undefined, 'second');
    assert.equal((await reads[0]).lines[0][0], 'second');
    assert.equal(given(silent).at(-1), 2);
    answer(silent);
    assert.equal(given(silent).filter((number) => number === 2).length, 1);
});

test('a late answer frees the PC, and a PC that never answers is dropped', async () => {
    const { link, clock, connect, answer } = createOffice();
    const pc = connect();
    const late = link.read(page(1));
    await clock.advance(LIMITS.timeoutMs);
    assert.deepEqual(await late, { status: 'timeout' });
    assert.equal(clock.timers.size, 0);
    assert.equal(link.status()[0].state, 'reading');
    const next = link.read(page(2));
    answer(pc);
    assert.deepEqual(given(pc), [1, 2]);
    answer(pc);
    assert.deepEqual(await next, OK);
    link.read(page(3));
    await clock.advance(60_000);
    const stuck = link.read(page(4));
    await clock.advance(40_000);
    assert.deepEqual(await stuck, { status: 'offline' });
    assert.equal(pc.closed, 1012);
});

test('after hibernation the attachments alone keep the queue going', async () => {
    const office = createOffice();
    const pc = office.connect();
    office.link.read(page(1));
    await office.clock.advance(LIMITS.timeoutMs);
    office.wake();
    assert.equal(office.link.status()[0].state, 'reading');
    const waiting = office.link.read(page(2));
    assert.equal(pc.sent.length, 1);
    office.answer(pc);
    assert.deepEqual(given(pc), [1, 2]);
    office.answer(pc);
    assert.deepEqual(await waiting, OK);
    office.link.read(page(3));
    office.wake();
    await office.clock.advance(LIMITS.stuckMs);
    assert.equal(office.link.status()[0].state, 'offline');
    assert.equal(pc.closed, 1012);
});

test('a removed or changed secret ends the connection it opened', async () => {
    const office = createOffice();
    const [one, two] = [office.connect(PC_1), office.connect(PC_2)];
    office.wake({ [PC_1]: PC_KEYS[PC_1] });
    assert.deepEqual([one.closed, two.closed], [null, 1012]);
    assert.deepEqual(office.link.status().map(({ name }) => name), [PC_1]);
    office.wake({ [PC_1]: 'changed' });
    assert.equal(one.closed, 1012);
    // A connection from the relay version before this one has no name; the PC reconnects by itself.
    const old = office.connect();
    old.serializeAttachment({ connectedAt: office.clock.time });
    office.wake();
    assert.equal(old.closed, 1012);
});

test('the staff screen gets only names, states and last contact', async () => {
    const { link, clock, connect, stored } = createOffice();
    assert.deepEqual(link.status(), []);
    const pc = connect(PC_2);
    pc.seenAt = new Date(clock.time + 5_000);
    await clock.advance(10_000);
    const at = new Date(clock.time - 5_000).toISOString();
    assert.deepEqual(link.status(), [{ name: PC_2, state: 'ready', last_seen_at: at }]);
    link.read(page(1));
    assert.deepEqual(link.status(), [{ name: PC_2, state: 'reading', last_seen_at: at }]);
    link.disconnect(pc);
    assert.deepEqual(link.status(), [{ name: PC_2, state: 'offline', last_seen_at: at }]);
    assert.deepEqual([...stored], [[`seen:${PC_2}`, clock.time - 5_000]]);
});

const SOURCES = ['a'.repeat(64), 'b'.repeat(64)];
const student = (source, id) => ({ priority: 'other', ...(source ? { source } : {}), ...(id ? { id } : {}) });

test('a cancelled page leaves the queue at once; one already on a PC is ignored later and never sent again', async () => {
    const { link, clock, connect, answer } = createOffice();
    const one = connect(PC_1);
    const [reading, queued] = [crypto.randomUUID(), crypto.randomUUID()];
    const reads = [link.read(page(1), student(SOURCES[0], reading)), link.read(page(2), student(SOURCES[0], queued))];
    assert.equal(new TextDecoder().decode(one.sent[0].subarray(0, 36)), reading);
    link.cancel(queued);
    link.cancel(reading);
    link.cancel(reading);
    for (const unknown of ['unknown', undefined, null, crypto.randomUUID()]) link.cancel(unknown);
    assert.deepEqual(await Promise.all(reads), [{ status: 'cancelled' }, { status: 'cancelled' }]);
    assert.equal(clock.timers.size, 0);
    // The PC is still busy with the page, so its id stays taken and no second PC gets it.
    assert.equal(link.status()[0].state, 'reading');
    assert.deepEqual(await link.read(page(3), student(SOURCES[0], reading)), { status: 'failed' });
    const two = connect(PC_2);
    await clock.advance(LIMITS.secondTryMs + 1_000);
    two.seenAt = one.seenAt = new Date(clock.time);
    assert.deepEqual([one.sent.length, two.sent.length], [1, 0]);
    answer(one, one.sent[0], 'late');
    assert.equal(link.status()[0].state, 'ready');
    const next = link.read(page(4));
    answer([one, two].find((socket) => given(socket).at(-1) === 4));
    assert.deepEqual(await next, OK);
});

test('a chosen id must be free and well formed', async () => {
    const { link, connect } = createOffice();
    connect();
    const id = crypto.randomUUID();
    link.read(page(1), { id });
    assert.deepEqual(await link.read(page(2), { id }), { status: 'failed' });
    for (const options of [{ id: 'x' }, { id: null }, { id: id.toUpperCase().replace(/^./, 'A') }, { source: 'short' }, { source: 'x y'.repeat(10) }]) {
        assert.deepEqual(await link.read(page(2), options), { status: 'failed' });
    }
    assert.equal(link.jobs.size, 1);
});

test('student pages of one source leave two places free; other students and staff are not limited by it', async () => {
    const { link, clock, connect, answer } = createOffice();
    const pc = connect();
    // At the expected speed one PC has five places, so one address gets three.
    const first = link.read(page(1), student(SOURCES[0]));
    link.read(page(2), student(SOURCES[0]));
    link.read(page(3), student(SOURCES[0]));
    assert.deepEqual(await link.read(page(4), student(SOURCES[0])), { status: 'busy' });
    assert.deepEqual(link.estimate(student(SOURCES[0])), { status: 'busy' });
    link.read(page(5), student(SOURCES[1]));
    for (let count = 0; count < 4; count += 1) link.read(page(10 + count), { priority: 'staff', source: SOURCES[0] });
    assert.equal(link.jobs.size, 8);
    await clock.advance(LIMITS.pageMs);
    answer(pc);
    assert.deepEqual(await first, OK);
    assert.deepEqual(given(pc), [1, 10], 'staff first');

    // Two PCs have ten places: eight for one address.
    const two = createOffice();
    two.connect(PC_1);
    two.connect(PC_2);
    for (let count = 0; count < 8; count += 1) two.link.read(page(count), student(SOURCES[0]));
    assert.equal(two.link.jobs.size, 8);
    assert.deepEqual(await two.link.read(page(9), student(SOURCES[0])), { status: 'busy' });
    two.link.read(page(9), student(SOURCES[1]));
    assert.equal(two.link.jobs.size, 9);

    // A very slow PC has one place, and one page of a source may still use it.
    const slow = createOffice({ pageMs: 45_000 });
    slow.connect();
    slow.link.read(page(1), student(SOURCES[0]));
    assert.equal(slow.link.jobs.size, 1);
});

test('the estimate follows the pages ahead and the measured speed', async () => {
    const { link, clock, connect, answer } = createOffice();
    assert.deepEqual(link.estimate(), { status: 'offline' });
    const one = connect(PC_1);
    assert.deepEqual(link.estimate({ priority: 'other' }), { status: 'ok', pageMs: 9_000, waitMs: 0 });
    link.read(page(1));
    await clock.advance(4_000);
    assert.equal(link.estimate({ priority: 'other' }).waitMs, 5_000);
    link.read(page(2), { priority: 'other' });
    assert.deepEqual([link.estimate({ priority: 'other' }).waitMs, link.estimate().waitMs], [14_000, 5_000]);
    // The second PC takes the waiting page; the next one starts on whichever is free first.
    connect(PC_2);
    assert.equal(link.estimate({ priority: 'other' }).waitMs, 5_000);
    answer(one);
    assert.deepEqual(link.estimate({ priority: 'other' }), { status: 'ok', pageMs: 7_500, waitMs: 0 });
    // A PC slower than its own average gives no negative time.
    link.read(page(3));
    await clock.advance(20_000);
    assert.equal(link.estimate().waitMs, 0);

    const full = createOffice();
    full.connect();
    for (let count = 0; count < 5; count += 1) full.link.read(page(count));
    assert.deepEqual(full.link.estimate({ priority: 'other' }), { status: 'busy' });
});
