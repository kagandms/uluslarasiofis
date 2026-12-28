/**
 * Peak simulation of the office reading relay: 50 students send 2 pages each at the same moment.
 *
 *     node test/simulations/office-ocr-peak.mjs            both runs (about 2 minutes)
 *     node test/simulations/office-ocr-peak.mjs virtual    only the virtual clock (seconds)
 *
 * Both runs use the real queue code and fake PCs that read one page in 9 s. "clock" runs it on a virtual clock at full scale;
 * "workerd" runs the whole relay in the local Worker runtime with every time divided by SCALE. All times shown are full scale.
 * "live limits" is what callers would get in production; "capacity" lifts the limits to show how long the work itself takes.
 * Student pages have priority `other`. Exits with an error if an accepted page is lost, answered wrongly or read twice without a drop.
 */
import { LIMITS } from '../../workers/office-ocr/office-link.js';
import { connectPc, createOffice, PC_1, PC_2, readId, SECRET, SECRET_2, startRelay } from './office-ocr-helpers.mjs';

const SCALE = 40;
const PAGE_MS = 9_000;
const STUDENT_PAGES = 100;
const LIFTED = { timeoutMs: 10_000_000, capacityMs: 1_000_000_000 };
const SCENARIOS = [
    { name: 'a one PC', pcs: [1] },
    { name: 'b two equal', pcs: [1, 1] },
    { name: 'c second half speed', pcs: [1, 2] },
    // The drop comes in the middle of the work: of the accepted pages, and of all pages.
    { name: 'd two, one drops', pcs: [1, 1], dropAt: { live: 22_500, capacity: 220_500 } },
    { name: 'e two + 10 staff', pcs: [1, 1], staff: Array.from({ length: 10 }, (_, index) => 5_000 + index * 4_000) }
];

const pageOf = (number) => new TextEncoder().encode(String(number).padStart(4, '0'));
const textOf = (page) => new TextDecoder().decode(page);

/** Full-scale run on the virtual clock. */
function createVirtualRun(scenario, limits) {
    const office = createOffice(limits);
    const reads = scenario.pcs.map(() => []);
    const sockets = scenario.pcs.map((speed, index) => {
        const socket = office.connect([PC_1, PC_2][index]);
        let isReading = false;
        // An idle PC sends its keep-alives, so it was heard just now.
        Object.defineProperty(socket, 'seenAt', { get: () => (isReading || socket.readyState !== 1 ? null : new Date(office.clock.time)) });
        socket.onSend = (frame) => {
            if (isReading) throw new Error('second page sent to a reading PC');
            isReading = true;
            reads[index].push(textOf(frame.subarray(36)));
            office.clock.set(() => {
                isReading = false;
                if (socket.readyState !== 1) return;
                office.link.receive(socket, JSON.stringify({ id: readId(frame), ok: true, lines: [[textOf(frame.subarray(36)), 0, 0, 1, 1]] }));
            }, PAGE_MS * speed);
        };
        return socket;
    });
    return { reads, now: () => office.clock.time, at: (ms, run) => office.clock.set(run, ms),
        read: (page, priority) => office.link.read(page, { priority }),
        drop: () => { sockets[1].readyState = 3; office.link.disconnect(sockets[1]); },
        finish: async (work) => { await office.clock.advance(5_000_000); return work; }, stop: () => {} };
}

/** Scaled run in workerd, through the portal binding and real WebSockets. */
async function createWorkerdRun(scenario, limits) {
    const scaled = Object.fromEntries(Object.entries({ ...LIMITS, ...limits })
        .map(([name, value]) => [name, name.endsWith('Ms') ? value / SCALE : value]));
    const relay = await startRelay({ bindings: { OFFICE_OCR_SECRET: SECRET, OFFICE_OCR_SECRET_2: SECRET_2 }, limits: scaled });
    await relay.status();
    const pcs = [];
    for (const [index, speed] of scenario.pcs.entries()) pcs.push(await connectPc(relay, [SECRET, SECRET_2][index], { readMs: PAGE_MS * speed / SCALE }));
    // An idle fake PC keeps itself alive; a reading one stays silent, like the installed client.
    const pings = setInterval(() => { for (const pc of pcs) if (pc.closed === null && pc.webSocket.readyState === 1) pc.webSocket.send('ping'); }, 20_000 / SCALE);
    const started = performance.now();
    return { reads: pcs.map((pc) => pc.pages), now: () => (performance.now() - started) * SCALE,
        at: (ms, run) => setTimeout(run, ms / SCALE),
        read: async (page, priority) => {
            const result = await relay.read(page, priority);
            if (result.lines) result.lines[0][0] = result.lines[0][0].slice(1);
            return result;
        },
        drop: () => pcs[1].close(), finish: (work) => work,
        stop: async () => { clearInterval(pings); await relay.dispose(); } };
}

async function runScenario(scenario, view, createRun) {
    const run = await createRun(scenario, view === 'live' ? {} : LIFTED);
    const results = [];
    const start = run.now();
    const send = async (number, group) => {
        const sentAt = run.now();
        const { status, lines } = await run.read(pageOf(number), group === 'staff' ? 'staff' : 'other');
        results.push({ number, group, status, wait: run.now() - sentAt, doneAt: run.now() - start, text: lines?.[0][0] });
    };
    const work = Array.from({ length: STUDENT_PAGES }, (_, index) => send(index, 'student'));
    const staff = (scenario.staff ?? []).map((ms, index) => new Promise((resolve) => { run.at(ms, () => resolve(send(STUDENT_PAGES + index, 'staff'))); }));
    if (scenario.dropAt) run.at(scenario.dropAt[view], run.drop);
    await run.finish(Promise.all([...work, ...staff]));
    await run.stop();
    check(scenario, view, results, run.reads);
    return { results, reads: run.reads };
}

function check(scenario, view, results, reads) {
    const fail = (reason) => { throw new Error(`${scenario.name} (${view}): ${reason}`); };
    if (results.length !== STUDENT_PAGES + (scenario.staff?.length ?? 0)) fail('a caller got no answer');
    if (new Set(results.map(({ number }) => number)).size !== results.length) fail('a caller got two answers');
    const all = reads.flat();
    for (const { number, status, text } of results) {
        const count = all.filter((page) => Number(page) === number).length;
        if (status === 'ok' && (Number(text) !== number || count < 1)) fail(`wrong answer for page ${number}`);
        if (status === 'busy' && count > 0) fail(`refused page ${number} was read`);
        if (count > 1 && !scenario.dropAt) fail(`page ${number} was read twice`);
    }
    if (scenario.dropAt && all.length - new Set(all).size > 1) fail('more than the interrupted page was read twice');
    if (view === 'capacity' && results.some(({ status }) => status !== 'ok')) fail('a page was lost');
}

function summarize(source, scenario, view, { results, reads }) {
    const seconds = (value) => (value === undefined ? '-' : (value / 1000).toFixed(0));
    return ['student', 'staff'].filter((group) => results.some((result) => result.group === group)).map((group) => {
        const own = results.filter((result) => result.group === group);
        const waits = own.filter(({ status }) => status === 'ok').map(({ wait }) => wait).sort((a, b) => a - b);
        const count = (status) => own.filter((result) => result.status === status).length;
        const at = (share) => waits[Math.max(0, Math.ceil(waits.length * share) - 1)];
        return [scenario.name, group, source, own.length, count('ok'), count('busy'), count('timeout'), count('offline') + count('failed'),
            seconds(at(0.5)), seconds(at(0.95)), seconds(waits.at(-1)),
            seconds(Math.max(...own.filter(({ status }) => status === 'ok').map(({ doneAt }) => doneAt))), reads.map((pages) => pages.length).join('+')];
    });
}

function printTable(title, rows) {
    const head = ['scenario', 'pages of', 'run', 'sent', 'ok', 'busy', 'timeout', 'lost', 'wait p50', 'p95', 'max', 'done at', 'reads/PC'];
    const widths = head.map((cell, index) => Math.max(...[head, ...rows].map((row) => String(row[index]).length)));
    const line = (row) => row.map((cell, index) => (index < 3 ? String(cell).padEnd(widths[index]) : String(cell).padStart(widths[index]))).join('  ');
    console.log([`\n${title}`, line(head), ...rows.map(line)].join('\n'));
}

const runs = [['clock', createVirtualRun], ...(process.argv[2] === 'virtual' ? [] : [['workerd', createWorkerdRun]])];
for (const [view, title] of [['live', 'With live limits (seconds)'], ['capacity', 'Capacity, limits lifted (seconds)']]) {
    const rows = [];
    for (const scenario of SCENARIOS) {
        for (const [source, createRun] of runs) rows.push(...summarize(source, scenario, view, await runScenario(scenario, view, createRun)));
    }
    printTable(title, rows);
}
console.log('\nEvery caller got exactly one answer, every answer belonged to its page, and no page was lost.');
