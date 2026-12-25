"""Scanner warnings must say why they happened without leaking messages, addresses, file names or secrets."""
from __future__ import annotations

import http.client
import json
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch
from urllib.error import HTTPError, URLError

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'))

import runner
import scanner_engine
from scanner_transport import describe_failure

PRIVATE = 'private-detail'


def http_error(code: int) -> HTTPError:
    return HTTPError(f'https://{PRIVATE}.example/', code, PRIVATE, None, None)


class DescribeFailureTests(unittest.TestCase):
    def test_every_failure_gets_a_fixed_code_without_its_message(self) -> None:
        cases = [
            (http_error(401), 'auth_rejected'), (http_error(409), 'lease_expired'), (http_error(429), 'rate_limited'),
            (http_error(403), 'http_403'), (http_error(503), 'http_503'),
            (URLError(socket.gaierror(8, PRIVATE)), 'dns_failed'), (URLError(TimeoutError(PRIVATE)), 'timeout'),
            (URLError(ConnectionRefusedError(PRIVATE)), 'connection_failed'),
            (URLError(OSError(10065, PRIVATE)), 'connection_failed'), (URLError(PRIVATE), 'connection_failed'),
            (URLError(ssl.SSLCertVerificationError(1, PRIVATE)), 'tls_failed'),
            (TimeoutError(PRIVATE), 'timeout'), (http.client.IncompleteRead(b''), 'connection_failed'),
            (http.client.RemoteDisconnected(PRIVATE), 'connection_failed'),
            (ValueError('content_mismatch'), 'content_mismatch'), (ValueError(PRIVATE), 'invalid_response'),
            (json.JSONDecodeError(PRIVATE, '', 0), 'invalid_response'),
            (PermissionError(13, PRIVATE, f'/{PRIVATE}'), 'local_file_error'),
            (KeyError(PRIVATE), 'unexpected_KeyError'),
        ]
        for error, expected in cases:
            with self.subTest(expected=expected, error=type(error).__name__):
                self.assertEqual(describe_failure(error), expected)


class LoggedReasonTests(unittest.TestCase):
    def test_loop_logs_the_reason_and_keeps_running(self) -> None:
        stop = Mock(spec=threading.Event)
        stop.is_set.side_effect = [False, False, True]
        with patch('runner.update_signatures', return_value=True), patch('runner.clean_crash_residue'), \
                patch('runner._select_poll_seconds', return_value=10), \
                patch('runner.run_once', side_effect=[http_error(401), URLError(socket.gaierror(8, PRIVATE))]), \
                self.assertLogs('runner', 'WARNING') as logs:
            runner.run_loop(MagicMock(), Mock(), stop_event=stop)

        self.assertEqual([record.getMessage() for record in logs.records], [
            'runner_iteration_failed; lease_retry_remains_in_D1 reason=auth_rejected',
            'runner_iteration_failed; lease_retry_remains_in_D1 reason=dns_failed'])

    def test_download_and_signature_failures_log_the_reason(self) -> None:
        transport = Mock()
        transport.download.side_effect = TimeoutError(PRIVATE)
        with patch('runner.read_engine_health', return_value=Mock(health='ready')), self.assertLogs('runner', 'WARNING') as logs:
            evidence = runner.execute_job(Mock(), transport, Mock())
            with patch('runner.subprocess.run', return_value=Mock(returncode=58, stdout=PRIVATE, stderr='')):
                self.assertFalse(runner.update_signatures(Mock()))
            with patch('runner.subprocess.run', side_effect=subprocess.TimeoutExpired(PRIVATE, 180)):
                self.assertFalse(runner.update_signatures(Mock()))

        self.assertEqual(evidence.verdict.code, 'download_failed')
        self.assertEqual([record.getMessage() for record in logs.records], [
            'job_failed code=download_failed reason=timeout',
            'signature_update_failed reason=freshclam_exit_58', 'signature_update_failed reason=timeout'])

    def test_policy_block_logs_only_the_clamav_rule(self) -> None:
        outputs = {
            'Heuristics.Encrypted.PDF FOUND': 'Encrypted.PDF',
            'Heuristics.Limits.Exceeded.MaxScanSize FOUND': 'Limits.Exceeded.MaxScanSize',
            f'Heuristics.Broken.{PRIVATE} çöğ FOUND': 'unknown',
        }
        with tempfile.TemporaryDirectory() as directory:
            for line, expected in outputs.items():
                completed = Mock(returncode=1, stdout=f'/tmp/{PRIVATE}/document: {line}\n', stderr='')
                with self.subTest(expected=expected), patch('scanner_engine.build_scan_command', return_value=[]), \
                        patch('scanner_engine.subprocess.run', return_value=completed), \
                        self.assertLogs('scanner_engine', 'WARNING') as logs:
                    verdict = scanner_engine.scan_document(Mock(), Path(directory) / 'document')
                self.assertEqual(verdict.code, 'policy_blocked')
                self.assertEqual(logs.records[0].getMessage(), f'scan_failed code=policy_blocked reason={expected}')


if __name__ == '__main__':
    unittest.main()
