"""The office PC link: framing, keep-alives, reconnects and logs that never hold page text or the secret."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'))

import ocr_link

JOB = 'a' * 36


class FakeSocket:
    def __init__(self, clock, events) -> None:
        self.clock, self.events, self.sent = clock, list(events), []

    def send(self, message) -> None:
        self.sent.append(message)

    def recv(self, timeout: float):
        if not self.events:
            raise ConnectionError('closed')
        event = self.events.pop(0)
        if event is None:
            self.clock.now += timeout
            raise TimeoutError
        return event


class OcrLinkTests(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = SimpleNamespace(now=0.0)

    def test_pages_are_answered_with_their_job_id_and_logs_hide_text(self) -> None:
        def read_lines(content: bytes):
            if content == b'bad':
                raise ValueError('GİZLİ')
            return [('GİZLİ', 1, 2, 3, 4)], 1
        socket = FakeSocket(self.clock, [JOB.encode() + b'page', 'pong', JOB.encode() + b'bad'])
        with self.assertLogs(ocr_link.LOGGER, 'INFO') as logs, self.assertRaises(ConnectionError):
            ocr_link.serve(socket, read_lines, lambda: self.clock.now)
        self.assertEqual(socket.sent[0], 'ping')
        self.assertEqual([json.loads(item) for item in socket.sent[1:]],
            [{'id': JOB, 'ok': True, 'lines': [['GİZLİ', 1, 2, 3, 4]]}, {'id': JOB, 'ok': False}])
        self.assertNotIn('GİZLİ', ' '.join(logs.output))

    def test_silent_relay_is_given_up_but_an_answering_one_is_kept(self) -> None:
        quiet = FakeSocket(self.clock, [None] * 10)
        with self.assertRaises(TimeoutError):
            ocr_link.serve(quiet, mock.Mock(), lambda: self.clock.now)
        self.assertLess(self.clock.now, 100)
        healthy = FakeSocket(self.clock, [None, 'pong'] * 10)
        with self.assertRaises(ConnectionError):
            ocr_link.serve(healthy, mock.Mock(), lambda: self.clock.now)

    def test_failed_connections_wait_longer_and_log_only_a_code(self) -> None:
        delays: list[float] = []

        def sleep(seconds: float) -> None:
            delays.append(seconds)
            if len(delays) == 7:
                raise KeyboardInterrupt
        closed, refused = type('ConnectionClosed', (Exception,), {}), type('InvalidStatus', (Exception,), {})
        rejected = refused('private-body')
        rejected.response = SimpleNamespace(status_code=401)
        # CI installs only the scanner's own packages, so stand in for the library.
        library = {'websockets': mock.Mock(), 'websockets.sync': mock.Mock(),
            'websockets.exceptions': SimpleNamespace(ConnectionClosed=closed, InvalidStatus=refused),
            'websockets.sync.client': SimpleNamespace(connect=mock.Mock(side_effect=[rejected] + [ConnectionRefusedError('private-host')] * 6))}
        with mock.patch.dict(sys.modules, library), \
                self.assertLogs(ocr_link.LOGGER, 'WARNING') as logs, self.assertRaises(KeyboardInterrupt):
            ocr_link.run('wss://x.example/link', 's' * 43, mock.Mock(), sleep)
        self.assertEqual(delays, [2, 4, 8, 16, 32, 60, 60])
        self.assertEqual([record.getMessage() for record in logs.records],
            ['link_failed reason=auth_rejected'] + ['link_failed reason=connection_failed'] * 6)

    def test_only_one_copy_runs(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'ocr-link.lock'
            first = ocr_link.lock_single_instance(path)
            self.assertIsNone(ocr_link.lock_single_instance(path))
            first.close()
            second = ocr_link.lock_single_instance(path)
            self.assertIsNotNone(second)
            second.close()


if __name__ == '__main__':
    unittest.main()
