"""Child process: reads framed documents on stdin and answers one JSON line each. Never logs document text."""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

MAX_BYTES = 10 * 1024 * 1024


def serve(source, sink, read) -> None:
    """Answer frames (a decimal byte count line, then that many bytes) until stdin closes."""
    while header := source.readline(32):
        size = int(header)
        if not 0 < size <= MAX_BYTES:
            raise ValueError('frame_invalid')
        content = source.read(size)
        if len(content) != size:
            return
        try:
            text, page_count = read(content)
            answer = {'ok': True, 'text': text, 'page_count': page_count}
        except Exception as error:
            answer = {'ok': False, 'error': type(error).__name__}
        sink.write(json.dumps(answer).encode() + b'\n')
        sink.flush()


def main() -> int:
    # Libraries print to stdout; keep the real one for answers and send everything else to stderr.
    sink = os.fdopen(os.dup(sys.stdout.fileno()), 'wb')
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    from ocr_engine import OcrEngine
    engine = OcrEngine(Path(sys.argv[1]))
    sink.write(b'{"ready": true}\n')
    sink.flush()
    serve(sys.stdin.buffer, sink, engine.read)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
