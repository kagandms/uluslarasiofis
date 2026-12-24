from __future__ import annotations

import io
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

SCANNER = Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'
sys.path.insert(0, str(SCANNER))

import runner  # noqa: E402
from ocr_client import OcrClient  # noqa: E402
from ocr_worker import serve  # noqa: E402

FAKE_WORKER = '''
import sys, json, time
out = sys.stdout.buffer
out.write(b'{"ready": true}\\n'); out.flush()
while header := sys.stdin.buffer.readline():
    content = sys.stdin.buffer.read(int(header))
    if content == b'crash': sys.exit(3)
    if content == b'hang': time.sleep(60)
    out.write(json.dumps({"ok": content != b'bad', "text": content.decode(), "page_count": 2}).encode() + b'\\n'); out.flush()
'''


class OcrWorkerTest(unittest.TestCase):
    def test_serve_answers_every_frame_and_hides_error_detail(self) -> None:
        def read(content: bytes) -> tuple[str, int]:
            if content == b'bad':
                raise ValueError('private detail')
            return content.decode(), 1
        sink = io.BytesIO()
        serve(io.BytesIO(b'3\nbad2\nok'), sink, read)
        answers = [json.loads(line) for line in sink.getvalue().splitlines()]
        self.assertEqual(answers, [{'ok': False, 'error': 'ValueError'}, {'ok': True, 'text': 'ok', 'page_count': 1}])


class OcrClientTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        script = Path(directory.name) / 'worker.py'
        script.write_text(FAKE_WORKER)
        self.client = OcrClient(Path(sys.executable), Path(directory.name), script)
        self.addCleanup(self.client.close)

    def test_reads_and_recovers_from_bad_crashed_and_stuck_documents(self) -> None:
        self.assertEqual(self.client.read(b'first'), ('first', 2))
        self.assertIsNone(self.client.read(b'bad'))
        self.assertIsNone(self.client.read(b'crash'))
        self.assertEqual(self.client.read(b'second'), ('second', 2))
        self.assertIsNone(self.client.read(b'hang', timeout=0.5))
        self.assertEqual(self.client.read(b'third'), ('third', 2))

    def test_missing_python_returns_none(self) -> None:
        self.assertIsNone(OcrClient(Path('/missing/python'), Path('/missing')).read(b'x'))


class RunnerOcrTest(unittest.TestCase):
    def loop(self, ocr: object, outcomes: list[object]) -> list[str]:
        """Run the loop over scripted iterations; returns the order of scans and OCR calls."""
        events: list[str] = []
        stop = threading.Event()
        config = mock.Mock(active_window_seconds=0, idle_poll_seconds=0, state_directory=Path('/unused'))

        def run_once(_config: object, _transport: object, **options: object) -> bool:
            if not outcomes:
                stop.set()
                return False
            name = outcomes.pop(0)
            if name is None:
                return False
            events.append(f'scan {name}')
            if 'on_clean' in options:
                options['on_clean'](name, name)
            return True

        with mock.patch.object(runner, 'run_once', run_once), mock.patch.object(runner, 'update_signatures', return_value=True), \
                mock.patch.object(runner, 'clean_crash_residue'), \
                mock.patch.object(runner, 'run_ocr', lambda _c, _t, _o, job, _d: events.append(f'ocr {job}')):
            runner.run_loop(config, mock.Mock(), stop_event=stop, ocr=ocr)
        return events

    def test_ocr_waits_until_no_scan_is_queued(self) -> None:
        self.assertEqual(self.loop(object(), ['a', 'b', None, None]), ['scan a', 'scan b', 'ocr a', 'ocr b'])

    def test_without_ocr_nothing_changes(self) -> None:
        self.assertEqual(self.loop(None, ['a', None]), ['scan a'])

    def test_run_ocr_sends_bounded_text_and_never_raises(self) -> None:
        config, transport = mock.Mock(runner_id='pc'), mock.Mock()
        job, download = mock.Mock(id='j'), mock.Mock(content=b'x', sha256='a' * 64)
        runner.run_ocr(config, transport, mock.Mock(read=lambda _content: ('y' * 50_000, 3)), job, download)
        path, body = transport.request.call_args.args
        self.assertEqual((path, len(body['text']), body['page_count'], body['runner_id']), ('jobs/j/ocr', 40_000, 3, 'pc'))
        transport.request.side_effect = OSError('offline')
        with self.assertLogs(runner.LOGGER, 'WARNING') as logs:
            runner.run_ocr(config, transport, mock.Mock(read=lambda _content: ('secret text', 1)), job, download)
        self.assertNotIn('secret text', ' '.join(logs.output))


if __name__ == '__main__':
    unittest.main()
