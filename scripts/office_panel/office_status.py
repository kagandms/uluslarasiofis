"""Reads and restarts the office PC services (scanner, print agent, local OCR). Never reads a secret or a document."""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path

HOME = Path(os.environ.get('USERPROFILE') or Path.home())
STATE_DIR = HOME / '.uluslarasiofis-scanner'
STARTUP_DIR = Path(os.environ.get('APPDATA') or HOME) / 'Microsoft/Windows/Start Menu/Programs/Startup'
LOG_TAIL_BYTES = 65_536
PRINT_HEARTBEAT_LIMIT = timedelta(minutes=3)
# A cut-off scanner repeats its warning at least every 40 seconds; an idle healthy one logs nothing.
SCANNER_WARNING_WINDOW = timedelta(seconds=90)
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

RUNNING, WARNING, STOPPED, OFF = 'running', 'warning', 'stopped', 'off'

REASONS = {
    'auth_rejected': 'portal tarayıcı şifresini reddetti', 'dns_failed': 'internet adresi bulunamadı',
    'connection_failed': 'bağlantı kesildi', 'timeout': 'portal zamanında yanıt vermedi',
    'tls_failed': 'güvenli bağlantı kurulamadı', 'rate_limited': 'portal istek sınırına ulaştı',
    'lease_expired': 'işin süresi doldu, yeniden denenecek', 'local_file_error': 'bilgisayarda dosya hatası',
}
SCAN_RESULTS = {'clean': 'temiz', 'unsafe': 'zararlı bulundu', 'failed': 'taranamadı veya reddedildi'}


@dataclass(frozen=True)
class Service:
    key: str
    title: str
    supervisor: str
    worker: str
    log: Path
    start: tuple[str, ...]


SERVICES = (
    Service('scanner', 'Belge tarama', 'topkapiscanner.vbs', r'scanner\runner.py', STATE_DIR / 'scanner.log',
        ('schtasks', '/Run', '/TN', 'TopkapiScanner')),
    Service('printer', 'Yazdırma', 'topkapiprintagent.vbs', 'run_production_agent.py',
        HOME / '.topkapi-print-agent/scripts/print_agent/agent_production.log',
        ('wscript.exe', str(STARTUP_DIR / 'TopkapiPrintAgent.vbs'))),
)

# The instant reading link. It counts as switched on once its secret file exists; the file itself is never opened here.
READER_SCRIPT = Path(__file__).resolve().parents[1] / 'scanner/TopkapiOkuma.vbs'
READER = Service('ocr', 'Belge okuma', 'topkapiokuma.vbs', 'ocr_link.py', STATE_DIR / 'ocr-link.log',
    ('wscript.exe', str(READER_SCRIPT)))


def list_services(state_dir: Path = STATE_DIR) -> tuple[Service, ...]:
    return (*SERVICES, READER) if (state_dir / 'ocr-link.secret').exists() else SERVICES


@dataclass(frozen=True)
class Process:
    pid: int
    name: str
    command: str


@dataclass(frozen=True)
class Status:
    state: str
    text: str
    detail: str = ''


def run_hidden(command: tuple[str, ...], timeout: int = 30) -> subprocess.CompletedProcess[str]:
    """Run one command without flashing a console window."""
    return subprocess.run(command, capture_output=True, text=True, encoding='utf-8', errors='replace',
        timeout=timeout, check=False, creationflags=NO_WINDOW)


def list_processes() -> list[Process]:
    """List this PC's script processes; raises RuntimeError when Windows gives no answer."""
    query = ("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process -Filter "
        "\"Name='wscript.exe' OR Name='python.exe' OR Name='pythonw.exe' OR Name='powershell.exe'\" | "
        "Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress")
    completed = run_hidden(('powershell.exe', '-NoProfile', '-Command', query))
    # The query itself is a powershell.exe process, so an empty answer means the query failed.
    if completed.returncode != 0 or not completed.stdout.strip():
        raise RuntimeError('process_list_failed')
    rows = json.loads(completed.stdout)
    return [Process(int(row['ProcessId']), str(row['Name']).lower(), str(row['CommandLine'] or '').lower().replace('/', '\\'))
        for row in (rows if isinstance(rows, list) else [rows])]


def find_supervisors(service: Service, processes: list[Process]) -> list[Process]:
    return [item for item in processes if item.name == 'wscript.exe' and service.supervisor in item.command]


def find_workers(service: Service, processes: list[Process]) -> list[Process]:
    return [item for item in processes if item.name.startswith('python') and service.worker in item.command]


def read_log_tail(path: Path) -> list[str]:
    """Return the last complete log lines, or none when the log cannot be read."""
    try:
        with path.open('rb') as log:
            log.seek(max(0, path.stat().st_size - LOG_TAIL_BYTES))
            return log.read().decode('utf-8', errors='replace').splitlines()
    except OSError:
        return []


def parse_time(line: str) -> datetime | None:
    try:
        return datetime.strptime(line[:19], '%Y-%m-%d %H:%M:%S')
    except ValueError:
        return None


def format_when(moment: datetime, now: datetime) -> str:
    return moment.strftime('%H:%M' if moment.date() == now.date() else '%d.%m %H:%M')


def describe_scanner(lines: list[str], now: datetime) -> Status:
    """Turn the newest scanner log lines into one sentence; a warning counts only until something succeeds after it."""
    last_scan, problem = '', ''
    for line in lines:
        moment = parse_time(line)
        if moment is None:
            continue
        result = re.search(r'scan_result_recorded outcome=(\w+)', line)
        if result:
            last_scan = f'Son tarama {format_when(moment, now)}: {SCAN_RESULTS.get(result[1], result[1])}'
        if result or 'signature_update_complete' in line:
            problem = ''
        elif re.search(r'runner_iteration_failed|signature_update_failed|engine_health_degraded|runner_stopped', line):
            reason = re.search(r'reason=(\w+)', line)
            text = REASONS.get(reason[1], reason[1]) if reason else 'sebep yazılmamış'
            if 'signature_update_failed' in line:
                text = 'virüs imzası güncellenemedi'
            elif 'signature_stale' in line:
                text = 'virüs imzaları eski'
            elif 'engine_unavailable' in line:
                text = 'virüs tarama programı açılamadı'
            problem = text if now - moment <= SCANNER_WARNING_WINDOW else ''
    if problem:
        return Status(WARNING, f'Sorun var: {problem}', last_scan)
    return Status(RUNNING, 'Çalışıyor', last_scan)


def describe_printer(lines: list[str], now: datetime) -> Status:
    """The print agent logs a heartbeat regularly, so silence is a problem even while its process exists."""
    for line in reversed(lines):
        moment = parse_time(line)
        if moment is None or 'Heartbeat sent:' not in line:
            continue
        detail = f'Son bağlantı {format_when(moment, now)}'
        if now - moment > PRINT_HEARTBEAT_LIMIT:
            return Status(WARNING, 'Sorun var: portala bağlanamıyor', detail)
        if 'health=ready' not in line:
            return Status(WARNING, 'Sorun var: yazıcı hazır değil (kapalı, kâğıt veya ağ)', detail)
        return Status(RUNNING, 'Çalışıyor', detail)
    return Status(WARNING, 'Sorun var: portala henüz bağlanmadı')


def describe_reader(lines: list[str], now: datetime) -> Status:
    """The link writes a line whenever it connects or fails, so the newest of those is its present state."""
    status, last_read = Status(WARNING, 'Hazırlanıyor'), ''
    for line in lines:
        moment = parse_time(line)
        if moment is None:
            continue
        reason = re.search(r'reason=(\w+)', line)
        if 'read_ok' in line:
            last_read = f'Son okuma {format_when(moment, now)}'
        elif 'engine_ready' in line:
            status = Status(WARNING, 'Hazırlanıyor')
        elif 'link_connected' in line:
            status = Status(RUNNING, 'Çalışıyor')
        elif reason and 'link_failed' in line:
            text = 'portal okuma şifresini reddetti' if reason[1] == 'auth_rejected' else REASONS.get(reason[1], reason[1])
            status = Status(WARNING, f'Sorun var: {text}')
        elif reason and 'link_stopped' in line:
            status = Status(WARNING, f'Sorun var: program açılamadı ({reason[1]})')
    return Status(status.state, status.text, last_read)


DESCRIBERS = {'scanner': describe_scanner, 'printer': describe_printer, 'ocr': describe_reader}


def read_service(service: Service, processes: list[Process], now: datetime) -> Status:
    if find_workers(service, processes):
        return DESCRIBERS[service.key](read_log_tail(service.log), now)
    if find_supervisors(service, processes):
        return Status(WARNING, 'Kapandı, kendiliğinden yeniden açılıyor')
    return Status(STOPPED, 'Çalışmıyor')


def read_ocr(processes: list[Process], state_dir: Path = STATE_DIR) -> Status:
    """Local OCR is started by the scanner when needed, so an idle engine is not a fault."""
    if not (state_dir / 'ocr-enabled').exists():
        return Status(OFF, 'Kapalı')
    if not (state_dir / 'ocr-venv/Scripts/python.exe').exists():
        return Status(WARNING, 'Sorun var: açık ama kurulu değil')
    if any('ocr_worker.py' in item.command for item in processes):
        return Status(RUNNING, 'Çalışıyor')
    return Status(RUNNING, 'Açık, belge bekliyor')


def start(service: Service) -> None:
    """Start a service through its own supervisor; raises RuntimeError when Windows refuses."""
    if service.start[0] == 'schtasks':
        if run_hidden(service.start).returncode != 0:
            raise RuntimeError('start_failed')
        return
    if not Path(service.start[1]).exists():
        raise RuntimeError('start_failed')
    subprocess.Popen(service.start, creationflags=NO_WINDOW)


def wait_until(check: Callable[[], bool], sleep: Callable[[float], None], attempts: int = 8) -> bool:
    """Windows ends and starts processes with a delay, so look again for a few seconds before giving up."""
    for attempt in range(attempts):
        if check():
            return True
        if attempt < attempts - 1:
            sleep(1)
    return False


def restart(
    service: Service,
    processes: Callable[[], list[Process]] = list_processes,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Stop exactly this service (supervisor first, so it cannot respawn), check that it is gone, then start it once."""
    def is_gone() -> bool:
        now = processes()
        return not find_supervisors(service, now) and not find_workers(service, now)

    current = processes()
    for item in find_supervisors(service, current) + find_workers(service, current):
        run_hidden(('taskkill', '/PID', str(item.pid), '/T', '/F'))
    if not wait_until(is_gone, sleep):
        raise RuntimeError('stop_failed')
    start(service)
    if not wait_until(lambda: bool(find_supervisors(service, processes())), sleep):
        raise RuntimeError('start_failed')


def start_missing(processes: list[Process], state_dir: Path = STATE_DIR) -> list[str]:
    """Start only services with neither supervisor nor worker, so a second copy can never run beside the first."""
    started = []
    for service in list_services(state_dir):
        if not find_supervisors(service, processes) and not find_workers(service, processes):
            start(service)
            started.append(service.key)
    return started
