"""Scanner-side handle on the OCR child process. An OCR problem never affects virus scanning."""
from __future__ import annotations

import json
import queue
import subprocess
import threading
from pathlib import Path

START_TIMEOUT_SECONDS = 120
READ_TIMEOUT_SECONDS = 90


class OcrClient:
    def __init__(self, python: Path, model_directory: Path, script: Path | None = None) -> None:
        self._command = [str(python), str(script or Path(__file__).with_name('ocr_worker.py')), str(model_directory)]
        self._process: subprocess.Popen[bytes] | None = None
        self._answers: queue.Queue[bytes] = queue.Queue()

    def _start(self) -> None:
        self._answers = answers = queue.Queue()
        self._process = process = subprocess.Popen(self._command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))

        def pump() -> None:
            for line in process.stdout:
                answers.put(line)
            answers.put(b'')

        threading.Thread(target=pump, daemon=True).start()
        self._receive(START_TIMEOUT_SECONDS)

    def _receive(self, timeout: float) -> dict[str, object]:
        line = self._answers.get(timeout=timeout)
        if not line:
            raise RuntimeError('ocr_worker_stopped')
        return json.loads(line)

    def read(self, content: bytes, timeout: float = READ_TIMEOUT_SECONDS) -> tuple[str, int] | None:
        """Return (text, page count), or None when the document could not be read. A stuck worker is replaced."""
        try:
            if self._process is None or self._process.poll() is not None:
                self._start()
            self._process.stdin.write(f'{len(content)}\n'.encode() + content)
            self._process.stdin.flush()
            answer = self._receive(timeout)
        except (OSError, RuntimeError, ValueError, queue.Empty):
            self.close()
            return None
        return (str(answer['text']), int(answer['page_count'])) if answer.get('ok') else None

    def close(self) -> None:
        """Stop the child process if it is running."""
        process, self._process = self._process, None
        if process is None:
            return
        process.kill()
        process.wait(timeout=10)
        for stream in (process.stdin, process.stdout):
            try:
                stream.close()
            except OSError:
                pass
