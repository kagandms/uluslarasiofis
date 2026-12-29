"""clamd may only ever say "clean" when our own process answered completely, with the signatures on disk; all else goes to clamscan."""
from __future__ import annotations

import ctypes
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

SCANNER_DIRECTORY = Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'
sys.path.insert(0, str(SCANNER_DIRECTORY))

import clamd_engine  # noqa: E402
import scanner_engine  # noqa: E402
from clamd_engine import ClamdEngine, ClamdError, EXPECTED_WARNING, build_config, find_owner  # noqa: E402
from measure_office_pc import make_scan_config  # noqa: E402
from scanner_engine import POLICY, EngineHealth, ScanVerdict, Signature, build_scan_command  # noqa: E402

REAL_OWNER_CHECK = clamd_engine.read_connection_owner
HEALTH = EngineHealth('ready', '1.5.5', Signature('28141', datetime(2026, 12, 29, tzinfo=timezone.utc)))
# Stands in for clamd: reads its port from the generated file and answers by the word in the file `mode` beside it.
FAKE = r'''
import re, socket, struct, sys, time
from pathlib import Path
folder = Path(sys.argv[1].split('=', 1)[1]).parent
state = folder.parent
mode = lambda: (state / 'mode').read_text()
if mode() == 'refuse': sys.exit('ERROR: Unknown option')
if mode() == 'mute-log': pass
else: print('WARNING: Limits: Global time limit protection disabled.', flush=True)
if mode() == 'start-warning': print('WARNING: Ignoring deprecated option', flush=True)
server = socket.create_server(('127.0.0.1', int(re.search(r'TCPSocket (\d+)', (folder / 'clamd.conf').read_text())[1])))
def read(connection, count):
    data = b''
    while len(data) < count:
        data += connection.recv(count - len(data)) or sys.exit(3)
    return data
while True:
    connection, _ = server.accept()
    command = b''
    while not command.endswith(b'\0'): command += read(connection, 1)
    if command == b'zPING\0': reply = b'PONG\0'
    elif command == b'zVERSION\0': reply = b'ClamAV 1.5.5/%s/Tue Dec 29\0' % (b'28140' if mode() == 'old-memory' else b'28141')
    else:
        content = b''
        while (size := struct.unpack('>I', read(connection, 4))[0]): content += read(connection, size)
        (state / 'seen').write_bytes(content)
        if mode() == 'crash': sys.exit(4)
        if mode() == 'hang': time.sleep(60)
        if mode() == 'log-warning': print('LibClamAV Warning: file only partly read', flush=True)
        reply = {'found': b'stream: Test.Virus-1 FOUND\0', 'cut': b'stream: O', 'error': b'INSTREAM size limit exceeded. ERROR\0', 'strange': b'stream: OK (cached)\0',
            'long': b'x' * 9000, 'empty': b'\0'}.get(mode(), b'stream: OK\0')
    connection.sendall(reply)
    connection.close()
'''


class ClamdTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        (self.state / 'signatures').mkdir()
        self.write_signature('28141')
        (self.state / 'fake.py').write_text(FAKE)
        # The runner passes one program name, so the interpreter and the script go into one starter.
        self.program = self.state / 'clamd'
        self.program.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{self.state}/fake.py" "$@"\n')
        self.program.chmod(0o700)
        self.set_mode('ok')
        self.document = self.state / 'document'
        self.document.write_bytes(b'synthetic')
        self.config = make_scan_config(self.state)
        self.engine = ClamdEngine(str(self.program), self.state / 'clamd-run')
        self.addCleanup(self.engine.stop)
        self.owner = lambda *_: self.engine.process.pid
        self.slow: list[Path] = []
        self.slow_verdict = ScanVerdict('clean', 'scanned', True)

        def scan_slowly(_, path):
            self.slow.append(path)
            return self.slow_verdict
        for name, value in (('read_connection_owner', lambda *ports: self.owner(*ports)), ('scan_document', scan_slowly)):
            patcher = patch.object(clamd_engine, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def set_mode(self, mode: str) -> None:
        (self.state / 'mode').write_text(mode)

    def write_signature(self, version: str) -> None:
        (self.state / 'signatures/daily.cld').write_bytes(f'ClamAV-VDB:x:{version}'.encode().ljust(512))

    def prepare(self) -> bool:
        with self.assertLogs(clamd_engine.LOGGER, 'INFO'):
            self.engine.prepare(self.config, HEALTH)
        return self.engine.is_ready()

    def scan(self) -> ScanVerdict:
        return self.engine.scan(self.config, self.document, HEALTH)

    def test_a_clean_answer_comes_from_clamd_alone(self) -> None:
        self.assertTrue(self.prepare())
        self.assertEqual(self.scan(), ScanVerdict('clean', 'scanned', True))
        self.assertEqual((self.state / 'seen').read_bytes(), b'synthetic')
        self.assertEqual(self.slow, [])
        process = self.engine.process
        self.engine.prepare(self.config, HEALTH)
        self.assertIs(self.engine.process, process, 'nothing changed, so it is not loaded again')
        self.engine.stop()
        self.assertIsNotNone(process.poll())
        self.assertFalse(self.engine.directory.exists())

    def test_every_doubtful_answer_ends_clamd_and_goes_to_clamscan(self) -> None:
        with patch.object(clamd_engine, 'SCAN_SECONDS', 1):
            for mode in ('crash', 'hang', 'cut', 'error', 'strange', 'long', 'empty', 'log-warning', 'old-memory'):
                with self.subTest(mode):
                    self.engine.allow_new_attempts()
                    self.set_mode('ok')
                    self.assertTrue(self.prepare())
                    process = self.engine.process
                    self.set_mode(mode)
                    self.slow.clear()
                    self.slow_verdict = ScanVerdict('failed', 'scan_error')
                    with self.assertLogs(clamd_engine.LOGGER, 'WARNING') as logs:
                        self.assertEqual(self.scan(), self.slow_verdict)
                    self.assertEqual(self.slow, [self.document], 'exactly one repeat')
                    self.assertIsNotNone(process.poll(), 'a scan that goes on in the background is ended')
                    self.assertFalse(self.engine.is_ready())
                    self.assertNotIn(str(self.state), logs.output[0])

    def test_a_find_is_decided_by_clamscan_but_never_becomes_clean(self) -> None:
        self.assertTrue(self.prepare())
        self.set_mode('found')
        self.slow_verdict = ScanVerdict('unsafe', 'malware')
        self.assertEqual(self.scan(), self.slow_verdict)
        self.slow_verdict = ScanVerdict('clean', 'scanned', True)
        with self.assertLogs(clamd_engine.LOGGER, 'WARNING'):
            self.assertEqual(self.scan(), ScanVerdict('failed', 'scan_error'))
        self.assertTrue(self.engine.is_ready())

    def test_a_foreign_listener_gets_no_document_and_no_say(self) -> None:
        self.assertTrue(self.prepare())
        for owner, reason in ((lambda *_: 4711, 'listener_foreign'), (lambda *_: None, 'owner_unknown')):
            self.engine.allow_new_attempts()
            self.owner = lambda *_: self.engine.process.pid
            self.engine.is_ready() or self.prepare()
            self.owner = owner
            (self.state / 'seen').unlink(missing_ok=True)
            self.slow.clear()
            with self.assertLogs(clamd_engine.LOGGER, 'WARNING') as logs:
                self.scan()
            self.assertIn(reason, logs.output[0])
            self.assertEqual(self.slow, [self.document])
            self.assertFalse((self.state / 'seen').exists())

    def test_the_signatures_in_memory_must_be_those_on_disk(self) -> None:
        self.assertTrue(self.prepare())
        first = self.engine.process
        self.write_signature('28142')
        self.slow_verdict = ScanVerdict('failed', 'scan_error')
        with self.assertLogs(clamd_engine.LOGGER, 'WARNING') as logs:
            self.assertEqual(self.scan(), self.slow_verdict)
        self.assertIn('version_mismatch', logs.output[0])
        self.assertTrue(self.prepare())
        # A new signature file: the old process ends before the new one loads, so memory is never needed twice.
        self.write_signature('28143')
        old, order = self.engine.process, []
        real_popen = subprocess.Popen
        with patch.object(clamd_engine.subprocess, 'Popen', lambda *args, **options: order.append(old.poll()) or real_popen(*args, **options)):
            self.assertTrue(self.prepare())
        self.assertNotEqual(order, [None])
        self.assertIsNotNone(first.poll())

    def test_a_clamd_that_does_not_start_cleanly_is_not_used_and_not_tried_forever(self) -> None:
        for mode in ('refuse', 'start-warning', 'mute-log', 'old-memory'):
            with self.subTest(mode):
                self.engine.allow_new_attempts()
                self.set_mode(mode)
                self.assertFalse(self.prepare())
                self.assertEqual(self.scan().outcome, 'clean')
        self.engine.allow_new_attempts()
        for _ in range(3):
            self.assertFalse(self.prepare())
        with patch.object(clamd_engine.subprocess, 'Popen', side_effect=AssertionError('no fourth attempt')):
            self.engine.prepare(self.config, HEALTH)
        self.set_mode('ok')
        self.engine.allow_new_attempts()
        self.assertTrue(self.prepare())
        self.engine.stop()
        self.engine.program = str(self.state / 'missing')
        self.assertFalse(self.prepare())
        self.assertEqual(len(self.slow), 4)

    def test_both_engines_get_the_same_policy_and_clamd_stays_local(self) -> None:
        command = build_scan_command(self.config, self.document)
        lines = build_config(self.config, self.state / 'tmp', 5000).splitlines()
        for flag, setting in POLICY:
            self.assertIn(flag, command)
            self.assertIn(setting, lines)
            wanted = flag.partition('=')[2] or 'yes'
            self.assertEqual(setting.split(' ')[1], wanted)
        # The other flags are the three folders and the document itself.
        self.assertEqual([item.partition('=')[0] for item in command[1:] if item not in dict(POLICY)], ['--database', '--cvdcertsdir', '--tempdir', str(self.document)])
        for line in ('TCPAddr 127.0.0.1', 'EnableShutdownCommand no', 'EnableReloadCommand no', 'ConcurrentDatabaseReload no', 'SelfCheck 0'):
            self.assertIn(line, lines)
        self.assertEqual(len({line.split(' ')[0] for line in lines}), len(lines), 'no setting twice')
        with self.assertRaises(ClamdError):
            build_config(self.config, Path('a\nScanPDF no'), 5000)

    def test_the_owner_is_found_by_the_exact_connection(self) -> None:
        def row(local_port: int, remote_port: int, owner: int, address: str = '127.0.0.1') -> bytes:
            return struct.pack('<I', 5) + socket.inet_aton(address) + struct.pack('>H2x', local_port) + socket.inet_aton('127.0.0.1') + struct.pack('>H2x', remote_port) + struct.pack('<I', owner)
        rows = [row(5000, 6001, 1), row(6000, 5000, 2), row(5000, 6000, 3, '10.0.0.1'), row(5000, 6000, 77)]
        table = struct.pack('<I', len(rows)) + b''.join(rows) + b'\0' * 40
        self.assertEqual(find_owner(table, 5000, 6000), 77)
        self.assertIsNone(find_owner(table, 5000, 6002))
        self.assertIsNone(find_owner(struct.pack('<I', 0), 5000, 6000))

    @unittest.skipIf(os.name == 'nt', 'other systems only')
    def test_without_the_windows_check_clamd_is_not_used(self) -> None:
        with self.assertRaisesRegex(ClamdError, 'system_unsupported'):
            REAL_OWNER_CHECK(1, 2)
        # The size Windows expects on 64 bit; a wrong one would leave clamd without its tie to the runner.
        self.assertEqual(ctypes.sizeof(clamd_engine.JobLimits), 144)


class RealClamdTests(unittest.TestCase):
    """The real clamd with one made-up signature. `lsof` replaces the Windows table; the official signatures are not needed."""

    @unittest.skipUnless(shutil.which('clamd') and shutil.which('clamscan') and shutil.which('lsof'), 'needs ClamAV and lsof')
    def test_clamscan_and_clamd_agree_on_every_synthetic_file(self) -> None:
        import compare_engines

        def find_by_lsof(server: int, client: int) -> int | None:
            output = subprocess.run(['lsof', '-nP', '-a', f'-iTCP:{server}', '-sTCP:ESTABLISHED', '-Fpn'], capture_output=True, text=True, check=False).stdout
            owner = None
            for line in output.splitlines():
                if line.startswith('p'):
                    owner = int(line[1:])
                elif line == f'n127.0.0.1:{server}->127.0.0.1:{client}':
                    return owner
            return None
        unofficial = (('--official-db-only=no', 'OfficialDatabaseOnly no'), *POLICY[1:])
        version = subprocess.run(['clamscan', '--version'], capture_output=True, text=True, check=True).stdout.split()[1].split('/')[0]
        marker = b'SENTETIK-IMZA-DENEMESI-UYDURMA'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'signatures').mkdir()
            (root / 'signatures/test.ndb').write_text(f'Test.Synthetic.Marker-1:0:*:{marker.hex()}\n')
            files = {**compare_engines.make_files(False), 'imzali.txt': marker, 'imza-icte.zip': compare_engines.nest(marker, 3)}
            health = EngineHealth('ready', version, Signature('0', datetime.now(timezone.utc)))
            with patch.object(clamd_engine, 'POLICY', unofficial), patch.object(scanner_engine, 'POLICY', unofficial), \
                    patch.object(clamd_engine, 'read_connection_owner', find_by_lsof), patch.object(compare_engines, 'read_engine_health', lambda _: health), \
                    patch.object(compare_engines.ClamdEngine, 'name_version', staticmethod(lambda _: f'ClamAV {version}')), patch('builtins.print') as shown:
                is_same = compare_engines.compare(make_scan_config(root), 'clamd', files, root)
        table = '\n'.join(str(call.args[0]) for call in shown.call_args_list)
        self.assertTrue(is_same, table)
        for expected in ('clean scanned', 'unsafe malware', 'Encrypted.PDF', 'Limits.Exceeded.MaxRecursion', 'Limits.Exceeded.MaxScanSize', 'Limits.Exceeded.MaxFiles', 'Broken.Media.PNG'):
            self.assertIn(expected, table)


if __name__ == '__main__':
    unittest.main()
