"""Listens for the staff screen's fixed start and stop commands and reports this PC's services. Runs in the OCR virtual environment.

It has its own connection, so switching the scanner or the reader off never cuts it. It accepts only the pairs in SERVICES x ACTIONS and
sends only fixed codes, versions and times: never a secret, document, user, path, address or log text.
"""
from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path

import office_status as office

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / 'scripts/scanner'))

from ocr_link import KEEP_ALIVE_SECONDS, MAX_RETRY_SECONDS, MIN_RETRY_SECONDS, SILENT_LINK_SECONDS, describe_link_failure, lock_single_instance
from scanner_config import read_secret

LOGGER = logging.getLogger('office_agent')
DEFAULT_URL = 'wss://goc-okuma.topkapiuni.workers.dev/control'
SERVICES = {'scanner': office.SERVICES[0], 'reader': office.READER, 'printer': office.SERVICES[1]}
ACTIONS = ('start', 'stop')
MAX_COMMAND_AGE_MS = 30_000
CHECK_SECONDS = 120
UPDATE_CHECK_SECONDS = 86_400
STATES = {office.RUNNING: 'running', office.WARNING: 'problem', office.STOPPED: 'stopped', office.OFF: 'off', office.STARTING: 'starting'}
OFFICE_FOLDERS = ('scripts/scanner', 'scripts/office_panel', 'scripts/print_agent')
PRINT_FILES = ('print_agent.py', 'run_production_agent.py')


def format_utc(moment: datetime | None) -> str | None:
    """The logs hold local time; the portal expects UTC."""
    return moment.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ') if moment else None


def run_git(*arguments: str, timeout: int = 20) -> str | None:
    """Ask Git about this folder without ever opening a login window; None when it cannot answer."""
    try:
        completed = subprocess.run(('git', '-C', str(REPO_ROOT), *arguments), capture_output=True, text=True, encoding='utf-8',
            errors='replace', timeout=timeout, check=False, creationflags=office.NO_WINDOW, stdin=subprocess.DEVNULL,
            env={**os.environ, 'GIT_TERMINAL_PROMPT': '0', 'GCM_INTERACTIVE': 'never'})
    except (OSError, subprocess.TimeoutExpired):
        return None
    return completed.stdout.strip() if completed.returncode == 0 else None


def read_program() -> tuple[str | None, str | None]:
    """Return the short commit this folder stands on and its time."""
    match = re.fullmatch(r'([0-9a-f]{7,12}) (\d+)', run_git('log', '-1', '--abbrev=7', '--format=%h %ct') or '')
    return (match[1], format_utc(datetime.fromtimestamp(int(match[2]), timezone.utc))) if match else (None, None)


def check_update() -> str:
    """Look, without installing anything, whether newer office programs were published."""
    if run_git('fetch', '--quiet', 'origin', 'production', timeout=60) is None:
        return 'unknown'
    count = run_git('rev-list', '--count', 'HEAD..FETCH_HEAD', '--', *OFFICE_FOLDERS)
    return 'unknown' if count is None or not count.isdigit() else ('available' if int(count) else 'none')


def compare_print_program() -> str | None:
    """The print agent runs from its own copy; tell whether that copy equals this folder's."""
    if not office.has_print_agent():
        return None
    try:
        same = all((office.PRINT_AGENT_DIR / 'scripts/print_agent' / name).read_bytes().replace(b'\r\n', b'\n')
            == (REPO_ROOT / 'scripts/print_agent' / name).read_bytes().replace(b'\r\n', b'\n') for name in PRINT_FILES)
    except OSError:
        return None
    return 'same' if same else 'different'


def read_services(processes: list[office.Process], now: datetime, state_dir: Path = office.STATE_DIR) -> dict[str, dict]:
    """Describe each service with fixed codes. A PC without the print agent has no printer entry."""
    services = {}
    for name, service in SERVICES.items():
        if name == 'printer' and not office.has_print_agent():
            continue
        missing = '' if office.find_workers(service, processes) else office.find_missing_part(service, state_dir)
        if missing:
            services[name] = {'state': 'absent', 'reason': missing, 'last_at': None, 'today': None}
            continue
        status = office.read_service(service, processes, now, state_dir)
        services[name] = {'state': STATES[status.state], 'reason': status.reason or None, 'last_at': format_utc(status.last), 'today': status.today}
    return services


class Agent:
    """One connection's rules: which commands count, and what is told about this PC."""

    def __init__(self, clock: Callable[[], float] = time.monotonic, state_dir: Path = office.STATE_DIR) -> None:
        self.clock, self.state_dir = clock, state_dir
        self.program = read_program()
        self.update, self.update_checked_at = 'unknown', None
        self.server_offset_ms, self.connected_at_ms = 0.0, 0
        self.seen: set[str] = set()

    def greet(self, message: str) -> None:
        """Take over the relay's clock, so a wrong Windows clock can neither keep an old command alive nor refuse a new one."""
        value = json.loads(message)
        if value.get('type') != 'hello' or type(value.get('now')) is not int:
            raise ValueError('hello_invalid')
        self.connected_at_ms = value['now']
        self.server_offset_ms = value['now'] - self.clock() * 1000

    def read_command(self, message: str) -> tuple[str, str, str, bool] | None:
        """Return (id, service, action, is_valid) for a well-formed new command; anything else is ignored."""
        try:
            value = json.loads(message)
        except ValueError:
            return None
        if not isinstance(value, dict) or set(value) != {'type', 'id', 'service', 'action', 'issued_at', 'expires_at'} or value['type'] != 'command':
            return None
        job, service, action, issued, expires = (value[key] for key in ('id', 'service', 'action', 'issued_at', 'expires_at'))
        if not all(isinstance(item, str) for item in (job, service, action)) or type(issued) is not int or type(expires) is not int:
            return None
        if not re.fullmatch(r'[0-9a-f-]{36}', job) or service not in SERVICES or action not in ACTIONS or job in self.seen:
            return None
        self.seen.add(job)
        now = self.clock() * 1000 + self.server_offset_ms
        # Issued before this connection means it was sent to an older one: a repeated or delayed command.
        is_valid = self.connected_at_ms <= issued and now <= expires <= issued + MAX_COMMAND_AGE_MS
        return job, service, action, is_valid

    def carry_out(self, name: str, action: str) -> str:
        """Return done, pending, absent or failed: what was seen in the process list, not what was asked for."""
        service = SERVICES[name]
        if name == 'printer' and not office.has_print_agent():
            return 'absent'
        try:
            if action == 'stop':
                office.turn_off(service, state_dir=self.state_dir)
                return 'done'
            if office.find_missing_part(service, self.state_dir):
                return 'absent'
            return 'done' if office.turn_on(service, state_dir=self.state_dir) else 'pending'
        except Exception:
            return 'failed'

    def look_for_update(self) -> None:
        self.update = check_update()

    def make_report(self) -> dict:
        now = self.clock()
        if self.update_checked_at is None or now - self.update_checked_at >= UPDATE_CHECK_SECONDS:
            self.update_checked_at = now
            # The network may be slow, and a command must not wait for it. The next report carries the answer.
            threading.Thread(target=self.look_for_update, daemon=True).start()
        return {'services': read_services(office.list_processes(), datetime.now(), self.state_dir), 'program': self.program[0],
            'program_at': self.program[1], 'update': self.update, 'print_program': compare_print_program()}


def make_safe_report(agent: Agent) -> dict | None:
    """Windows sometimes gives no process list; then the portal keeps the last report."""
    try:
        return agent.make_report()
    except Exception as error:
        LOGGER.warning('report_failed reason=%s', type(error).__name__)
        return None


class ProgramChanged(Exception):
    """The folder was updated; the supervisor starts the new version."""


def serve(socket, agent: Agent, read_version: Callable[[], tuple] = read_program) -> None:
    """Answer commands until the connection ends; raises TimeoutError when the relay stops answering keep-alives."""
    agent.greet(socket.recv(timeout=20))
    clock = agent.clock
    last_heard, next_ping, next_check, sent = clock(), clock(), clock(), None
    while True:
        if clock() >= next_check:
            if read_version()[0] not in (None, agent.program[0]):
                raise ProgramChanged
            report = make_safe_report(agent)
            if report and report != sent:
                socket.send(json.dumps({'type': 'report', 'report': report}))
                sent = report
            next_check = clock() + CHECK_SECONDS
        if clock() >= next_ping:
            socket.send('ping')
            next_ping = clock() + KEEP_ALIVE_SECONDS
        try:
            message = socket.recv(timeout=max(0.1, min(next_ping, next_check) - clock()))
        except TimeoutError:
            if clock() - last_heard > SILENT_LINK_SECONDS:
                raise
            continue
        last_heard = clock()
        command = agent.read_command(message) if isinstance(message, str) and message != 'pong' else None
        if command is None:
            continue
        job, name, action, is_valid = command
        outcome = agent.carry_out(name, action) if is_valid else 'failed'
        LOGGER.info('command service=%s action=%s outcome=%s', name, action, outcome if is_valid else 'expired')
        sent = make_safe_report(agent) or sent
        socket.send(json.dumps({'type': 'result', 'id': job, 'outcome': outcome, 'report': sent}))
        # Carrying it out takes time, so count from the end of the work.
        last_heard = clock()


def run(url: str, secret: str, agent: Agent, sleep: Callable[[float], None] = time.sleep) -> None:
    """Stay connected; wait longer after each failed attempt, up to a minute."""
    from websockets.sync.client import connect
    delay = MIN_RETRY_SECONDS
    while True:
        try:
            with connect(url, additional_headers={'Authorization': f'Bearer {secret}'}, user_agent_header='UluslararasiOfisYonetim/1.0',
                    open_timeout=20, close_timeout=5, max_size=4_000, compression=None, ping_interval=None) as socket:
                LOGGER.info('control_connected')
                delay = MIN_RETRY_SECONDS
                serve(socket, agent)
        except ProgramChanged:
            raise
        except Exception as error:
            LOGGER.warning('control_failed reason=%s', describe_link_failure(error))
        sleep(delay)
        delay = min(delay * 2, MAX_RETRY_SECONDS)


def main() -> int:
    """Exit code 0 ends the supervisor too: another copy runs, or the listener is not switched on here."""
    state = office.STATE_DIR
    if not (state / office.CONTROL_MARKER).exists():
        return 0
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s',
        handlers=[RotatingFileHandler(state / 'office-agent.log', maxBytes=1_000_000, backupCount=1, encoding='utf-8')])
    logging.getLogger('websockets').setLevel(logging.CRITICAL)
    lock = lock_single_instance(state / 'office-agent.lock')
    if lock is None:
        return 0
    try:
        url = os.environ.get('OFFICE_CONTROL_URL', DEFAULT_URL)
        if not url.startswith('wss://') and not url.startswith('ws://127.0.0.1:'):
            raise ValueError('url_invalid')
        run(url, read_secret(state / 'ocr-link.secret'), Agent())
    except ProgramChanged:
        LOGGER.info('program_changed')
    except Exception as error:
        LOGGER.error('control_stopped reason=%s', type(error).__name__)
    return 1


if __name__ == '__main__':
    sys.exit(main())
