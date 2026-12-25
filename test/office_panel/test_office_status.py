from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'office_panel'))

import office_status as office

NOW = datetime(2026, 12, 25, 14, 10, 0)
SCANNER, PRINTER = office.SERVICES
SCANNER_VBS = office.Process(10, 'wscript.exe', r'wscript.exe "c:\users\x\.uluslarasiofis-scanner\topkapiscanner.vbs"')
SCANNER_PY = office.Process(12, 'python.exe', r'python  scripts\scanner\runner.py')
PRINTER_VBS = office.Process(20, 'wscript.exe', r'wscript.exe "c:\users\x\startup\topkapiprintagent.vbs"')
PRINTER_PY = office.Process(21, 'pythonw.exe', r'"c:\users\x\.topkapi-print-agent\scripts\print_agent\run_production_agent.py"')
ALL = [SCANNER_VBS, SCANNER_PY, PRINTER_VBS, PRINTER_PY]


class LogTests(unittest.TestCase):
    def test_scanner_idle_log_is_healthy_and_shows_the_last_scan(self) -> None:
        status = office.describe_scanner(['=== banner', '2026-12-25 13:53:10,1 INFO scan_result_recorded outcome=clean code=scanned',
            '2026-12-25 13:54:00,1 WARNING runner_iteration_failed; lease_retry_remains_in_D1'], NOW)
        self.assertEqual((status.state, status.text, status.detail), ('running', 'Çalışıyor', 'Son tarama 13:53: temiz'))

    def test_scanner_fresh_warning_is_explained_and_cleared_by_success(self) -> None:
        warning = '2026-12-25 14:09:30,1 WARNING runner_iteration_failed; lease_retry_remains_in_D1'
        self.assertIn('sebep yazılmamış', office.describe_scanner([warning], NOW).text)
        self.assertIn('şifresini reddetti', office.describe_scanner([warning + ' reason=auth_rejected'], NOW).text)
        self.assertIn('imzaları eski', office.describe_scanner(['2026-12-25 14:09:30,1 WARNING engine_health_degraded code=signature_stale'], NOW).text)
        done = '2026-12-25 14:09:50,1 INFO scan_result_recorded outcome=failed code=policy_blocked'
        self.assertEqual(office.describe_scanner([warning, done], NOW).state, 'running')

    def test_printer_needs_a_fresh_ready_heartbeat(self) -> None:
        line = "2026-12-25 14:{}:00,1 [INFO] Heartbeat sent: health={}, printer='x', protocol=3"
        self.assertEqual(office.describe_printer([line.format('09', 'ready')], NOW).state, 'running')
        self.assertIn('yazıcı hazır değil', office.describe_printer([line.format('09', 'unavailable')], NOW).text)
        self.assertIn('bağlanamıyor', office.describe_printer([line.format('05', 'ready')], NOW).text)
        self.assertEqual(office.describe_printer([], NOW).state, 'warning')

    def test_tail_reads_only_the_end_and_survives_a_missing_log(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / 'big.log'
            log.write_bytes(b'x' * 200_000 + b'\nlast \xff line\n')
            lines = office.read_log_tail(log)
            self.assertLessEqual(sum(map(len, lines)), office.LOG_TAIL_BYTES)
            self.assertTrue(lines[-1].startswith('last'))
            self.assertEqual(office.read_log_tail(Path(directory) / 'none.log'), [])


    def test_reader_shows_its_newest_connection_state(self) -> None:
        lines = ['2026-12-25 14:00:00,1 INFO link_connected', '2026-12-25 14:01:00,1 INFO read_ok seconds=2.1']
        self.assertEqual(office.describe_reader(lines, NOW), office.Status('running', 'Çalışıyor', 'Son okuma 14:01'))
        lines.append('2026-12-25 14:02:00,1 WARNING link_failed reason=auth_rejected')
        self.assertIn('okuma şifresini reddetti', office.describe_reader(lines, NOW).text)
        lines.append('2026-12-25 14:02:02,1 INFO link_connected')
        self.assertEqual(office.describe_reader(lines, NOW).state, 'running')
        self.assertEqual(office.describe_reader([], NOW).state, 'warning')


class ProcessTests(unittest.TestCase):
    def test_states_follow_supervisor_and_worker(self) -> None:
        with patch('office_status.read_log_tail', return_value=[]):
            self.assertEqual(office.read_service(SCANNER, ALL, NOW).state, 'running')
            self.assertIn('kendiliğinden', office.read_service(SCANNER, [SCANNER_VBS], NOW).text)
            self.assertEqual(office.read_service(SCANNER, [PRINTER_VBS, PRINTER_PY], NOW).state, 'stopped')

    def test_process_list_accepts_one_row_and_rejects_silence(self) -> None:
        row = {'ProcessId': 5, 'Name': 'WScript.exe', 'CommandLine': 'C:/A/TopkapiScanner.vbs'}
        with patch('office_status.run_hidden', return_value=Mock(returncode=0, stdout=json.dumps(row))):
            self.assertEqual(office.list_processes(), [office.Process(5, 'wscript.exe', r'c:\a\topkapiscanner.vbs')])
        with patch('office_status.run_hidden', return_value=Mock(returncode=0, stdout='')), self.assertRaises(RuntimeError):
            office.list_processes()

    def test_restart_stops_only_that_service_supervisor_first_then_starts_once(self) -> None:
        printer_only = [PRINTER_VBS, PRINTER_PY]
        snapshots = iter([ALL, [SCANNER_PY, *printer_only], printer_only, printer_only, ALL])
        with patch('office_status.run_hidden', return_value=Mock(returncode=0)) as run:
            office.restart(SCANNER, lambda: next(snapshots), Mock())
        self.assertEqual([call.args[0] for call in run.call_args_list], [
            ('taskkill', '/PID', '10', '/T', '/F'), ('taskkill', '/PID', '12', '/T', '/F'), SCANNER.start])

    def test_restart_never_starts_a_second_copy(self) -> None:
        with patch('office_status.run_hidden', return_value=Mock(returncode=1)), patch('office_status.start') as start, \
                self.assertRaisesRegex(RuntimeError, 'stop_failed'):
            office.restart(SCANNER, lambda: ALL, Mock())
        start.assert_not_called()

    def test_restart_reports_a_service_that_did_not_come_back(self) -> None:
        with patch('office_status.run_hidden', return_value=Mock(returncode=0)), self.assertRaisesRegex(RuntimeError, 'start_failed'):
            office.restart(SCANNER, lambda: [], Mock())

    def test_ensure_starts_only_fully_missing_services(self) -> None:
        with patch('office_status.start') as start:
            self.assertEqual(office.start_missing(ALL), [])
            self.assertEqual(office.start_missing([SCANNER_PY, PRINTER_VBS]), [])
            start.assert_not_called()
            self.assertEqual(office.start_missing([PRINTER_PY]), ['scanner'])
            start.assert_called_once_with(SCANNER)

    def test_reader_is_managed_only_after_it_is_set_up(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch('office_status.start') as start:
            root = Path(directory)
            self.assertEqual(office.start_missing(ALL, root), [])
            (root / 'ocr-link.secret').touch()
            self.assertEqual(office.start_missing(ALL, root), ['ocr'])
            start.assert_called_once_with(office.READER)
        self.assertTrue(office.READER_SCRIPT.exists())

    def test_ocr_states(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertEqual(office.read_ocr([], root).state, 'off')
            (root / 'ocr-enabled').touch()
            self.assertEqual(office.read_ocr([], root).state, 'warning')
            python = root / 'ocr-venv/Scripts/python.exe'
            python.parent.mkdir(parents=True)
            python.touch()
            self.assertIn('bekliyor', office.read_ocr([], root).text)


if __name__ == '__main__':
    unittest.main()
