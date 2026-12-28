from __future__ import annotations

import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'))

import measure_office_pc as measure
import runner
from measure_office_pc import Phase


class AnnounceOffTests(unittest.TestCase):
    def announce(self, transport: Mock) -> int:
        with tempfile.TemporaryDirectory() as directory, patch.object(sys, 'argv', ['runner.py', '--announce-off']), \
                patch('runner.ScannerTransport', return_value=transport), patch('runner.signal.signal'), \
                patch('runner.load_config', return_value=Mock(runner_id='pc-2', state_directory=Path(directory))), \
                patch('runner.read_engine_health') as health, patch('runner.update_signatures') as update:
            code = runner.main()
            health.assert_not_called()
            update.assert_not_called()
        return code

    def test_sends_exactly_one_switched_off_heartbeat(self) -> None:
        transport = Mock()
        self.assertEqual(self.announce(transport), 0)
        transport.request.assert_called_once_with('heartbeat', {'runner_id': 'pc-2', 'health': 'engine_unavailable',
            'engine_version': 'switched-off', 'signature_version': None, 'signature_updated_at': None})

    def test_reports_a_heartbeat_that_was_not_sent(self) -> None:
        self.assertEqual(self.announce(Mock(request=Mock(side_effect=OSError))), 1)


class MeasureTests(unittest.TestCase):
    def test_advice_follows_the_limits(self) -> None:
        alone = Phase([4, 6, 9], lowest_free_gb=3)
        both = 'okuma ve tarama birlikte calisabilir'
        self.assertEqual(measure.give_advice(alone, Phase([6.6, 6.6], 0, 1.5, [40])), both)
        self.assertEqual(measure.give_advice(Phase([20]), Phase([22], 0, None, [40])), both)
        self.assertIn('yalniz okuma', measure.give_advice(alone, None))
        self.assertIn('yalniz okuma', measure.give_advice(Phase([5], lowest_free_gb=1.4), Phase([5], 0, 3, [40])))
        for slow in (Phase(), Phase([20.1]), Phase([5], failed_pages=1)):
            self.assertIn('yalniz tarama', measure.give_advice(slow, Phase([5], 0, 3, [40])))
        for loaded in (Phase([6.7], 0, 3, [40]), Phase([6], 0, 1.4, [40]), Phase([6], 1, 3, [40]), Phase([6], 0, 3, []),
                Phase([6], 0, 3, [120], 1)):
            self.assertIn('yalniz okuma', measure.give_advice(alone, loaded))

    def test_table_is_ascii_and_survives_missing_values(self) -> None:
        table = measure.format_table(Phase([4, 6, 9], 0, 3.21), Phase([7, 8, 12], 1, 1.5, [40, 60]), 7.9)
        self.assertTrue(table.isascii())
        for part in ('| 6.0 sn          | 8.0 sn', '| 9.0 sn          | 12.0 sn', '3.2 GB', '50.0 sn', '60.0 sn', 'Toplam RAM: 7.9 GB'):
            self.assertIn(part, table)
        self.assertIn('n/a', measure.format_table(Phase([4]), None, None))

    def test_phase_counts_failures_and_scans_while_reading(self) -> None:
        scanned = threading.Event()

        class Scan:
            returncode = 0

            def __init__(self, *_: object, **__: object) -> None:
                scanned.set()

            def __enter__(self) -> Scan:
                return self

            def __exit__(self, *_: object) -> None:
                pass

            def communicate(self, timeout: float) -> tuple[str, str]:
                return 'Scanned files: 1\nInfected files: 0\n', ''

        def read(page: object) -> bool:
            self.assertTrue(scanned.wait(5))
            if page == 'crash':
                raise RuntimeError
            return page == 'good'

        with tempfile.TemporaryDirectory() as directory, patch('measure_office_pc.subprocess.Popen', Scan), \
                patch('measure_office_pc.read_peak_gb', return_value=1.2):
            config = measure.make_scan_config(Path(directory))
            phase = measure.run_phase(read, ['good', 'bad', 'crash'], (config, Path(directory) / 'document'))
        self.assertEqual((len(phase.page_seconds), phase.failed_pages, phase.failed_scans), (3, 2, 0))
        self.assertTrue(phase.scan_seconds)
        self.assertEqual(phase.scan_peak_gb, 1.2)

    def test_refuses_while_the_real_scanner_runs(self) -> None:
        with patch('measure_office_pc.importlib.util.find_spec', return_value=object()), patch('builtins.print') as shown, \
                patch('measure_office_pc.find_running', return_value=(True, False)):
            self.assertEqual(measure.main(), 1)
        self.assertIn('Tarayici su an calisiyor', shown.call_args.args[0])


if __name__ == '__main__':
    unittest.main()
