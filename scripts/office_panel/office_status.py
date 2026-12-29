"""Reads and restarts the office PC services (scanner, print agent, local OCR). Never reads a secret or a document."""
from __future__ import annotations

import ctypes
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
PRINT_AGENT_DIR = HOME / '.topkapi-print-agent'
PRINT_AGENT_STARTUP = STARTUP_DIR / 'TopkapiPrintAgent.vbs'
FIRST_PC_NAME = 'okul-pc-runner-1'
LOG_TAIL_BYTES = 65_536
PRINT_HEARTBEAT_LIMIT = timedelta(minutes=3)
# A cut-off scanner repeats its warning at least every 40 seconds; an idle healthy one logs nothing.
SCANNER_WARNING_WINDOW = timedelta(seconds=90)
NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

# A restarted program needs this long before its log can show that it works again.
SETTLING_TIME = timedelta(seconds=90)

RUNNING, WARNING, STOPPED, OFF, STARTING = 'running', 'warning', 'stopped', 'off', 'starting'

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
        PRINT_AGENT_DIR / 'scripts/print_agent/agent_production.log', ('wscript.exe', str(PRINT_AGENT_STARTUP))),
)

# The instant reading link. It counts as switched on once its secret file exists; the file itself is never opened here.
READER_SCRIPT = Path(__file__).resolve().parents[1] / 'scanner/TopkapiOkuma.vbs'
READER = Service('ocr', 'Belge okuma', 'topkapiokuma.vbs', 'ocr_link.py', STATE_DIR / 'ocr-link.log',
    ('wscript.exe', str(READER_SCRIPT)))


def has_print_agent() -> bool:
    return PRINT_AGENT_DIR.exists() or PRINT_AGENT_STARTUP.exists()


def list_services(state_dir: Path = STATE_DIR) -> tuple[Service, ...]:
    """Only what is installed on this PC: the second office PC has no printer."""
    services = SERVICES if has_print_agent() else tuple(item for item in SERVICES if item.key != 'printer')
    return (*services, READER) if (state_dir / 'ocr-link.secret').exists() else services


def is_switched_off(service: Service, state_dir: Path = STATE_DIR) -> bool:
    """setup-office-pc.ps1 -Scanner Off leaves this marker; only -Scanner On may start the scanner again."""
    return service.key == 'scanner' and (state_dir / 'scanner-off').exists()


# Names people see, by technical id; keep in step with OFFICE_PC_NAMES in src/staff/scanner-manager.js.
FRIENDLY_NAMES = {
    'okul-pc-runner-1': 'Gri Dell PC',
    'okul-pc-runner-2': 'Ofis Bilgisayarı 2',
}


def friendly_name(pc_name: str) -> str:
    if pc_name in FRIENDLY_NAMES:
        return FRIENDLY_NAMES[pc_name]
    number = re.fullmatch(r'okul-pc-runner-(\d+)', pc_name)
    return f'Ofis Bilgisayarı {number[1]}' if number else 'Ofis Bilgisayarı'


def read_pc_name(state_dir: Path = STATE_DIR) -> str:
    """The scanner's name for this PC, by the same rule as run-scanner.bat."""
    path = state_dir / 'runner-id.txt'
    if not path.exists():
        return FIRST_PC_NAME
    try:
        with path.open(encoding='utf-8-sig', errors='replace') as file:
            name = file.readline().strip()
    except OSError:
        name = ''
    return name if re.fullmatch(r'[A-Za-z0-9_-]{1,64}', name) else 'Bilgisayar adı hatalı (runner-id.txt)'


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


def count_today(lines: list[str], pattern: str, now: datetime) -> int | None:
    """Count today's matching lines, or None unless the lines surely reach back to midnight (the log may be cut off)."""
    moments = [(parse_time(line), line) for line in lines]
    first = next((moment for moment, _ in moments if moment), None)
    if first is None or first.date() >= now.date():
        return None
    return sum(1 for moment, line in moments if moment and moment.date() == now.date() and re.search(pattern, line))


def join_facts(*facts: str) -> str:
    return ' · '.join(fact for fact in facts if fact)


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
    today = count_today(lines, r'scan_result_recorded outcome=(clean|unsafe)', now)
    return Status(RUNNING, 'Çalışıyor', join_facts(last_scan, f'Bugün {today} belge' if today else ''))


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
    status, last_read = Status(STARTING, 'Hazırlanıyor'), ''
    for line in lines:
        moment = parse_time(line)
        if moment is None:
            continue
        reason = re.search(r'reason=(\w+)', line)
        if 'read_ok' in line:
            seconds = re.search(r'seconds=(\d+\.\d)', line)
            last_read = f'Son okuma {format_when(moment, now)}' + (f' ({seconds[1].replace(".", ",")} sn)' if seconds else '')
            # A page can only arrive over a working connection; the connection line itself may be out of the log's tail.
            status = Status(RUNNING, 'Çalışıyor')
        elif 'engine_ready' in line:
            status = Status(STARTING, 'Hazırlanıyor')
        elif 'link_connected' in line:
            status = Status(RUNNING, 'Çalışıyor')
        elif reason and 'link_failed' in line:
            text = 'portal okuma şifresini reddetti' if reason[1] == 'auth_rejected' else REASONS.get(reason[1], reason[1])
            status = Status(WARNING, f'Sorun var: {text}')
        elif reason and 'link_stopped' in line:
            status = Status(WARNING, f'Sorun var: program açılamadı ({reason[1]})')
    today = count_today(lines, r'read_ok', now) if status.state == RUNNING else None
    return Status(status.state, status.text, join_facts(last_read, f'Bugün {today} sayfa' if today else ''))


DESCRIBERS = {'scanner': describe_scanner, 'printer': describe_printer, 'ocr': describe_reader}


def read_service(service: Service, processes: list[Process], now: datetime, state_dir: Path = STATE_DIR) -> Status:
    if find_workers(service, processes):
        return DESCRIBERS[service.key](read_log_tail(service.log), now)
    if is_switched_off(service, state_dir):
        return Status(OFF, 'Bilerek kapalı', 'Açmak için: setup-office-pc.ps1 -Scanner On')
    if find_supervisors(service, processes):
        return Status(WARNING, 'Kapandı, kendiliğinden yeniden açılıyor')
    return Status(STOPPED, 'Durdu', 'Program çalışmıyor. Yeniden başlatın.')


def read_ocr(processes: list[Process], state_dir: Path = STATE_DIR) -> Status:
    """Local OCR is started by the scanner when needed, so an idle engine is not a fault."""
    if not (state_dir / 'ocr-enabled').exists():
        return Status(OFF, 'Kapalı', 'Bu bilgisayarda açılmadı')
    if not (state_dir / 'ocr-venv/Scripts/python.exe').exists():
        return Status(WARNING, 'Sorun var: açık ama kurulu değil')
    if any('ocr_worker.py' in item.command for item in processes):
        return Status(RUNNING, 'Çalışıyor')
    return Status(RUNNING, 'Açık, belge bekliyor')


@dataclass(frozen=True)
class Card:
    """What one card shows: a word in the pill, up to two short lines, and whether a restart is offered or urged."""
    state: str
    pill: str
    lines: tuple[str, ...]
    can_restart: bool
    urgent: bool


def settle(status: Status, restarted_at: datetime | None, now: datetime) -> Status:
    """Right after a restart the log still shows the old trouble, so call it starting for a short while."""
    if restarted_at is None or now - restarted_at > SETTLING_TIME or status.state not in (WARNING, STARTING):
        return status
    return Status(STARTING, 'Başlıyor', 'Birazdan hazır olur')


def capitalize(text: str) -> str:
    return text[:1].replace('i', 'İ').upper() + text[1:]


def make_card(status: Status, restartable: bool) -> Card:
    urgent = status.state in (WARNING, STOPPED)
    pill, first = status.text, ''
    if status.state == WARNING:
        pill, first = 'Sorun var', capitalize(status.text.removeprefix('Sorun var: '))
    elif status.state == RUNNING:
        pill, first = 'Çalışıyor', '' if status.text == 'Çalışıyor' or status.detail else status.text
    lines = tuple(line for line in (first, status.detail) if line)
    if status.state == RUNNING and not lines:
        lines = ('Belge bekliyor',)
    return Card(status.state, pill, lines, restartable and status.state != OFF, restartable and urgent)


def summarize(statuses: list[Status]) -> tuple[str, str]:
    """Return (state, sentence) for the whole PC. A service that is off on purpose is not a problem."""
    states = [status.state for status in statuses]
    problems = states.count(WARNING) + states.count(STOPPED)
    if problems:
        return (STOPPED if STOPPED in states else WARNING), f'{problems} sorun var'
    if STARTING in states or not states:
        return STARTING, 'Hazırlanıyor'
    return (RUNNING, 'Her şey çalışıyor') if RUNNING in states else (OFF, 'Çalışan servis yok')


class MemoryStatus(ctypes.Structure):
    _fields_ = [('length', ctypes.c_uint32), ('load', ctypes.c_uint32), *((name, ctypes.c_uint64) for name in
        ('total', 'free', 'page_total', 'page_free', 'virtual_total', 'virtual_free', 'extended_free'))]


def read_free_memory() -> float | None:
    """Return free physical memory in GB, or None where Windows cannot be asked."""
    status = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
    if os.name != 'nt' or not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return status.free / 2**30


def describe_memory(free_gb: float | None) -> str:
    """A hint for the person at the PC, not a service problem; empty while there is enough memory."""
    if free_gb is None or free_gb >= 1:
        return ''
    amount = f'{int(free_gb * 10) / 10:.1f}'.replace('.', ',')
    return f'Boş bellek az ({amount} GB). Açık tarayıcı sekmelerini ve programları kapatın.'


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
    state_dir: Path = STATE_DIR,
) -> None:
    """Stop exactly this service (supervisor first, so it cannot respawn), check that it is gone, then start it once."""
    if is_switched_off(service, state_dir):
        raise RuntimeError('switched_off')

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
    """Start only services with neither supervisor nor worker, so a second copy can never run beside the first.

    One failed start does not keep the others down; it raises RuntimeError after all were tried.
    """
    started, failed = [], []
    for service in list_services(state_dir):
        if is_switched_off(service, state_dir):
            continue
        if not find_supervisors(service, processes) and not find_workers(service, processes):
            try:
                start(service)
                started.append(service.key)
            except Exception:
                failed.append(service.key)
    if failed:
        raise RuntimeError(f'start_failed {",".join(failed)}')
    return started
