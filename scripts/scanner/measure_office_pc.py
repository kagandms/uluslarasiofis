"""Measures whether an office PC can read pages and scan documents at the same time.

Run with the OCR environment's Python. Uses synthetic pages only and never contacts the portal.
"""
from __future__ import annotations

import ctypes
import importlib.util
import io
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median

from scanner_config import ScannerConfig
from scanner_engine import build_scan_command, classify_scan, read_engine_health

HERE = Path(__file__).resolve().parent
ROUNDS = 3
MAX_ALONE_SECONDS = 20
# Reading comes first here: scanning may not slow it beyond measuring noise.
MAX_SLOWDOWN = 1.1
MIN_FREE_GB = 1.5
SCAN_FLAGS = getattr(subprocess, 'BELOW_NORMAL_PRIORITY_CLASS', 0) | getattr(subprocess, 'CREATE_NO_WINDOW', 0)


@dataclass
class Phase:
    page_seconds: list[float] = field(default_factory=list)
    failed_pages: int = 0
    lowest_free_gb: float | None = None
    scan_seconds: list[float] = field(default_factory=list)
    failed_scans: int = 0
    scan_peak_gb: float | None = None


def give_advice(alone: Phase, loaded: Phase | None) -> str:
    """Apply the agreed limits; the owner decides."""
    if alone.failed_pages or not alone.page_seconds or median(alone.page_seconds) > MAX_ALONE_SECONDS:
        return 'yalniz tarama (okuma bu bilgisayarda hatali veya cok yavas)'
    if loaded is None:
        return 'yalniz okuma (tarama yuku olculemedi, birlikte calisma bilinmiyor)'
    lowest = [phase.lowest_free_gb for phase in (alone, loaded) if phase.lowest_free_gb is not None]
    if lowest and min(lowest) < MIN_FREE_GB:
        return 'yalniz okuma (bos RAM 1.5 GB altina indi)'
    if loaded.failed_pages or not loaded.page_seconds or median(loaded.page_seconds) > MAX_SLOWDOWN * median(alone.page_seconds):
        return 'yalniz okuma (tarama okumayi yavaslatiyor veya bozuyor)'
    if loaded.failed_scans or not loaded.scan_seconds:
        return 'yalniz okuma (tarama bu yukte tamamlanamadi)'
    return 'okuma ve tarama birlikte calisabilir'


def format_table(alone: Phase, loaded: Phase | None, total_gb: float | None) -> str:
    """Return an ASCII table that can be pasted into a message."""
    def seconds(values: list[float], pick: Callable[[list[float]], float]) -> str:
        return f'{pick(values):.1f} sn' if values else '-'

    def gigabytes(value: float | None) -> str:
        return 'n/a' if value is None else f'{value:.1f} GB'

    phases = [alone, loaded or Phase()]
    rows = [('', 'A: yalniz okuma', 'B: okuma + tarama'),
        ('Sayfa, ortanca', *(seconds(phase.page_seconds, median) for phase in phases)),
        ('Sayfa, en uzun', *(seconds(phase.page_seconds, max) for phase in phases)),
        ('Hatali sayfa', str(alone.failed_pages), str(loaded.failed_pages) if loaded else '-'),
        ('En dusuk bos RAM', gigabytes(alone.lowest_free_gb), gigabytes(loaded.lowest_free_gb) if loaded else '-'),
        ('Tarama, ortanca', '-', seconds(phases[1].scan_seconds, median)),
        ('Tarama, en uzun', '-', seconds(phases[1].scan_seconds, max)),
        ('Tarama, en cok RAM', '-', gigabytes(loaded.scan_peak_gb) if loaded else '-'),
        ('Hatali tarama', '-', str(loaded.failed_scans) if loaded else '-')]
    lines = [f'{label:<18}| {first:<16}| {second}'.rstrip() for label, first, second in rows]
    return '\n'.join([*lines, f'Toplam RAM: {gigabytes(total_gb)} | Islemci: {os.cpu_count()} mantiksal cekirdek'])


class MemoryStatus(ctypes.Structure):
    _fields_ = [('length', ctypes.c_uint32), ('load', ctypes.c_uint32), *((name, ctypes.c_uint64) for name in
        ('total', 'free', 'page_total', 'page_free', 'virtual_total', 'virtual_free', 'extended_free'))]


def read_memory() -> tuple[float, float] | None:
    """Return (total, free) RAM in GB, or None where Windows cannot be asked."""
    if os.name != 'nt':
        return None
    status = MemoryStatus(length=ctypes.sizeof(MemoryStatus))
    if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
        return None
    return status.total / 2**30, status.free / 2**30


class ProcessMemory(ctypes.Structure):
    _fields_ = [('size', ctypes.c_uint32), ('faults', ctypes.c_uint32), ('peak', ctypes.c_size_t),
        *((f'other_{index}', ctypes.c_size_t) for index in range(7))]


def read_peak_gb(process: subprocess.Popen[str]) -> float | None:
    """Return the most RAM a program used, or None where Windows cannot be asked. Works until its handle is closed."""
    if os.name != 'nt':
        return None
    memory = ProcessMemory(size=ctypes.sizeof(ProcessMemory))
    handle = ctypes.c_void_p(int(process._handle))
    if not ctypes.windll.kernel32.K32GetProcessMemoryInfo(handle, ctypes.byref(memory), memory.size):
        return None
    return memory.peak / 2**30


def loop_scans(config: ScannerConfig, document: Path, phase: Phase, stop: threading.Event) -> None:
    """Scan one document again and again with the runner's own command, below normal priority."""
    while not stop.is_set():
        started = time.monotonic()
        try:
            with subprocess.Popen(build_scan_command(config, document), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    text=True, creationflags=SCAN_FLAGS) as process:
                try:
                    output, errors = process.communicate(timeout=config.scan_timeout_seconds)
                except subprocess.TimeoutExpired:
                    process.kill()
                    raise
                peak = read_peak_gb(process)
            good = classify_scan(process.returncode, output, errors).outcome == 'clean'
            if peak is not None:
                phase.scan_peak_gb = max(peak, phase.scan_peak_gb or 0)
        except (OSError, subprocess.TimeoutExpired):
            good = False
        phase.scan_seconds.append(time.monotonic() - started)
        if not good:
            phase.failed_scans += 1
            stop.wait(1)


def watch_memory(phase: Phase, stop: threading.Event) -> None:
    while True:
        memory = read_memory()
        if memory is None:
            return
        phase.lowest_free_gb = min(memory[1], memory[1] if phase.lowest_free_gb is None else phase.lowest_free_gb)
        if stop.wait(0.5):
            return


def run_phase(read_page: Callable[[object], bool], pages: list, load: tuple[ScannerConfig, Path] | None = None) -> Phase:
    """Read every page; with a load, scans run the whole time and the last one is allowed to finish."""
    phase, stop = Phase(), threading.Event()
    helpers = [threading.Thread(target=watch_memory, args=(phase, stop), daemon=True)]
    if load:
        helpers.append(threading.Thread(target=loop_scans, args=(*load, phase, stop), daemon=True))
    for helper in helpers:
        helper.start()
    try:
        for page in pages:
            started = time.monotonic()
            try:
                good = read_page(page)
            except Exception:
                good = False
            phase.page_seconds.append(time.monotonic() - started)
            phase.failed_pages += not good
    finally:
        stop.set()
        for helper in helpers:
            helper.join()
    return phase


def make_scan_config(state: Path) -> ScannerConfig:
    """The runner's defaults without its secret, which this program never needs."""
    installed = Path(r'C:\Program Files\ClamAV\clamscan.exe')
    clamscan = str(installed) if installed.exists() else shutil.which('clamscan') or 'clamscan'
    return ScannerConfig(origin='', secret='', runner_id='measure', state_directory=state, database_directory=state / 'signatures',
        certificates_directory=HERE / 'certs', clamscan=clamscan, freshclam='freshclam',
        freshclam_config=state / 'freshclam.conf', ca_file=None, scan_timeout_seconds=120)


def find_running() -> tuple[bool, bool]:
    """Return whether the real scanner and the real reader run on this PC, by the office panel's own rules."""
    if os.name != 'nt':
        return False, False
    sys.path.insert(0, str(HERE.parent / 'office_panel'))
    import office_status as office
    processes = office.list_processes()
    scanner, reader = (bool(office.find_supervisors(item, processes) or office.find_workers(item, processes))
        for item in (office.SERVICES[0], office.READER))
    return scanner, reader


def main() -> int:
    state = Path(os.environ.get('SCANNER_STATE_DIR') or Path.home() / '.uluslarasiofis-scanner')
    if importlib.util.find_spec('paddleocr') is None:
        print(f'[HATA] Bu Python okuma paketlerini icermiyor. Once setup-ocr.ps1, sonra sununla calistirin: {state / "ocr-venv"}')
        return 1
    try:
        scanner_runs, reader_runs = find_running()
    except Exception:
        print('[HATA] Calisan programlar okunamadi; olcum yapilmadi.')
        return 1
    if scanner_runs:
        print('[HATA] Tarayici su an calisiyor, olcum yanlis olur. Once: .\\scripts\\scanner\\setup-office-pc.ps1 -Scanner Off')
        return 1
    from PIL import Image
    from ocr_engine import OcrEngine
    from ocr_selftest import MIN_WORD_ACCURACY, make_page, word_accuracy

    print('Olcum birkac dakika surer. Bu sirada bilgisayari kullanmayin.')
    pages = [make_page(count, rotation) for count, rotation in ((15, 0), (70, 0), (15, 90))] * ROUNDS
    loaded, notes = None, []
    if reader_runs:
        notes.append('Not: gercek okuma programi da acikti; bos RAM oldugundan dusuk, sureler uzun cikabilir.')
    try:
        engine = OcrEngine(state / 'ocr-models')
        engine.read(make_page(4)[0])
    except Exception as error:
        alone = Phase(failed_pages=1)
        notes.append(f'Not: okuma motoru acilamadi ({type(error).__name__}).')
    else:
        def read_page(page: tuple[bytes, list[str]]) -> bool:
            return word_accuracy(engine.read(page[0])[0], page[1]) >= MIN_WORD_ACCURACY

        alone = run_phase(read_page, pages)
        config = make_scan_config(state)
        health = read_engine_health(config).health
        if health != 'ready':
            notes.append(f'Not: B olculmedi; clamscan veya virus imzalari eksik ya da eski ({health}).')
        else:
            with tempfile.TemporaryDirectory(prefix='olcum-') as directory:
                document = Path(directory) / 'document'
                Image.open(io.BytesIO(pages[1][0])).save(document, 'PDF')
                loaded = run_phase(read_page, pages, (config, document))
    memory = read_memory()
    print('\n' + format_table(alone, loaded, memory[0] if memory else None))
    for note in notes:
        print(note)
    print(f'ONERI: {give_advice(alone, loaded)}')
    print('Bu yalniz bir oneridir; karari ofis sahibi verir.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
