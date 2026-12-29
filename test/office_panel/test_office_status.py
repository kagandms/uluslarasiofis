from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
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
        self.assertEqual(office.describe_reader(lines, NOW), office.Status('running', 'Çalışıyor', 'Son okuma 14:01 (2,1 sn)'))
        lines.append('2026-12-25 14:02:00,1 WARNING link_failed reason=auth_rejected')
        self.assertIn('okuma şifresini reddetti', office.describe_reader(lines, NOW).text)
        lines.append('2026-12-25 14:02:02,1 INFO link_connected')
        self.assertEqual(office.describe_reader(lines, NOW).state, 'running')
        self.assertEqual(office.describe_reader([], NOW).state, 'starting')
        # In a long log the connection line is no longer in the part that is read.
        self.assertEqual(office.describe_reader(lines[1:2], NOW).state, 'running')

    def test_daily_count_needs_a_log_that_reaches_back_to_midnight(self) -> None:
        yesterday = '2026-12-24 18:00:00,1 INFO signature_update_complete'
        scan = '2026-12-25 13:5{}:00,1 INFO scan_result_recorded outcome={} code=x'
        scans = [scan.format(1, 'clean'), scan.format(2, 'failed'), scan.format(3, 'unsafe')]
        self.assertEqual(office.describe_scanner([yesterday, *scans], NOW).detail, 'Son tarama 13:53: zararlı bulundu · Bugün 2 belge')
        self.assertNotIn('Bugün', office.describe_scanner(['cut line', *scans], NOW).detail)
        self.assertNotIn('Bugün', office.describe_scanner([yesterday], NOW).detail)
        read = '2026-12-25 14:01:00,1 INFO read_ok seconds=4.8'
        self.assertEqual(office.describe_reader([yesterday, read, read], NOW).detail, 'Son okuma 14:01 (4,8 sn) · Bugün 2 sayfa')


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

    def test_printer_is_listed_only_where_the_print_agent_is_installed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            agent, startup = root / 'agent', root / 'TopkapiPrintAgent.vbs'
            with patch('office_status.PRINT_AGENT_DIR', agent), patch('office_status.PRINT_AGENT_STARTUP', startup):
                self.assertEqual(office.list_services(root), (SCANNER,))
                (root / 'ocr-link.secret').touch()
                self.assertEqual(office.list_services(root), (SCANNER, office.READER))
                startup.touch()
                self.assertEqual(office.list_services(root), (SCANNER, PRINTER, office.READER))
                startup.unlink()
                agent.mkdir()
                self.assertEqual(office.list_services(root), (SCANNER, PRINTER, office.READER))

    def test_one_failed_start_does_not_keep_the_others_down(self) -> None:
        tried = []

        def start(service: office.Service) -> None:
            tried.append(service.key)
            if service.key != 'ocr':
                raise OSError

        with tempfile.TemporaryDirectory() as directory, patch('office_status.has_print_agent', return_value=True), \
                patch('office_status.start', start):
            root = Path(directory)
            (root / 'ocr-link.secret').touch()
            with self.assertRaisesRegex(RuntimeError, 'start_failed scanner,printer'):
                office.start_missing([], root)
        self.assertEqual(tried, ['scanner', 'printer', 'ocr'])

    def test_switched_off_scanner_is_never_started_and_a_running_one_is_not_hidden(self) -> None:
        with tempfile.TemporaryDirectory() as directory, patch('office_status.start') as start, \
                patch('office_status.run_hidden') as run, patch('office_status.read_log_tail', return_value=[]):
            root = Path(directory)
            (root / 'scanner-off').touch()
            (root / 'ocr-link.secret').touch()
            self.assertEqual(office.start_missing([PRINTER_PY], root), ['ocr'])
            start.assert_called_once_with(office.READER)
            with self.assertRaisesRegex(RuntimeError, 'switched_off'):
                office.restart(SCANNER, lambda: ALL, Mock(), root)
            run.assert_not_called()
            self.assertEqual(office.read_service(SCANNER, [], NOW, root), office.Status('off', 'Bilerek kapalı', 'Açmak için: setup-office-pc.ps1 -Scanner On'))
            self.assertEqual(office.read_service(SCANNER, ALL, NOW, root).state, 'running')
            self.assertEqual(office.read_service(PRINTER, [], NOW, root).state, 'stopped')

    def test_pc_name_comes_from_the_runner_id_file(self) -> None:
        wrong = 'Bilgisayar adı hatalı (runner-id.txt)'
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.assertEqual(office.read_pc_name(root), 'okul-pc-runner-1')
            for content, expected in ((b'okul-pc-runner-2\r\n', 'okul-pc-runner-2'), (b'\xef\xbb\xbfpc_2 \nx', 'pc_2'),
                    (b'', wrong), ('pc-2'.encode('utf-16'), wrong)):
                (root / 'runner-id.txt').write_bytes(content)
                self.assertEqual(office.read_pc_name(root), expected)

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


class PresentationTests(unittest.TestCase):
    def test_overall_sentence(self) -> None:
        fine, off, warning, stopped, starting = (office.Status(state, 'x') for state in ('running', 'off', 'warning', 'stopped', 'starting'))
        for statuses, expected in (([fine, off], ('running', 'Her şey çalışıyor')), ([fine, warning], ('warning', '1 sorun var')),
                ([stopped, warning, starting], ('stopped', '2 sorun var')), ([fine, starting], ('starting', 'Hazırlanıyor')),
                ([off, off], ('off', 'Çalışan servis yok')), ([], ('starting', 'Hazırlanıyor'))):
            self.assertEqual(office.summarize(statuses), expected)

    def test_cards_urge_a_restart_only_for_a_problem(self) -> None:
        card = office.make_card(office.Status('warning', 'Sorun var: internet adresi bulunamadı', 'Son tarama 13:53: temiz'), True)
        self.assertEqual(card, office.Card('warning', 'Sorun var', ('İnternet adresi bulunamadı', 'Son tarama 13:53: temiz'), True, True))
        self.assertEqual(office.make_card(office.Status('running', 'Çalışıyor'), True),
            office.Card('running', 'Çalışıyor', ('Belge bekliyor',), True, False))
        self.assertEqual(office.make_card(office.Status('running', 'Açık, belge bekliyor'), False).lines, ('Açık, belge bekliyor',))
        off = office.make_card(office.Status('off', 'Bilerek kapalı', 'Açmak için: x'), True)
        self.assertEqual((off.pill, off.can_restart, off.urgent), ('Bilerek kapalı', False, False))
        stopped = office.make_card(office.read_service(SCANNER, [], NOW, Path('/none')), True)
        self.assertEqual((stopped.pill, stopped.urgent), ('Durdu', True))

    def test_old_trouble_right_after_a_restart_is_called_starting(self) -> None:
        old = office.Status('warning', 'Sorun var: x')
        self.assertEqual(office.settle(old, NOW - timedelta(seconds=60), NOW).state, 'starting')
        self.assertEqual(office.settle(old, NOW - timedelta(seconds=100), NOW), old)
        self.assertEqual(office.settle(old, None, NOW), old)
        for state in ('running', 'stopped', 'off'):
            self.assertEqual(office.settle(office.Status(state, 'x'), NOW, NOW).state, state)

    def test_low_memory_hint(self) -> None:
        for enough in (None, 1.0, 5.2):
            self.assertEqual(office.describe_memory(enough), '')
        self.assertIn('(0,5 GB)', office.describe_memory(0.52))
        self.assertIn('(0,9 GB)', office.describe_memory(0.99))

    def test_friendly_name(self) -> None:
        self.assertEqual(office.friendly_name('okul-pc-runner-1'), 'Gri Dell PC')
        self.assertEqual(office.friendly_name('okul-pc-runner-2'), 'Ofis Bilgisayarı 2')
        self.assertEqual(office.friendly_name('okul-pc-runner-3'), 'Ofis Bilgisayarı 3')
        self.assertEqual(office.friendly_name('deneme'), 'Ofis Bilgisayarı')


if __name__ == '__main__':
    unittest.main()
