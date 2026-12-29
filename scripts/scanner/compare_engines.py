"""Compares clamscan and clamd on synthetic files, before clamd is switched on for an office PC.

Run with the scanner's Python. It never contacts the portal, leaves the running scanner alone and works in its own temporary folder and
port; the signatures are only read. `--eicar` adds the harmless antivirus test file. Windows Defender will probably report and remove it.
"""
from __future__ import annotations

import argparse
import io
import os
import random
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

from PIL import Image
from pypdf import PdfWriter

from clamd_engine import ClamdEngine, ClamdError, read_fingerprint
from create_fixtures import create_fixtures
from measure_office_pc import Phase, make_scan_config, read_memory, read_peak_gb, watch_memory
from scanner_config import ScannerConfig
from scanner_engine import MAX_BYTES, EngineHealth, build_scan_command, classify_scan, describe_policy_block, read_engine_health


@dataclass
class Answer:
    outcome: str
    code: str
    seconds: float
    peak_gb: float | None = None


def pack(contents: list[bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        for index, content in enumerate(contents):
            archive.writestr(f'{index}.txt', content)
    return buffer.getvalue()


def nest(content: bytes, depth: int) -> bytes:
    for level in range(depth):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(f'{level}.zip' if level else 'icerik.txt', content)
        content = buffer.getvalue()
    return content


def make_pdf(pages: int) -> bytes:
    writer, buffer = PdfWriter(), io.BytesIO()
    for _ in range(pages):
        writer.add_blank_page(width=595, height=842)
    writer.write(buffer)
    return buffer.getvalue()


def make_image(kind: str, width: int, height: int, **options: object) -> bytes:
    """Noise hardly compresses, so the size of the file is predictable; the seed makes every run the same."""
    buffer = io.BytesIO()
    noise = random.Random(7).randbytes(width * height * 3)
    Image.frombytes('RGB', (width, height), noise).save(buffer, kind, **options)
    return buffer.getvalue()


def make_files(with_eicar: bool) -> dict[str, bytes]:
    with tempfile.TemporaryDirectory(prefix='ornek-') as directory:
        # The fixture maker also writes the test virus, so it is used only when that was asked for.
        encrypted = PdfWriter()
        encrypted.add_blank_page(width=200, height=200)
        encrypted.encrypt('synthetic-only-password')
        encrypted.write(Path(directory) / 'sifreli.pdf')
        files = {'sifreli.pdf': (Path(directory) / 'sifreli.pdf').read_bytes()}
        if with_eicar:
            create_fixtures(Path(directory))
            files['eicar.png'] = (Path(directory) / 'eicar.png').read_bytes()
    locked = bytearray(nest(b'gizli' * 50, 1))
    # The "encrypted" bit in both headers of the only entry.
    locked[6] |= 1
    locked[locked.index(b'PK\x01\x02') + 8] |= 1
    small, photo, picture = make_pdf(1), make_image('JPEG', 1200, 900, quality=80), make_image('PNG', 600, 400)
    return {'kucuk.pdf': small, 'buyuk.pdf': make_image('PDF', 3400, 2500, quality=92), 'cok-sayfali.pdf': make_pdf(300),
        'foto.jpg': photo, 'foto.png': picture, 'foto.webp': make_image('WEBP', 400, 300),
        'bozuk.pdf': small[:len(small) // 2], 'bozuk.jpg': photo[:len(photo) // 3], 'bozuk.png': picture[:len(picture) // 3],
        'gecersiz.png': b'\x89PNG\r\n\x1a\ngecersiz', 'ic-ice.zip': nest(b'temiz metin', 3), 'cok-derin.zip': nest(b'temiz metin', 20),
        'cok-buyuk.zip': pack([bytes([index]) * (10 * 2**20) for index in range(12)]),
        'cok-dosya.zip': pack([b'dosya %d' % index for index in range(1200)]), 'sifreli.zip': bytes(locked), **files}


def run_clamscan(config: ScannerConfig, document: Path) -> Answer:
    started = time.monotonic()
    with subprocess.Popen(build_scan_command(config, document), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) as process:
        try:
            output, errors = process.communicate(timeout=config.scan_timeout_seconds)
        except subprocess.TimeoutExpired:
            process.kill()
            return Answer('failed', 'scan_timeout', time.monotonic() - started)
        peak = read_peak_gb(process)
    verdict = classify_scan(process.returncode, output, errors)
    rule = f' {describe_policy_block(output)}' if verdict.code == 'policy_blocked' else ''
    return Answer(verdict.outcome, verdict.code + rule, time.monotonic() - started, peak)


def run_clamd(config: ScannerConfig, engine: ClamdEngine, health: EngineHealth, content: bytes) -> Answer:
    """Judge by clamd alone. In real use clamscan repeats everything that is not clean."""
    started = time.monotonic()
    try:
        name = engine.judge(config, content, health)
    except (ClamdError, OSError) as error:
        reason = str(error) if isinstance(error, ClamdError) else type(error).__name__
        engine.give_up(error)
        code = 'scan_error' if reason == 'scan_warning' else f'clamd:{reason}'
        return Answer('failed', code, time.monotonic() - started)
    if name == 'OK':
        return Answer('clean', 'scanned', time.monotonic() - started)
    output = f'x: {name} FOUND'
    verdict = classify_scan(1, output, '')
    rule = f' {describe_policy_block(output)}' if verdict.code == 'policy_blocked' else ''
    return Answer(verdict.outcome, verdict.code + rule, time.monotonic() - started)


def show_gb(value: float | None) -> str:
    return 'n/a' if value is None else f'{value:.2f} GB'


def compare(config: ScannerConfig, clamd: str, files: dict[str, bytes], folder: Path) -> bool:
    """Print the table; True only when every file got the same outcome, code and rule from both."""
    health = read_engine_health(config)
    if health.health != 'ready':
        print(f'[HATA] clamscan veya imzalar hazir degil: {health.health}')
        return False
    fingerprint = read_fingerprint(config.database_directory)
    phase, stop = Phase(), threading.Event()
    watcher = threading.Thread(target=watch_memory, args=(phase, stop), daemon=True)
    watcher.start()
    engine, clamd_peak, is_same = ClamdEngine(clamd, folder / 'clamd'), None, True
    try:
        started = time.monotonic()
        engine.prepare(config, health)
        if not engine.is_ready():
            print('[HATA] clamd acilmadi; neden yukaridaki clamd_failed satirinda. Tarama clamscan ile kalmali.')
            return False
        print(f'clamd {time.monotonic() - started:.1f} sn icinde acildi. ClamAV {health.engine_version}, imza {health.signature.version}\n')
        print(f'{"Dosya":<17}{"Boyut":>9}  {"clamscan":<44}{"sn":>6}  {"clamd":<44}{"sn":>6}  Ayni mi')
        for name, content in files.items():
            assert len(content) <= MAX_BYTES, name
            document = folder / 'document'
            document.write_bytes(content)
            engine.allow_new_attempts()
            engine.prepare(config, health)
            slow, fast = run_clamscan(config, document), run_clamd(config, engine, health, content)
            if engine.is_ready():
                clamd_peak = read_peak_gb(engine.process) or clamd_peak
            match = (slow.outcome, slow.code) == (fast.outcome, fast.code)
            is_same = is_same and match
            phase.scan_peak_gb = max(slow.peak_gb or 0, phase.scan_peak_gb or 0) or None
            print(f'{name:<17}{len(content) // 1024:>6} KB  {slow.outcome + " " + slow.code:<44}{slow.seconds:>6.1f}  '
                f'{fast.outcome + " " + fast.code:<44}{fast.seconds:>6.1f}  {"evet" if match else "HAYIR"}')
            document.unlink(missing_ok=True)
    finally:
        engine.stop()
        stop.set()
        watcher.join()
    memory = read_memory()
    print(f'\nTepe RAM: clamscan {show_gb(phase.scan_peak_gb)}, clamd {show_gb(clamd_peak)} | En dusuk bos RAM: {show_gb(phase.lowest_free_gb)}'
        f' | Toplam: {show_gb(memory[0] if memory else None)}')
    if read_fingerprint(config.database_directory) != fingerprint:
        print('[HATA] Imzalar olcum sirasinda guncellendi. Yeniden calistirin.')
        return False
    return is_same


def main() -> int:
    parser = argparse.ArgumentParser(description='clamscan ve clamd karsilastirmasi (uydurma dosyalar)')
    parser.add_argument('--eicar', action='store_true', help='Zararsiz test virusunu de dene; Windows Defender uyari verebilir')
    options = parser.parse_args()
    # The runner's log lines carry the reasons; they belong into the same output.
    import logging
    logging.basicConfig(level=logging.INFO, format='  %(message)s', stream=sys.stdout)
    state = Path(os.environ.get('SCANNER_STATE_DIR') or Path.home() / '.uluslarasiofis-scanner')
    config = make_scan_config(state)
    beside = Path(config.clamscan).with_name('clamd.exe')
    clamd = os.environ.get('SCANNER_CLAMD') or (str(beside) if beside.exists() else shutil.which('clamd'))
    if not clamd:
        print('[HATA] clamd bulunamadi.')
        return 1
    print('Karsilastirma birkac dakika surer. Portala baglanmaz; acik tarayici calismaya devam eder.')
    with tempfile.TemporaryDirectory(prefix='clamd-karsilastirma-') as directory:
        is_same = compare(config, clamd, make_files(options.eicar), Path(directory))
    print('SONUC: UYGUN' if is_same else 'SONUC: UYGUN DEGIL')
    return 0 if is_same else 1


if __name__ == '__main__':
    raise SystemExit(main())
