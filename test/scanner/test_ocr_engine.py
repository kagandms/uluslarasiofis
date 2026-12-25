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


class PageDirectionTests(unittest.TestCase):
    """Pages are quarter turns away from upright (0); the fake reader answers with the confidence and line box of each."""

    WIDE, TALL = (0, 0, 90, 10), (0, 0, 10, 90)

    def read(self, first_guess: int, answers: dict[int, tuple[float, tuple[int, int, int, int]]]):
        turns_read = []

        def predict(page, use_doc_orientation_classify=True):
            page = first_guess if use_doc_orientation_classify else page
            turns_read.append(page)
            score, box = answers[page]
            return [{'rec_texts': [f'yon {page}'], 'rec_scores': [score], 'rec_boxes': [box],
                     'doc_preprocessor_res': {'output_img': page}}]

        engine = object.__new__(ocr_engine.OcrEngine)
        engine._pipeline = SimpleNamespace(predict=predict)
        best = engine._read_upright(None, lambda page, turns: (page + turns) % 4)
        return best['rec_texts'][0], turns_read

    def test_trusted_page_is_read_once(self) -> None:
        self.assertEqual(self.read(0, {0: (0.96, self.WIDE)}), ('yon 0', [0]))

    def test_every_wrong_guess_ends_on_the_upright_page(self) -> None:
        answers = {0: (0.96, self.WIDE), 1: (0.35, self.TALL), 2: (0.36, self.WIDE), 3: (0.95, self.TALL)}
        for guess in (1, 2, 3):
            text, turns_read = self.read(guess, answers)
            self.assertEqual(text, 'yon 0', guess)
            self.assertLessEqual(len(turns_read), 4)

    def test_poor_scan_keeps_its_best_read(self) -> None:
        answers = {0: (0.75, self.WIDE), 1: (0.4, self.TALL), 2: (0.5, self.WIDE), 3: (0.7, self.TALL)}
        self.assertEqual(self.read(0, answers), ('yon 0', [0, 2, 3]))

    def test_empty_page_is_not_read_again(self) -> None:
        engine = object.__new__(ocr_engine.OcrEngine)
        predict = mock.Mock(return_value=[{'rec_texts': [], 'rec_scores': [], 'rec_boxes': []}])
        engine._pipeline = SimpleNamespace(predict=predict)
        self.assertEqual(engine._read_upright(None, None)['rec_texts'], [])
        self.assertEqual(predict.call_count, 1)


if __name__ == '__main__':
    unittest.main()
