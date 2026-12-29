/**
 * Runs the unmodified listener (scripts/office_panel/office_agent.py) with pretended Windows processes against the relay in the local Worker runtime.
 *
 *     node test/simulations/office-control-client.mjs /path/to/venv/bin/python     (the venv needs `websockets`, see requirements-ocr.txt)
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectPc, PC_1, SECRET, startRelay, until } from './office-ocr-helpers.mjs';

const CLIENT = `
import sys, tempfile, time, logging
from pathlib import Path
sys.path.insert(0, sys.argv[1])
import office_agent, office_status as office
logging.basicConfig(level=logging.INFO, format='%(message)s')
state = Path(tempfile.mkdtemp()); (state / 'scanner.secret').touch()
office.shutil.which = lambda name: name
office_agent.check_update = lambda: 'none'
running = {'scanner'}
listed = lambda: [p for i, s in enumerate((*office.SERVICES, office.READER)) if s.key in running for p in
    (office.Process(i * 10 + 1, 'wscript.exe', s.supervisor), office.Process(i * 10 + 2, 'python.exe', s.worker))]
office.list_processes = listed
office.run_hidden = lambda command, timeout=30: running.discard((*office.SERVICES, office.READER)[int(command[2]) // 10].key)
office.start = lambda service: running.add(service.key)
on, off = office.turn_on, office.turn_off
office.turn_on = lambda service, state_dir: on(service, listed, lambda _: None, state_dir)
office.turn_off = lambda service, state_dir: off(service, listed, lambda _: None, state_dir)
office_agent.run(sys.argv[2], sys.argv[3], office_agent.Agent(state_dir=state))
`;
const relay = await startRelay({ port: 0 });
const { port } = await relay.ready;
const client = spawn(process.argv[2] ?? 'python3', ['-B', '-c', CLIENT, fileURLToPath(new URL('../../scripts/office_panel', import.meta.url)), `ws://127.0.0.1:${port}/control`, SECRET]);
let log = '';
for (const stream of [client.stdout, client.stderr]) stream.on('data', (data) => { log += data; });
const scanner = async () => (await relay.controls())[0]?.report?.services.scanner.state;
const step = (text) => console.log(`ok  ${text}`);
try {
    const reader = await connectPc(relay, SECRET);
    await until(async () => await scanner() === 'running', 20_000);
    step('the listener connected and reported');
    assert.deepEqual(await relay.command(PC_1, 'scanner', 'stop'), { status: 'done' });
    assert.equal(await scanner(), 'off');
    step('stop: answered after the processes were gone, shown as off on purpose');
    assert.deepEqual(await relay.command(PC_1, 'scanner', 'start'), { status: 'done' });
    assert.equal(await scanner(), 'running');
    step('start: answered after the program was seen');
    assert.deepEqual(await relay.command(PC_1, 'printer', 'start'), { status: 'absent' });
    assert.equal(reader.closed, null);
    step('a missing service is refused, and the reading link stayed open');
    assert.ok(!log.includes(SECRET) && !log.includes('Traceback'), log);
} catch (error) {
    console.error(log);
    throw error;
} finally {
    client.kill();
    await relay.dispose();
}
