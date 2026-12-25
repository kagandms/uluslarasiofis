"""The engine keeps the settings measured on the office PC."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'scanner'))

import ocr_engine


class OcrEngineTests(unittest.TestCase):
    def test_lines_are_read_one_by_one_and_windows_uses_every_processor(self) -> None:
        for system, expected in (('nt', {'intra_op_num_threads': 8}), ('posix', None)):
            pipeline = mock.Mock()
            with tempfile.TemporaryDirectory() as directory, mock.patch.dict(os.environ), \
                    mock.patch.dict(sys.modules, {'paddleocr': SimpleNamespace(PaddleOCR=pipeline)}), \
                    mock.patch.object(ocr_engine, 'os', SimpleNamespace(name=system, environ=os.environ, cpu_count=lambda: 8)):
                ocr_engine.OcrEngine(Path(directory))
            settings = pipeline.call_args.kwargs
            self.assertEqual(settings['text_recognition_batch_size'], 1)
            self.assertEqual(settings.get('engine_config'), expected)


if __name__ == '__main__':
    unittest.main()
