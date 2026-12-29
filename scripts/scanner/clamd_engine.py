"""Faster scans with clamd, which keeps the signatures in memory. Used only where run-scanner.bat finds the scanner-clamd marker.

Only an exact "OK" from our own clamd counts, and only for a clean file. Every other answer, doubt or failure sends the same file to
clamscan, which decides as before. clamd is a child of the runner on 127.0.0.1 with a random port; before a file is sent, Windows is asked
which process holds the other end of that very connection, so another program on the port can never say "clean".
"""
from __future__ import annotations

import ctypes
import hashlib
import logging
import os
import re
import shutil
import socket
import struct
import subprocess
import time
from collections.abc import Callable
from pathlib import Path

from scanner_config import ScannerConfig
from scanner_engine import MAX_BYTES, POLICY, EngineHealth, ScanVerdict, scan_document

LOGGER = logging.getLogger(__name__)
HOST = '127.0.0.1'
START_SECONDS = 60
COMMAND_SECONDS = 5
# With clamscan's own 120 seconds, the content check and the transfers this stays inside the 300-second lease.
SCAN_SECONDS = 45
MAX_FAILURES = 3
MAX_REPLY_BYTES = 4096
# clamd's own remark on MaxScanTime 0, which clamscan has too. Its presence also proves that warnings reach the log at once.
EXPECTED_WARNING = 'WARNING: Limits: Global time limit protection disabled.'
LOG_TROUBLE = re.compile(r'\b(?:WARNING|ERROR|SKIPPED)\b|LibClamAV', re.IGNORECASE)


class ClamdError(Exception):
    """Carries one fixed code; never a path, name or engine text."""


def build_config(config: ScannerConfig, temporary_directory: Path, port: int) -> str:
    """Write clamd's whole configuration from the shared policy; an unknown setting makes clamd refuse to start."""
    paths = {'DatabaseDirectory': config.database_directory, 'CVDCertsDirectory': config.certificates_directory, 'TemporaryDirectory': temporary_directory}
    if any(re.search(r'[\r\n"]', str(path)) for path in paths.values()):
        raise ClamdError('path_invalid')
    lines = [*(f'{name} "{path.resolve()}"' for name, path in paths.items()), *(setting for _, setting in POLICY),
        f'TCPAddr {HOST}', f'TCPSocket {port}', 'Foreground yes',
        # Signatures change only by a restart after freshclam, so clamd never holds two copies.
        'SelfCheck 0', 'ConcurrentDatabaseReload no', 'EnableReloadCommand no', 'EnableShutdownCommand no', 'EnableStatsCommand no',
        'AllowAllMatchScan no', 'ExitOnOOM yes', 'MaxThreads 2', f'StreamMaxLength {MAX_BYTES + 1024 * 1024}',
        f'ReadTimeout {SCAN_SECONDS}', f'CommandReadTimeout {COMMAND_SECONDS}']
    return '\n'.join(lines) + '\n'


def read_fingerprint(database_directory: Path) -> str:
    """Identify the signature files on disk by their headers, which hold version, build time and checksum."""
    digest = hashlib.sha256()
    for path in sorted(database_directory.glob('*.c[lv]d')):
        with path.open('rb') as file:
            digest.update(path.name.encode() + file.read(512))
    return digest.hexdigest()


def find_owner(table: bytes, server_port: int, client_port: int) -> int | None:
    """Find who holds the server end of one loopback connection in Windows' table (MIB_TCPTABLE_OWNER_PID)."""
    loopback = struct.unpack('<I', socket.inet_aton(HOST))[0]
    for index in range(struct.unpack_from('<I', table)[0]):
        _, local, local_port, remote, remote_port, owner = struct.unpack_from('<6I', table, 4 + index * 24)
        if (local, socket.ntohs(local_port & 0xffff), remote, socket.ntohs(remote_port & 0xffff)) == (loopback, server_port, loopback, client_port):
            return owner
    return None


def read_connection_owner(server_port: int, client_port: int) -> int | None:
    if os.name != 'nt':
        raise ClamdError('system_unsupported')
    size = ctypes.c_uint32(0)
    buffer = ctypes.create_string_buffer(4)
    for _ in range(5):
        # AF_INET, TCP_TABLE_OWNER_PID_CONNECTIONS
        result = ctypes.windll.iphlpapi.GetExtendedTcpTable(buffer, ctypes.byref(size), False, 2, 4, 0)
        if result == 0:
            return find_owner(buffer.raw, server_port, client_port)
        # Too small; connections come and go, so leave some room.
        size.value += 4096
        buffer = ctypes.create_string_buffer(size.value)
    raise ClamdError('owner_unknown')


class JobLimits(ctypes.Structure):
    _fields_ = [('process_time', ctypes.c_int64), ('job_time', ctypes.c_int64), ('flags', ctypes.c_uint32), ('minimum', ctypes.c_size_t),
        ('maximum', ctypes.c_size_t), ('processes', ctypes.c_uint32), ('affinity', ctypes.c_size_t), ('priority', ctypes.c_uint32),
        ('scheduling', ctypes.c_uint32), ('counters', ctypes.c_uint64 * 6), ('memory', ctypes.c_size_t * 4)]


def tie_to_this_process(process: subprocess.Popen) -> Callable[[], None]:
    """Let Windows end clamd when this program ends in any way, even by a crash. Returns the function that frees the tie."""
    if os.name != 'nt':
        return lambda: None
    kernel = ctypes.WinDLL('kernel32')
    kernel.CreateJobObjectW.restype = ctypes.c_void_p
    job = ctypes.c_void_p(kernel.CreateJobObjectW(None, None))
    limits = JobLimits(flags=0x2000)  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not job or not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)) \
            or not kernel.AssignProcessToJobObject(job, ctypes.c_void_p(int(process._handle))):
        if job:
            kernel.CloseHandle(job)
        raise ClamdError('job_failed')
    return lambda: kernel.CloseHandle(job)


class ClamdEngine:
    def __init__(self, program: str, directory: Path) -> None:
        self.program, self.directory = program, directory
        self.process: subprocess.Popen | None = None
        self.release: Callable[[], None] = lambda: None
        self.port, self.failures, self.version, self.fingerprint = 0, 0, '', ''

    def is_ready(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def allow_new_attempts(self) -> None:
        self.failures = 0

    def prepare(self, config: ScannerConfig, health: EngineHealth) -> None:
        """Have clamd running with exactly the signatures on disk. After repeated failures clamscan works alone until the next update."""
        try:
            fingerprint = read_fingerprint(config.database_directory)
            if self.is_ready() and (self.fingerprint, self.version) == (fingerprint, self.name_version(health)):
                return
            self.stop()
            if self.failures >= MAX_FAILURES:
                return
            started = time.monotonic()
            self.start(config, health, fingerprint)
            LOGGER.info('clamd_ready seconds=%.1f', time.monotonic() - started)
        except (ClamdError, OSError) as error:
            self.give_up(error)

    @staticmethod
    def name_version(health: EngineHealth) -> str:
        return f'ClamAV {health.engine_version}/{health.signature.version}/'

    def start(self, config: ScannerConfig, health: EngineHealth, fingerprint: str) -> None:
        shutil.rmtree(self.directory, ignore_errors=True)
        temporary = self.directory / 'tmp'
        temporary.mkdir(parents=True, mode=0o700)
        with socket.socket() as probe:
            probe.bind((HOST, 0))
            self.port = probe.getsockname()[1]
        settings = self.directory / 'clamd.conf'
        settings.write_text(build_config(config, temporary, self.port), encoding='utf-8')
        with (self.directory / 'clamd.log').open('wb') as log:
            self.process = subprocess.Popen([self.program, f'--config-file={settings}'], stdin=subprocess.DEVNULL, stdout=log,
                stderr=subprocess.STDOUT, cwd=self.directory)
        self.release = tie_to_this_process(self.process)
        deadline = time.monotonic() + START_SECONDS
        while True:
            if not self.is_ready():
                raise ClamdError('start_refused')
            try:
                if self.ask(b'PING') != 'PONG':
                    raise ClamdError('answer_unknown')
                break
            except (ClamdError, ConnectionRefusedError) as error:
                # Still loading: nobody listens yet, or the connection waits unanswered.
                if isinstance(error, ClamdError) and str(error) not in ('timeout', 'owner_unknown'):
                    raise
                if time.monotonic() > deadline:
                    raise ClamdError('start_timeout') from None
                time.sleep(0.2)
        log = self.read_log(0)
        if EXPECTED_WARNING not in log or LOG_TROUBLE.search(log.replace(EXPECTED_WARNING, '', 1)):
            raise ClamdError('start_warning')
        self.version, self.fingerprint = self.name_version(health), fingerprint
        self.check_version()
        if read_fingerprint(config.database_directory) != fingerprint:
            raise ClamdError('signature_changed')

    def check_version(self) -> None:
        """clamd answers with the signatures it holds in memory, not with those on disk."""
        if not self.ask(b'VERSION').startswith(self.version):
            raise ClamdError('version_mismatch')

    def read_log(self, start: int) -> str:
        with (self.directory / 'clamd.log').open('rb') as log:
            log.seek(start)
            return log.read().decode('utf-8', errors='replace')

    def ask(self, command: bytes, content: bytes | None = None, seconds: float = COMMAND_SECONDS) -> str:
        """Send one command to our own clamd and return its complete reply."""
        deadline = time.monotonic() + seconds
        with socket.create_connection((HOST, self.port), timeout=seconds) as connection:
            self.check_owner(connection.getsockname()[1])
            reply = b''
            try:
                connection.sendall(b'z' + command + b'\0')
                if content is not None:
                    connection.sendall(struct.pack('>I', len(content)) + content + struct.pack('>I', 0))
                while not reply.endswith(b'\0'):
                    remaining = deadline - time.monotonic()
                    if remaining <= 0 or len(reply) > MAX_REPLY_BYTES:
                        raise ClamdError('timeout' if remaining <= 0 else 'answer_unknown')
                    connection.settimeout(remaining)
                    part = connection.recv(MAX_REPLY_BYTES)
                    if not part:
                        raise ClamdError('answer_incomplete')
                    reply += part
            except TimeoutError:
                raise ClamdError('timeout') from None
        return reply[:-1].decode('ascii', errors='replace')

    def check_owner(self, client_port: int) -> None:
        """Refuse a listener that is not the clamd started here. Its open handle keeps the process number from being reused."""
        for _ in range(10):
            owner = read_connection_owner(self.port, client_port)
            if owner:
                if self.process is None or owner != self.process.pid:
                    raise ClamdError('listener_foreign')
                return
            time.sleep(0.05)
        raise ClamdError('owner_unknown')

    def judge(self, config: ScannerConfig, content: bytes, health: EngineHealth) -> str:
        """Return OK or the name clamd found; raises ClamdError or OSError for anything that is not a complete answer."""
        if not 0 < len(content) <= MAX_BYTES:
            raise ClamdError('size_invalid')
        if self.version != self.name_version(health) or self.fingerprint != read_fingerprint(config.database_directory):
            raise ClamdError('version_mismatch')
        log_start = (self.directory / 'clamd.log').stat().st_size
        self.check_version()
        reply = self.ask(b'INSTREAM', content, SCAN_SECONDS)
        if reply != 'stream: OK':
            found = re.fullmatch(r'stream: ([\w.:/+-]{1,200}) FOUND', reply)
            if not found:
                raise ClamdError('answer_unknown')
            return found[1]
        # clamscan prints a file it could only read in part as a warning; clamd puts the same into its log.
        if LOG_TROUBLE.search(self.read_log(log_start)) or not self.is_ready():
            raise ClamdError('scan_warning')
        return 'OK'

    def scan(self, config: ScannerConfig, document_path: Path, health: EngineHealth) -> ScanVerdict:
        """Scan one file. clamscan repeats everything but an undoubted "clean", so its codes and rule names stay the same."""
        if not self.is_ready():
            return scan_document(config, document_path)
        try:
            answer = self.judge(config, document_path.read_bytes(), health)
        except (ClamdError, OSError) as error:
            self.give_up(error)
            return scan_document(config, document_path)
        if answer == 'OK':
            return ScanVerdict('clean', 'scanned', True)
        verdict = scan_document(config, document_path)
        if verdict.outcome == 'clean':
            LOGGER.warning('scan_failed code=scan_error reason=engines_disagree')
            return ScanVerdict('failed', 'scan_error')
        return verdict

    def give_up(self, error: Exception) -> None:
        """A timed-out scan goes on inside clamd, so after any failure the process ends; prepare() starts a fresh one."""
        self.failures += 1
        LOGGER.warning('clamd_failed reason=%s count=%d', str(error) if isinstance(error, ClamdError) else type(error).__name__, self.failures)
        self.stop()

    def stop(self) -> None:
        """End clamd and remove its folder, which may hold parts of a document."""
        process, self.process = self.process, None
        if process is not None:
            process.kill()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                LOGGER.warning('clamd_failed reason=still_running')
        self.release()
        self.release = lambda: None
        shutil.rmtree(self.directory, ignore_errors=True)
