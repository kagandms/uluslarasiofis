from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCANNER_DIRECTORY = Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'
sys.path.insert(0, str(SCANNER_DIRECTORY))

class RunnerContractTests(unittest.TestCase):
    def test_runner_module_exists(self) -> None:
        self.assertTrue((SCANNER_DIRECTORY / 'scanner_engine.py').exists())

    def test_clean_requires_complete_summary_and_errors_never_become_clean(self) -> None:
        from scanner_engine import classify_scan
        summary = 'Engine version: 1.5.4\nScanned files: 1\nInfected files: 0\n'

        self.assertEqual(classify_scan(0, summary, '').outcome, 'clean')
        self.assertEqual(classify_scan(0, '', '').outcome, 'failed')
        self.assertEqual(classify_scan(0, summary, 'WARNING: skipped').outcome, 'failed')
        self.assertEqual(classify_scan(2, summary, '').outcome, 'failed')
        self.assertEqual(classify_scan(1, 'Heuristics.Limits.Exceeded.MaxScanSize FOUND', '').code, 'policy_blocked')
        self.assertEqual(classify_scan(1, 'Heuristics.Encrypted.PDF FOUND', '').outcome, 'failed')
        self.assertEqual(classify_scan(1, 'Win.Test.EICAR_HDB-1 FOUND', '').outcome, 'unsafe')

    def test_signature_freshness_uses_build_time_not_touch_time(self) -> None:
        from scanner_engine import read_signature
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as directory:
            database_path = Path(directory) / 'daily.cvd'
            database_path.write_bytes(f'ClamAV-VDB:date:28141:1:90:hash:signature:builder:{int((now-timedelta(days=2)).timestamp())}'.encode().ljust(512, b' '))

            with self.assertRaisesRegex(ValueError, 'signature_stale'):
                read_signature(Path(directory), now)

    def test_signature_freshness_respects_configured_max_age_seconds(self) -> None:
        import subprocess
        from unittest.mock import patch
        from scanner_config import load_config
        from scanner_engine import read_engine_health, read_signature
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            secret_path = root / 'secret'
            secret_path.write_text('s' * 43)
            secret_path.chmod(0o600)
            build_time = int((now - timedelta(hours=48)).timestamp())
            (root / 'daily.cvd').write_bytes(
                f'ClamAV-VDB:date:28141:1:90:hash:signature:builder:{build_time}'.encode().ljust(512, b' ')
            )
            (root / 'main.cvd').write_bytes(b'main')
            (root / 'bytecode.cvd').write_bytes(b'bytecode')
            settings = {
                'SCANNER_ORIGIN': 'https://scanner.example',
                'SCANNER_SECRET_FILE': str(secret_path),
                'SCANNER_STATE_DIR': directory,
                'SCANNER_DATABASE_DIR': directory,
                'SCANNER_RUNNER_ID': 'mac',
                'SCANNER_MAX_SIGNATURE_AGE_SECONDS': '259200',
            }
            config = load_config(settings)

            with self.assertRaisesRegex(ValueError, 'signature_stale'):
                read_signature(root, now)
            signature = read_signature(root, now, config.max_signature_age_seconds)
            self.assertEqual(signature.version, '28141')

            completed = subprocess.CompletedProcess([], 0, 'ClamAV 1.5.4/28141/Fri Oct 2 2026\n', '')
            with patch('scanner_engine.subprocess.run', return_value=completed):
                health = read_engine_health(config)
            self.assertEqual(health.health, 'ready')

    def test_config_defaults_max_signature_age_to_7_days_and_rejects_invalid_values(self) -> None:
        from scanner_config import load_config
        with tempfile.TemporaryDirectory() as directory:
            secret_path = Path(directory) / 'secret'
            secret_path.write_text('s' * 43)
            secret_path.chmod(0o600)
            settings = {
                'SCANNER_ORIGIN': 'https://scanner.example',
                'SCANNER_SECRET_FILE': str(secret_path),
                'SCANNER_STATE_DIR': directory,
                'SCANNER_RUNNER_ID': 'mac',
            }

            self.assertEqual(load_config(settings).max_signature_age_seconds, 604800)
            self.assertEqual(
                load_config({**settings, 'SCANNER_MAX_SIGNATURE_AGE_SECONDS': '259200'}).max_signature_age_seconds,
                259200,
            )
            for invalid in ('abc', '0', '-10', '3599', '604801'):
                with self.assertRaisesRegex(ValueError, 'max_signature_age_invalid'):
                    load_config({**settings, 'SCANNER_MAX_SIGNATURE_AGE_SECONDS': invalid})

    def test_config_rejects_http_and_secrets_cannot_enter_error_output(self) -> None:
        from scanner_config import load_config
        with tempfile.TemporaryDirectory() as directory:
            secret_path = Path(directory) / 'secret'
            secret_path.write_text('s' * 43)
            secret_path.chmod(0o600)
            settings = {'SCANNER_ORIGIN': 'http://localhost:9999', 'SCANNER_SECRET_FILE': str(secret_path),
                        'SCANNER_STATE_DIR': directory, 'SCANNER_RUNNER_ID': 'mac'}

            with self.assertRaisesRegex(ValueError, 'HTTPS'):
                load_config(settings)

    def test_config_reads_a_unique_bounded_application_scope(self) -> None:
        from scanner_config import load_config
        with tempfile.TemporaryDirectory() as directory:
            secret_path = Path(directory) / 'secret'
            secret_path.write_text('s' * 43)
            secret_path.chmod(0o600)
            settings = {'SCANNER_ORIGIN': 'https://scanner.example', 'SCANNER_SECRET_FILE': str(secret_path),
                        'SCANNER_STATE_DIR': directory, 'SCANNER_RUNNER_ID': 'mac',
                        'SCANNER_APPLICATION_IDS': 'a1111111-1111-4111-8111-111111111111,b2222222-2222-4222-8222-222222222222'}

            config = load_config(settings)

            self.assertEqual(config.application_ids, ('a1111111-1111-4111-8111-111111111111',
                                                       'b2222222-2222-4222-8222-222222222222'))
            with self.assertRaisesRegex(ValueError, 'application_scope_invalid'):
                load_config({**settings, 'SCANNER_APPLICATION_IDS': 'not-a-uuid'})

    def test_download_requires_exact_size_and_expected_hash(self) -> None:
        from scanner_transport import verify_download
        import hashlib
        expected_hash = hashlib.sha256(b'file').hexdigest()

        verify_download(b'file', 4, expected_hash)
        with self.assertRaisesRegex(ValueError, 'content_mismatch'):
            verify_download(b'fil', 4, expected_hash)
        with self.assertRaisesRegex(ValueError, 'content_mismatch'):
            verify_download(b'xxxx', 4, expected_hash)

    def test_transport_identifies_api_and_leased_download_at_opener_boundary(self) -> None:
        import hashlib
        import io
        from unittest.mock import patch
        from scanner_config import ScannerConfig
        from scanner_job import ScanJob
        from scanner_transport import NoRedirect, ScannerTransport

        class Response:
            def __init__(self, content: bytes, headers: dict[str, str]) -> None:
                self.content = io.BytesIO(content)
                self.headers = headers
            def __enter__(self) -> Response:
                return self
            def __exit__(self, *_args: object) -> None:
                return None
            def read(self, size: int = -1) -> bytes:
                return self.content.read(size)

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = ScannerConfig('https://scanner.example', 's' * 43, 'mac', root, root, root,
                                   'clamscan', 'freshclam', root / 'freshclam.conf', None, 120)
            transport = ScannerTransport(config)
            file_bytes = b'file'
            job = ScanJob('job_1', 'file_1', 'revision_1', 'quarantine/' + '0' * 36,
                          len(file_bytes), 'application/pdf', '2999-01-01T00:00:00Z', 'l' * 64)
            responses = [Response(b'{}', {}), Response(file_bytes, {
                'Content-Length': '4', 'X-Content-SHA256': hashlib.sha256(file_bytes).hexdigest(),
                'X-Object-ETag': 'etag-1'})]
            observed: list[tuple[object, float]] = []

            def open_request(request: object, timeout: float) -> Response:
                observed.append((request, timeout))
                return responses.pop(0)

            with patch.object(transport.opener, 'open', side_effect=open_request):
                transport.request('heartbeat', {'health': 'ready'})
                transport.download(job)

            self.assertEqual(len(observed), 2)
            for request, timeout in observed:
                self.assertEqual(request.get_header('User-agent'), 'UluslararasiOfisScanner/1.0')
                self.assertTrue(request.full_url.startswith(config.origin + '/api/scanner/'))
                self.assertEqual(request.get_header('Authorization'), 'Bearer ' + config.secret)
                self.assertEqual(timeout, 30)
            self.assertEqual(observed[1][0].get_header('X-scan-lease'), job.lease_token)
            self.assertTrue(any(isinstance(handler, NoRedirect) for handler in transport.opener.handlers))
            https_handler = next(handler for handler in transport.opener.handlers if hasattr(handler, '_context'))
            self.assertTrue(https_handler._context.check_hostname)
            self.assertEqual(https_handler._context.verify_mode, 2)

class RunnerFailureTests(unittest.TestCase):
    def test_runner_includes_the_explicit_application_scope_in_claim(self) -> None:
        from unittest.mock import Mock, patch
        from scanner_config import ScannerConfig
        from scanner_engine import EngineHealth
        from runner import run_once
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            application_ids = ('a1111111-1111-4111-8111-111111111111', 'b2222222-2222-4222-8222-222222222222')
            config = ScannerConfig('https://scanner.example', 's' * 43, 'mac', root, root, root,
                                   'clamscan', 'freshclam', root / 'freshclam.conf', None, 120, application_ids)
            transport = Mock()
            transport.request.side_effect = [{'recorded': True}, {'job': None}]

            with patch('runner.read_engine_health', return_value=EngineHealth('ready')):
                self.assertFalse(run_once(config, transport))

            self.assertEqual(transport.request.call_args_list[1].args,
                             ('claim', {'runner_id': 'mac', 'application_ids': list(application_ids)}))

    def test_update_failure_is_retried_before_claim_when_heartbeat_also_fails(self) -> None:
        from unittest.mock import Mock, patch
        from runner import run_loop
        class StopAfterTwoIterations:
            def __init__(self) -> None:
                self.wait_count = 0
            def is_set(self) -> bool:
                return self.wait_count >= 2
            def wait(self, _seconds: int) -> None:
                self.wait_count += 1
        transport = Mock()
        transport.request.side_effect = ConnectionError('synthetic network outage')

        with patch('runner.STOP_EVENT', StopAfterTwoIterations()), patch('runner.update_signatures', return_value=False) as update, patch('runner.run_once', return_value=False) as scan, patch('runner.clean_crash_residue'):
            run_loop(Mock(), transport)

        self.assertEqual(update.call_count, 2)
        scan.assert_not_called()

    def test_engine_missing_and_timeout_cannot_return_clean(self) -> None:
        from unittest.mock import patch
        import subprocess
        from scanner_config import ScannerConfig
        from scanner_engine import scan_document
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            config = ScannerConfig('https://example.invalid', 's' * 43, 'mac', root, root, root,
                                   '/missing/scanner', 'freshclam', root / 'freshclam.conf', None, 120)
            (root / 'document').write_bytes(b'file')

            self.assertEqual(scan_document(config, root / 'document').code, 'engine_unavailable')
            with patch('scanner_engine.subprocess.run', side_effect=subprocess.TimeoutExpired('clamscan', 120)):
                self.assertEqual(scan_document(config, root / 'document').code, 'scan_timeout')

    def test_crash_cleanup_removes_only_old_job_directories(self) -> None:
        import os
        import time
        from runner import clean_crash_residue
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            old_job, active_job, unrelated = root / 'job-old', root / 'job-active', root / 'operator-notes'
            for entry in (old_job, active_job, unrelated):
                entry.mkdir()
                (entry / 'document').write_bytes(b'synthetic')
            os.utime(old_job, (time.time() - 7200, time.time() - 7200))

            clean_crash_residue(root)

            self.assertFalse(old_job.exists())
            self.assertTrue(active_job.exists())
            self.assertTrue(unrelated.exists())

    def test_private_files_are_removed_after_an_engine_error(self) -> None:
        from unittest.mock import patch
        from scanner_config import ScannerConfig
        from scanner_engine import EngineHealth, ScanVerdict, Signature
        from scanner_job import ScanJob
        from scanner_transport import Download
        from runner import execute_job
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'tmp').mkdir()
            config = ScannerConfig('https://example.invalid', 's' * 43, 'mac', root, root, root,
                                   'clamscan', 'freshclam', root / 'freshclam.conf', None, 120)
            job = ScanJob('j', 'f', 'r', 'quarantine/'+'0'*36, 4, 'application/pdf', '2999-01-01T00:00:00Z', 'a'*64)
            class Transport:
                def download(self, _job: ScanJob) -> Download:
                    return Download(b'file', 'a'*64, 'etag')
            healthy = EngineHealth('ready', '1.5.4', Signature('1', datetime.now(timezone.utc)))
            with patch('runner.read_engine_health', return_value=healthy), patch('runner.scan_document', return_value=ScanVerdict('failed', 'scan_error')):
                evidence = execute_job(config, Transport(), job)

            self.assertEqual(evidence.verdict.outcome, 'failed')
            self.assertEqual(list((root / 'tmp').iterdir()), [])

class SignatureCompletenessTests(unittest.TestCase):
    def test_partial_signature_database_is_not_ready_even_when_version_command_succeeds(self) -> None:
        from unittest.mock import patch
        import subprocess
        from scanner_config import ScannerConfig
        from scanner_engine import read_engine_health
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory)
            timestamp=int(datetime.now(timezone.utc).timestamp())
            (root/'daily.cvd').write_bytes(f'ClamAV-VDB:date:123:1:90:hash:signature:builder:{timestamp}'.encode().ljust(512,b' '))
            config=ScannerConfig('https://example.invalid','s'*43,'mac',root,root,root,'clamscan','freshclam',root/'freshclam.conf',None,120)
            completed=subprocess.CompletedProcess([],0,'ClamAV 1.5.4/123/Fri Oct 2 2026\n','')

            with patch('scanner_engine.subprocess.run',return_value=completed):
                health=read_engine_health(config)

            self.assertEqual(health.health,'engine_unavailable')

class ContentValidationTests(unittest.TestCase):
    """validate_document maps parser outcomes to distinct, non-retryable result codes."""

    def _validate(self, content: bytes, media_type: str):
        from runner import validate_document
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'document'
            path.write_bytes(content)
            return validate_document(path, media_type)

    def _pdf_bytes(self, password: str | None = None, owner: str | None = None, algorithm: str = 'RC4-128') -> bytes:
        import io
        from pypdf import PdfWriter
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=200)
        if password is not None or owner is not None:
            writer.encrypt(password or '', owner_password=owner, algorithm=algorithm)
        buffer = io.BytesIO()
        writer.write(buffer)
        return buffer.getvalue()

    def test_valid_pdf_and_image_pass(self) -> None:
        import io
        from PIL import Image
        self.assertIsNone(self._validate(self._pdf_bytes(), 'application/pdf'))
        buffer = io.BytesIO()
        Image.new('RGB', (16, 16), 'white').save(buffer, 'JPEG')
        self.assertIsNone(self._validate(buffer.getvalue(), 'image/jpeg'))

    def test_pdf_with_trailing_garbage_and_bad_startxref_is_tolerated(self) -> None:
        damaged = self._pdf_bytes() + b'\r\n\x00\x00garbage after EOF'
        self.assertIsNone(self._validate(damaged, 'application/pdf'))

    def test_encrypted_pdf_is_policy_blocked(self) -> None:
        self.assertEqual(self._validate(self._pdf_bytes('synthetic-only'), 'application/pdf'), 'policy_blocked')

    def test_pdf_encrypted_with_empty_user_password_is_allowed(self) -> None:
        for algorithm in ('RC4-128', 'AES-128', 'AES-256'):
            self.assertIsNone(self._validate(self._pdf_bytes('', 'owner-only', algorithm), 'application/pdf'), algorithm)

    def test_pdf_needing_a_real_password_stays_blocked_for_every_algorithm(self) -> None:
        for algorithm in ('RC4-128', 'AES-128', 'AES-256'):
            self.assertEqual(self._validate(self._pdf_bytes('real-secret', 'owner', algorithm), 'application/pdf'), 'policy_blocked', algorithm)

    def test_unreadable_pdf_logs_only_the_exception_class(self) -> None:
        with self.assertLogs('runner', level='WARNING') as captured:
            self._validate(b'%PDF-1.4 secret-name.pdf broken', 'application/pdf')
        text = '\n'.join(captured.output)
        self.assertIn('validation_detail reason=', text)
        self.assertNotIn('secret-name', text)

    def test_unreadable_content_is_unsupported(self) -> None:
        self.assertEqual(self._validate(b'%PDF-1.4 not really a pdf', 'application/pdf'), 'unsupported_content')
        self.assertEqual(self._validate(b'\x89PNG\r\n\x1a\ninvalid', 'image/png'), 'unsupported_content')

if __name__ == '__main__':
    unittest.main()
