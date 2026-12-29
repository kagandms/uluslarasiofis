"""The staff screen's listener: which commands count, what is really checked, and what leaves the PC."""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'office_panel'))

import office_agent as agent_module
import office_status as office

NOW = datetime(2026, 12, 28, 14, 10, 0)
SCANNER, PRINTER = office.SERVICES
JOB = 'a' * 8 + '-' + 'b' * 27
SERVER_NOW = 1_800_000_000_000


def command(**changes) -> str:
    return json.dumps({'type': 'command', 'id': JOB, 'service': 'scanner', 'action': 'stop', 'issued_at': SERVER_NOW + 1000,
        'expires_at': SERVER_NOW + 31_000, **changes})


class FakeWindows:
    """Processes that react to taskkill and to starting, as far as the test allows."""

    def __init__(self, *running: office.Service, stubborn: bool = False, broken: bool = False) -> None:
        self.running, self.stubborn, self.broken = {item.key for item in running}, stubborn, broken
        self.supervised = set(self.running)
        self.started: list[str] = []
        self.killed: list[int] = []

    def list(self) -> list[office.Process]:
        found = []
        for index, service in enumerate((*office.SERVICES, office.READER)):
            if service.key in self.supervised:
                found.append(office.Process(index * 10 + 1, 'wscript.exe', f'wscript.exe "{service.supervisor}"'))
            if service.key in self.running:
                found.append(office.Process(index * 10 + 2, 'pythonw.exe', f'python {service.worker}'))
        return found

    def hidden(self, arguments: tuple[str, ...], timeout: int = 30) -> SimpleNamespace:
        if arguments[0] == 'taskkill':
            self.killed.append(int(arguments[2]))
        if arguments[0] == 'taskkill' and not self.stubborn:
            service = (*office.SERVICES, office.READER)[int(arguments[2]) // 10]
            self.supervised.discard(service.key)
            self.running.discard(service.key)
        return SimpleNamespace(returncode=0, stdout='')

    def start(self, service: office.Service) -> None:
        self.started.append(service.key)
        self.supervised.add(service.key)
        if not self.broken:
            self.running.add(service.key)


class AgentTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.state = Path(folder.name)
        self.clock = SimpleNamespace(now=50.0)
        for target, value in (('office_agent.read_program', lambda: ('e85299b', '2026-12-28T09:00:00Z')), ('office_agent.check_update', lambda: 'none'),
                ('office_status.read_log_tail', lambda _: []), ('office_status.has_print_agent', lambda: True), ('time.sleep', lambda _: None),
                ('office_status.shutil.which', lambda name: name)):
            patcher = patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        (self.state / 'scanner.secret').touch()

    def make(self, windows: FakeWindows) -> agent_module.Agent:
        for target, value in (('list_processes', windows.list), ('run_hidden', windows.hidden), ('start', windows.start)):
            patcher = patch.object(office, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        # The functions captured the real process list as a default value.
        for name in ('stop', 'restart', 'turn_on', 'turn_off'):
            function = getattr(office, name)
            defaults = tuple(windows.list if value is ORIGINAL_LIST else (lambda _: None) if value is ORIGINAL_SLEEP else value for value in function.__defaults__)
            patcher = patch.object(function, '__defaults__', defaults)
            patcher.start()
            self.addCleanup(patcher.stop)
        agent = agent_module.Agent(lambda: self.clock.now, self.state)
        agent.greet(json.dumps({'type': 'hello', 'now': SERVER_NOW}))
        return agent

    def test_only_fixed_fresh_and_new_commands_count(self) -> None:
        agent = self.make(FakeWindows())
        for text in ('', '[]', 'pong', command(service='cmd'), command(action='restart'), command(service='control'), command(id='../x'), command(id=None),
                command(service=['scanner']), command(issued_at='1'), command(expires_at=True), command(path='C:/x'), command(type='run')):
            self.assertIsNone(agent.read_command(text), text)
        self.clock.now += 5
        self.assertEqual(agent.read_command(command()), (JOB, 'scanner', 'stop', True))
        self.assertIsNone(agent.read_command(command()), 'the same command again')

        def is_valid(**changes) -> bool:
            agent.seen.clear()
            return agent.read_command(command(**changes))[3]
        self.assertFalse(is_valid(issued_at=SERVER_NOW - 1), 'sent to an older connection')
        self.assertFalse(is_valid(expires_at=SERVER_NOW + 60_000), 'longer than allowed')
        self.clock.now += 30
        self.assertFalse(is_valid(), 'expired')

    def test_stop_and_start_answer_only_with_what_was_seen(self) -> None:
        windows = FakeWindows(SCANNER, PRINTER, office.READER)
        agent = self.make(windows)
        for name, service in agent_module.SERVICES.items():
            self.assertEqual(agent.carry_out(name, 'stop'), 'done')
            self.assertNotIn(service.key, windows.running)
            self.assertEqual(office.read_service(service, windows.list(), NOW, self.state).state, office.OFF)
        self.assertEqual({path.name for path in self.state.iterdir()} - {'scanner.secret'}, {'scanner-off', 'reader-off', 'printer-off'})
        # Neither the 5-minute check nor a reboot (an empty process list) brings them back.
        (self.state / 'ocr-link.secret').touch()
        self.assertEqual(office.start_missing(windows.list(), self.state), [])

        self.assertEqual(agent.carry_out('reader', 'start'), 'done')
        self.assertEqual(windows.started, ['ocr'])
        self.assertEqual(agent.carry_out('reader', 'start'), 'done')
        self.assertEqual(windows.started, ['ocr'], 'a healthy service is left alone')
        self.assertFalse((self.state / 'reader-off').exists())

    def test_closing_one_service_ends_only_its_own_processes(self) -> None:
        windows = FakeWindows()
        agent = self.make(windows)
        for index, name in enumerate(('scanner', 'printer', 'reader')):
            windows.running = {'scanner', 'printer', 'ocr'}
            windows.supervised, windows.killed = set(windows.running), []
            self.assertEqual(agent.carry_out(name, 'stop'), 'done')
            self.assertEqual(windows.killed, [index * 10 + 1, index * 10 + 2])
            self.assertEqual(len(windows.running), 2)
        # The listener is the parent of what it started, so ending its tree would end those services too.
        with self.assertRaises(ValueError):
            office.stop(office.CONTROL, lambda: [])

    def test_a_program_that_stays_or_never_comes_is_not_reported_as_done(self) -> None:
        windows = FakeWindows(SCANNER, stubborn=True)
        agent = self.make(windows)
        self.assertEqual(agent.carry_out('scanner', 'stop'), 'failed')
        windows.stubborn, windows.broken = False, True
        windows.running.clear()
        windows.supervised.clear()
        self.assertEqual(agent.carry_out('scanner', 'start'), 'pending', 'its loop runs, the program was not seen')
        with patch.object(office, 'start', side_effect=RuntimeError('start_failed')):
            windows.supervised.clear()
            self.assertEqual(agent.carry_out('scanner', 'start'), 'failed')

    def test_a_faulty_service_is_restarted(self) -> None:
        windows = FakeWindows(PRINTER)
        # No heartbeat in the log: the print agent runs but does not reach the portal.
        self.assertEqual(self.make(windows).carry_out('printer', 'start'), 'done')
        self.assertEqual(windows.started, ['printer'])

    def test_a_scanner_without_its_secret_or_clamav_is_absent_and_never_started(self) -> None:
        windows = FakeWindows()
        agent = self.make(windows)
        with patch('office_status.shutil.which', return_value=None), patch.dict('os.environ', {'ProgramFiles': str(self.state)}):
            self.assertEqual(agent.carry_out('scanner', 'start'), 'absent')
            self.assertEqual(agent_module.read_services([], NOW, self.state)['scanner']['reason'], 'antivirus_missing')
        (self.state / 'scanner.secret').unlink()
        (self.state / 'scanner-off').touch()
        self.assertEqual(agent.carry_out('scanner', 'start'), 'absent')
        self.assertTrue((self.state / 'scanner-off').exists())
        self.assertEqual(windows.started, [])
        self.assertEqual(agent_module.read_services([], NOW, self.state)['scanner'], {'state': 'absent', 'reason': 'secret_missing', 'last_at': None, 'today': None})
        with patch('office_status.has_print_agent', return_value=False):
            self.assertEqual(agent.carry_out('printer', 'start'), 'absent')
            self.assertNotIn('printer', agent_module.read_services([], NOW, self.state))

    def test_the_setup_script_and_the_screen_share_one_marker(self) -> None:
        script = (Path(__file__).resolve().parents[2] / 'scripts/scanner/setup-office-pc.ps1').read_text()
        self.assertIn(f"'{SCANNER.off_marker}'", script)
        (self.state / 'scanner-off').touch()
        windows = FakeWindows()
        self.assertEqual(self.make(windows).carry_out('scanner', 'start'), 'done')
        self.assertFalse((self.state / 'scanner-off').exists())

    def test_reasons_are_codes_the_portal_knows(self) -> None:
        shared = (Path(__file__).resolve().parents[2] / 'src/shared/officeControl.js').read_text()
        stamp = '2026-12-28 14:09:50,1 '
        for describe, line in ((office.describe_scanner, 'WARNING runner_iteration_failed reason=C:/x/secret.pdf'), (office.describe_scanner, 'WARNING signature_update_failed reason=x'),
                (office.describe_scanner, 'WARNING engine_health_degraded code=signature_stale'), (office.describe_reader, 'WARNING link_failed reason=http_500'),
                (office.describe_reader, 'ERROR link_stopped reason=ValueError'), (office.describe_printer, 'x'), *((office.describe_scanner, f'WARNING runner_iteration_failed reason={code}') for code in office.REASONS)):
            reason = describe([stamp + line], NOW).reason
            self.assertTrue(reason)
            self.assertIn(f"'{reason}'", shared)

    def test_a_report_holds_nothing_but_codes_versions_and_times(self) -> None:
        log = ['2026-12-28 13:00:00,1 INFO scan_result_recorded outcome=clean code=scanned C:/Users/someone/name.pdf', '2026-12-28 14:09:50,1 WARNING link_failed reason=10.0.0.1']
        agent = self.make(FakeWindows(SCANNER, PRINTER, office.READER))
        with patch('office_status.read_log_tail', return_value=log):
            report = agent.make_report()
        self.assertEqual(set(report), {'services', 'program', 'program_at', 'update', 'print_program'})
        self.assertTrue(all(set(item) == {'state', 'reason', 'last_at', 'today'} for item in report['services'].values()))
        self.assertRegex(report['services']['scanner']['last_at'], r'^2026-12-28T\d\d:00:00Z$')
        for private in ('someone', 'name.pdf', '10.0.0.1', 'secret'):
            self.assertNotIn(private, json.dumps(report))

    def test_the_connection_answers_after_the_work_and_restarts_after_an_update(self) -> None:
        windows, clock, sent = FakeWindows(SCANNER), self.clock, []
        agent = self.make(windows)
        events = [json.dumps({'type': 'hello', 'now': SERVER_NOW}), 'pong', command(), command()]

        def recv(timeout: float) -> str:
            if events:
                return events.pop(0)
            clock.now += timeout
            raise TimeoutError
        socket = SimpleNamespace(recv=recv, send=lambda text: sent.append(text if text == 'ping' else json.loads(text)))
        with self.assertRaises(TimeoutError):
            agent_module.serve(socket, agent, lambda: ('e85299b', None))
        results = [item for item in sent if item != 'ping' and item['type'] == 'result']
        self.assertEqual([(item['id'], item['outcome'], item['report']['services']['scanner']['state']) for item in results], [(JOB, 'done', 'off')])
        self.assertEqual(sent[0]['type'], 'report')
        events[:] = [json.dumps({'type': 'hello', 'now': SERVER_NOW})]
        with self.assertRaises(agent_module.ProgramChanged):
            agent_module.serve(socket, agent, lambda: ('1111111', None))

    def test_the_listener_starts_only_where_it_was_switched_on(self) -> None:
        windows = FakeWindows(SCANNER, PRINTER, office.READER)
        self.make(windows)
        self.assertEqual(office.start_missing(windows.list(), self.state), [])
        (self.state / office.CONTROL_MARKER).touch()
        self.assertEqual(office.start_missing(windows.list(), self.state), ['control'])


ORIGINAL_LIST, ORIGINAL_SLEEP = office.list_processes, __import__('time').sleep

if __name__ == '__main__':
    unittest.main()
