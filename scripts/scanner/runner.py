from __future__ import annotations

import argparse
from collections import deque
from collections.abc import Callable
import logging
import os
import shutil
import signal
import re
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from clamd_engine import ClamdEngine
from ocr_client import OcrClient
from ocr_engine import ENGINE_ID as OCR_ENGINE_ID
from scanner_config import ScannerConfig, load_config
from scanner_engine import EngineHealth, POLICY_VERSION, ScanVerdict, read_engine_health, scan_document
from scanner_job import ScanJob, parse_job
from scanner_transport import Download, ScannerTransport, describe_failure

LOGGER = logging.getLogger(__name__)
STOP_EVENT = threading.Event()
HEARTBEAT_INTERVAL_SECONDS = 60
SIGNATURE_UPDATE_INTERVAL_SECONDS = 7200
# OCR waits in memory only and runs when no scan is queued; the oldest entry is dropped when the backlog is full.
MAX_PENDING_OCR = 20
MAX_OCR_TEXT_CHARS = 40_000

# Local office hours, Monday to Friday, in which a PC with clamd asks as often when idle as right after a job.
OFFICE_HOURS = range(8, 18)

# Budget note for the owner: the Cloudflare free plan allows ~100k Worker requests/day;
# idle polling every 10 s = 8,640 claim requests + ~1,440 heartbeats per day.
# With clamd: at most 12,000 (10 h at 3 s) + 5,040 (14 h at 10 s) claims + 1,440 heartbeats on a working day.

@dataclass(frozen=True)
class JobEvidence:
    health: EngineHealth
    verdict: ScanVerdict
    download: Download | None


def format_time(timestamp: datetime) -> str:
    """Format a timezone-aware UTC timestamp for the job protocol."""
    return timestamp.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def make_heartbeat(config: ScannerConfig, health: EngineHealth) -> dict[str, object]:
    """Serialize safe engine health to a transport DTO, excluding paths and credentials."""
    return {'runner_id': config.runner_id, 'health': health.health, 'engine_version': health.engine_version,
        'signature_version': health.signature.version if health.signature else None,
        'signature_updated_at': format_time(health.signature.updated_at) if health.signature else None}


def make_result(job: ScanJob, evidence: JobEvidence) -> dict[str, object]:
    """Serialize exact-job scan evidence; never include filenames, engine output or credentials."""
    return {'file_id': job.file_id, 'revision_id': job.revision_id, 'storage_key': job.storage_key,
        'byte_size': job.byte_size, 'object_etag': evidence.download.etag if evidence.download else None,
        'sha256': evidence.download.sha256 if evidence.download else None, 'outcome': evidence.verdict.outcome,
        'result_code': evidence.verdict.code, 'engine_version': evidence.health.engine_version,
        'signature_version': evidence.health.signature.version if evidence.health.signature else None,
        'signature_updated_at': format_time(evidence.health.signature.updated_at) if evidence.health.signature else None,
        'scanned_at': format_time(datetime.now(timezone.utc)), 'full_scan': evidence.verdict.full_scan,
        'policy_version': POLICY_VERSION}


def validate_document(document_path: Path, media_type: str) -> str | None:
    """Run the parser in a child process with a 20-second timeout; returns None when valid, else a result code."""
    try:
        completed = subprocess.run([sys.executable, str(Path(__file__).with_name('validate_content.py')),
            str(document_path), media_type], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, timeout=20, check=False)
        if completed.returncode == 0:
            return None
        reason = re.fullmatch(r'reason=[A-Za-z_]{1,60}(?::[a-z_]{1,30})?', (completed.stderr or '').strip())
        LOGGER.warning('validation_detail %s', reason.group(0) if reason else 'reason=unknown')
        return 'policy_blocked' if completed.returncode == 3 else 'unsupported_content'
    except (OSError, subprocess.TimeoutExpired):
        LOGGER.warning('validation_failed code=unsupported_content')
        return 'unsupported_content'


def clean_crash_residue(temporary_root: Path) -> None:
    """Delete only private job directories older than one hour; active jobs have <=300-second leases."""
    temporary_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if temporary_root.is_symlink():
        raise ValueError('temporary_directory_invalid')
    cutoff = time.time() - 3600
    for job_directory in temporary_root.glob('job-*'):
        if job_directory.is_symlink():
            job_directory.unlink()
            continue
        if job_directory.is_dir() and job_directory.stat().st_mtime < cutoff:
            shutil.rmtree(job_directory)


def execute_job(config: ScannerConfig, transport: ScannerTransport, job: ScanJob, clamd: ClamdEngine | None = None) -> JobEvidence:
    """Download, scan and validate one job; always remove private temporary files."""
    health = read_engine_health(config)
    if health.health != 'ready':
        return JobEvidence(health, ScanVerdict('failed', health.health), None)
    try:
        download = transport.download(job)
    except Exception as error:
        LOGGER.warning('job_failed code=download_failed reason=%s', describe_failure(error))
        return JobEvidence(health, ScanVerdict('failed', 'download_failed'), None)
    with tempfile.TemporaryDirectory(prefix='job-', dir=config.state_directory / 'tmp') as directory:
        document_path = Path(directory) / 'document'
        descriptor = os.open(document_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(descriptor, 'wb') as document_file:
            document_file.write(download.content)
        verdict = clamd.scan(config, document_path, health) if clamd else scan_document(config, document_path)
        invalid_code = validate_document(document_path, job.media_type) if verdict.outcome == 'clean' else None
        if invalid_code:
            LOGGER.warning('validation_failed code=%s', invalid_code)
            verdict = ScanVerdict('failed', invalid_code)
        after_health = read_engine_health(config)
        if after_health != health:
            verdict = ScanVerdict('failed', 'signature_stale')
        return JobEvidence(health, verdict, download)


def update_signatures(config: ScannerConfig) -> bool:
    """Update official signatures without exposing subprocess diagnostics in runner logs."""
    try:
        completed = subprocess.run([config.freshclam, f'--config-file={config.freshclam_config}'],
            capture_output=True, text=True, timeout=180, check=False)
        if completed.returncode != 0 or 'ERROR' in completed.stdout or 'ERROR' in completed.stderr:
            LOGGER.warning('signature_update_failed reason=freshclam_exit_%d', completed.returncode)
            return False
        LOGGER.info('signature_update_complete')
        return True
    except (OSError, subprocess.TimeoutExpired) as error:
        LOGGER.warning('signature_update_failed reason=%s',
            'timeout' if isinstance(error, subprocess.TimeoutExpired) else 'engine_unavailable')
        return False


def run_once(
    config: ScannerConfig,
    transport: ScannerTransport,
    *,
    send_heartbeat: bool = True,
    on_heartbeat: Callable[[], None] | None = None,
    on_clean: Callable[[ScanJob, Download], None] | None = None,
    clamd: ClamdEngine | None = None,
) -> bool:
    """Heartbeat (when due) then claim at most one job; degraded engines never claim fresh work."""
    health = read_engine_health(config)
    if send_heartbeat:
        transport.request('heartbeat', make_heartbeat(config, health))
        if on_heartbeat is not None:
            on_heartbeat()
    if health.health != 'ready':
        return False
    if clamd is not None:
        # Loading takes seconds, so it happens here and never while a job's lease is running.
        clamd.prepare(config, health)
    claim: dict[str, object] = {'runner_id': config.runner_id}
    if config.application_ids:
        claim['application_ids'] = list(config.application_ids)
    job = parse_job(transport.request('claim', claim))
    if job is None:
        return False
    evidence = execute_job(config, transport, job, **({'clamd': clamd} if clamd is not None else {}))
    transport.request(f'jobs/{job.id}/result', make_result(job, evidence), job.lease_token)
    LOGGER.info('scan_result_recorded outcome=%s code=%s', evidence.verdict.outcome, evidence.verdict.code)
    if on_clean is not None and evidence.verdict.outcome == 'clean' and evidence.download is not None:
        on_clean(job, evidence.download)
    return True


def run_ocr(config: ScannerConfig, transport: ScannerTransport, ocr: OcrClient, job: ScanJob, download: Download) -> None:
    """Read one already-clean document and send its text; failures are logged without content and never retried."""
    try:
        reading = ocr.read(download.content)
        if reading is None:
            LOGGER.warning('ocr_failed code=unreadable')
            return
        text, page_count = reading
        transport.request(f'jobs/{job.id}/ocr', {'runner_id': config.runner_id, 'sha256': download.sha256,
            'engine': OCR_ENGINE_ID, 'page_count': page_count, 'text': text[:MAX_OCR_TEXT_CHARS]})
        LOGGER.info('ocr_recorded')
    except Exception as error:
        LOGGER.warning('ocr_failed code=not_recorded reason=%s', describe_failure(error))


def is_office_time(moment: datetime) -> bool:
    return moment.weekday() < 5 and moment.hour in OFFICE_HOURS


def _select_poll_seconds(config: ScannerConfig, last_job_at: float | None, now: float, is_fast: bool = False) -> int:
    """Return active polling cadence while within active_window_seconds of the last job, else idle."""
    if is_fast:
        return min(config.active_poll_seconds, config.idle_poll_seconds)
    if last_job_at is not None and (now - last_job_at) < config.active_window_seconds:
        return config.active_poll_seconds
    return config.idle_poll_seconds


def run_loop(
    config: ScannerConfig,
    transport: ScannerTransport,
    *,
    clock: Callable[[], float] | None = None,
    stop_event: threading.Event | None = None,
    ocr: OcrClient | None = None,
    clamd: ClamdEngine | None = None,
    local_time: Callable[[], datetime] = datetime.now,
) -> None:
    """Poll durable jobs at concurrency one; network loss leaves authority in D1 until retry."""
    now_fn = time.monotonic if clock is None else clock
    event = STOP_EVENT if stop_event is None else stop_event
    next_update: float | None = None
    last_heartbeat: float | None = None
    last_job_at: float | None = None
    pending_ocr: deque[tuple[ScanJob, Download]] = deque(maxlen=MAX_PENDING_OCR)

    def mark_heartbeat() -> None:
        nonlocal last_heartbeat
        last_heartbeat = now_fn()

    while not event.is_set():
        try:
            now = now_fn()
            if next_update is None or now >= next_update:
                next_update = now + SIGNATURE_UPDATE_INTERVAL_SECONDS
                if not update_signatures(config):
                    next_update = None
                    if last_heartbeat is None or (now - last_heartbeat) >= HEARTBEAT_INTERVAL_SECONDS:
                        transport.request('heartbeat', make_heartbeat(config, EngineHealth('update_failed')))
                        mark_heartbeat()
                    event.wait(60)
                    continue
                if clamd is not None:
                    clamd.allow_new_attempts()
            clean_crash_residue(config.state_directory / 'tmp')
            heartbeat_due = last_heartbeat is None or (now_fn() - last_heartbeat) >= HEARTBEAT_INTERVAL_SECONDS
            has_job = run_once(
                config,
                transport,
                send_heartbeat=heartbeat_due,
                on_heartbeat=mark_heartbeat,
                **({'clamd': clamd} if clamd is not None else {}),
                **({'on_clean': lambda job, download: pending_ocr.append((job, download))} if ocr is not None else {}),
            )
            if has_job:
                last_job_at = now_fn()
                continue
            if ocr is not None and pending_ocr:
                run_ocr(config, transport, ocr, *pending_ocr.popleft())
                continue
            is_fast = clamd is not None and clamd.is_ready() and is_office_time(local_time())
            event.wait(_select_poll_seconds(config, last_job_at, now_fn(), is_fast))
        except Exception as error:
            LOGGER.warning('runner_iteration_failed; lease_retry_remains_in_D1 reason=%s', describe_failure(error))
            event.wait(_select_poll_seconds(config, last_job_at, now_fn()))


def parse_options() -> argparse.Namespace:
    """Parse local operator actions; returns the selected CLI options."""
    parser = argparse.ArgumentParser(description='Private outbound-only document scanner')
    parser.add_argument('--once', action='store_true', help='One job; signatures must already be updated')
    parser.add_argument('--status', action='store_true', help='Read safe queue health')
    parser.add_argument('--announce-off', action='store_true', help='Tell the portal this scanner is off on purpose')
    parser.add_argument('--update', action='store_true', help='Update signatures then exit')
    return parser.parse_args()


def run_selected_action(config: ScannerConfig, options: argparse.Namespace) -> int:
    """Run the requested action; returns zero only when the local operation completed."""
    transport = ScannerTransport(config)
    if options.announce_off:
        # The portal tells this apart from a broken engine by the version text; the next normal heartbeat replaces it.
        transport.request('heartbeat', make_heartbeat(config, EngineHealth('engine_unavailable', 'switched-off')))
        LOGGER.info('switched_off_announced')
        return 0
    clean_crash_residue(config.state_directory / 'tmp')
    if options.update:
        return 0 if update_signatures(config) else 1
    if options.status:
        LOGGER.info('scanner_status %s', transport.request('status'))
        return 0
    if options.once:
        run_once(config, transport)
        return 0
    ocr = OcrClient(config.ocr_python, config.state_directory / 'ocr-models') if config.ocr_python else None
    clamd = ClamdEngine(config.clamd, config.state_directory / 'clamd') if config.clamd else None
    if clamd is None:
        # What a killed runner left behind before clamd was switched off.
        shutil.rmtree(config.state_directory / 'clamd', ignore_errors=True)
    try:
        run_loop(config, transport, ocr=ocr, clamd=clamd)
    finally:
        if clamd is not None:
            clamd.stop()
        if ocr is not None:
            ocr.close()
    return 0


def main() -> int:
    """Run portable CLI; returns a redacted failure and handles stop signals without leaking secrets."""
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    signal.signal(signal.SIGTERM, lambda *_: STOP_EVENT.set())
    signal.signal(signal.SIGINT, lambda *_: STOP_EVENT.set())
    try:
        return run_selected_action(load_config(os.environ), parse_options())
    except Exception:
        LOGGER.error('runner_stopped; check_private_configuration_and_engine')
        return 1

if __name__ == '__main__':
    raise SystemExit(main())
