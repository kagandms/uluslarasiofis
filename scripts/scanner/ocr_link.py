"""Keeps one connection to the portal's OCR relay and answers page reads at once. Runs in the OCR virtual environment.

Pages stay in memory. The log holds only times, durations and fixed reason codes, never page text.
"""
from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from collections.abc import Callable
from logging.handlers import RotatingFileHandler
from pathlib import Path

from scanner_config import read_secret
from scanner_transport import describe_failure

LOGGER = logging.getLogger('ocr_link')
DEFAULT_URL = 'wss://goc-okuma.topkapiuni.workers.dev/link'
JOB_ID_LENGTH = 36
MAX_PAGE_BYTES = 15_000_000
KEEP_ALIVE_SECONDS = 20
SILENT_LINK_SECONDS = 65
STUCK_READ_SECONDS = 90
MIN_RETRY_SECONDS, MAX_RETRY_SECONDS = 2, 60


def answer_page(frame: bytes, read_lines: Callable[[bytes], tuple[list, int]]) -> str:
    """Read one framed page (36-character job id, then the image); an unreadable page is a normal answer."""
    job_id = frame[:JOB_ID_LENGTH].decode('ascii')
    started = time.monotonic()
    # A frozen engine cannot be interrupted, so end the program; its supervisor starts a fresh one.
    watchdog = threading.Timer(STUCK_READ_SECONDS, os._exit, (1,))
    watchdog.daemon = True
    watchdog.start()
    try:
        lines, _ = read_lines(frame[JOB_ID_LENGTH:])
        LOGGER.info('read_ok seconds=%.1f', time.monotonic() - started)
        return json.dumps({'id': job_id, 'ok': True, 'lines': lines}, ensure_ascii=False)
    except Exception as error:
        LOGGER.warning('read_failed reason=%s', type(error).__name__)
        return json.dumps({'id': job_id, 'ok': False})
    finally:
        watchdog.cancel()


def serve(socket, read_lines: Callable[[bytes], tuple[list, int]], clock: Callable[[], float] = time.monotonic) -> None:
    """Answer pages until the connection ends; raises TimeoutError when the relay stops answering keep-alives."""
    last_heard, next_ping = clock(), clock()
    while True:
        now = clock()
        if now >= next_ping:
            socket.send('ping')
            next_ping = now + KEEP_ALIVE_SECONDS
        try:
            message = socket.recv(timeout=max(0.1, next_ping - now))
        except TimeoutError:
            if clock() - last_heard > SILENT_LINK_SECONDS:
                raise
            continue
        if isinstance(message, bytes):
            socket.send(answer_page(message, read_lines))
        # Reading a page takes time, so count from the end of the work.
        last_heard = clock()


def describe_link_failure(error: BaseException) -> str:
    """Name a connection failure with the scanner's fixed codes."""
    from websockets.exceptions import ConnectionClosed, InvalidStatus
    if isinstance(error, InvalidStatus):
        code = error.response.status_code
        return 'auth_rejected' if code == 401 else f'http_{int(code)}'
    return 'connection_failed' if isinstance(error, ConnectionClosed) else describe_failure(error)


def run(url: str, secret: str, read_lines: Callable[[bytes], tuple[list, int]], sleep: Callable[[float], None] = time.sleep) -> None:
    """Stay connected; wait longer after each failed attempt, up to a minute."""
    from websockets.sync.client import connect
    delay = MIN_RETRY_SECONDS
    while True:
        try:
            with connect(url, additional_headers={'Authorization': f'Bearer {secret}'}, user_agent_header='UluslararasiOfisOkuma/1.0',
                    open_timeout=20, close_timeout=5, max_size=MAX_PAGE_BYTES + JOB_ID_LENGTH, compression=None, ping_interval=None) as socket:
                LOGGER.info('link_connected')
                delay = MIN_RETRY_SECONDS
                serve(socket, read_lines)
        except Exception as error:
            LOGGER.warning('link_failed reason=%s', describe_link_failure(error))
        sleep(delay)
        delay = min(delay * 2, MAX_RETRY_SECONDS)


def lock_single_instance(path: Path):
    """Return an open lock file, or None when another copy already runs. The system frees the lock if this program dies."""
    handle = path.open('a+b')
    try:
        if os.name == 'nt':
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        return None
    return handle


def main() -> int:
    state = Path(os.environ.get('SCANNER_STATE_DIR') or Path.home() / '.uluslarasiofis-scanner')
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s',
        handlers=[RotatingFileHandler(state / 'ocr-link.log', maxBytes=1_000_000, backupCount=1, encoding='utf-8')])
    for noisy in ('websockets', 'paddlex', 'paddleocr'):
        logging.getLogger(noisy).setLevel(logging.CRITICAL)
    lock = lock_single_instance(state / 'ocr-link.lock')
    if lock is None:
        return 0
    try:
        url = os.environ.get('OFFICE_OCR_URL', DEFAULT_URL)
        if not url.startswith('wss://') and not url.startswith('ws://127.0.0.1:'):
            raise ValueError('url_invalid')
        secret = read_secret(state / 'ocr-link.secret')
        from ocr_engine import OcrEngine
        engine = OcrEngine(state / 'ocr-models')
        LOGGER.info('engine_ready')
        run(url, secret, engine.read_lines)
    except Exception as error:
        LOGGER.error('link_stopped reason=%s', type(error).__name__)
    return 1


if __name__ == '__main__':
    sys.exit(main())
