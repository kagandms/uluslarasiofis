"""Local OCR engine (PP-OCRv5 Latin on ONNX Runtime). Runs only inside the separate OCR virtual environment."""
from __future__ import annotations

import io
import os
from pathlib import Path

ENGINE_ID = 'ppocrv5-latin-onnx-1'
MODEL_NAMES = {'doc_orientation_classify': 'PP-LCNet_x1_0_doc_ori', 'text_detection': 'PP-OCRv5_mobile_det',
               'text_recognition': 'latin_PP-OCRv5_mobile_rec'}
MAX_EDGE_PX = 2300
PDF_SCALE = 200 / 72
MAX_IMAGE_PIXELS = 60_000_000
# On real uploads an upright page scored 0.90-0.98 and a page read upside down or sideways 0.28-0.74.
TRUSTED_SCORE = 0.9


def read_first_page(content: bytes):
    """Decode an image, or render page 1 of a PDF, as a bounded RGB image. Returns (image, page_count)."""
    from PIL import Image, ImageOps
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS
    if content[:1024].lstrip().startswith(b'%PDF'):
        import pypdfium2
        document = pypdfium2.PdfDocument(content)
        try:
            page = document[0]
            scale = min(PDF_SCALE, MAX_EDGE_PX / max(page.get_size()))
            return page.render(scale=scale).to_pil().convert('RGB'), len(document)
        finally:
            document.close()
    image = ImageOps.exif_transpose(Image.open(io.BytesIO(content)))
    image.thumbnail((MAX_EDGE_PX, MAX_EDGE_PX))
    return image.convert('RGB'), 1


def read_quality(page) -> tuple[float, float]:
    """Return (average confidence per character, confidence times characters) of one read."""
    total = sum(len(text) for text in page['rec_texts'])
    confident = float(sum(len(text) * score for text, score in zip(page['rec_texts'], page['rec_scores'])))
    return (confident / total if total else 0.0), confident


def has_sideways_lines(page) -> bool:
    """The engine reads tall lines too, but then their order and boxes do not match the upright page."""
    tall = sum(len(text) for text, (left, top, right, bottom) in zip(page['rec_texts'], page['rec_boxes'])
               if len(text) > 3 and bottom - top > 1.5 * (right - left))
    return tall * 2 > sum(len(text) for text in page['rec_texts'])


class OcrEngine:
    def __init__(self, model_directory: Path) -> None:
        """Load the models. The first call on a PC downloads them; later calls read the local copy only."""
        os.environ['PADDLE_PDX_CACHE_HOME'] = str(model_directory)
        os.environ.setdefault('PADDLE_PDX_MODEL_SOURCE', 'huggingface')
        os.environ['PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK'] = 'True'
        from paddleocr import PaddleOCR
        # Reading lines one by one avoids padding short lines to the widest one. With all logical processors on Windows
        # this halved a dense page on the office PC (9.3 to 4.8 seconds) with the same accuracy.
        settings: dict[str, object] = {'text_recognition_batch_size': 1}
        if os.name == 'nt':
            settings['engine_config'] = {'intra_op_num_threads': os.cpu_count() or 4}
        for role, name in MODEL_NAMES.items():
            settings[f'{role}_model_name'] = name
            local_model = model_directory / 'official_models' / f'{name}_onnx'
            if local_model.is_dir():
                settings[f'{role}_model_dir'] = str(local_model)
        self._pipeline = PaddleOCR(**settings, use_doc_orientation_classify=True, use_doc_unwarping=False,
                                   use_textline_orientation=False, engine='onnxruntime', device='cpu')

    def read(self, content: bytes) -> tuple[str, int]:
        """Return (text of page 1, page count). Nothing is written to disk."""
        lines, page_count = self.read_lines(content)
        return '\n'.join(line[0] for line in lines), page_count

    def read_lines(self, content: bytes) -> tuple[list[tuple[str, int, int, int, int]], int]:
        """Return (page 1 lines as text, left, top, right, bottom; page count). Nothing is written to disk."""
        import numpy
        image, page_count = read_first_page(content)
        page = self._read_upright(numpy.array(image)[:, :, ::-1].copy(), lambda pixels, turns: numpy.rot90(pixels, turns).copy())
        return [(text, *(int(value) for value in box)) for text, box in zip(page['rec_texts'], page['rec_boxes'])], page_count

    def _read_upright(self, pixels, turn):
        """Read the page as the direction model turned it; when that read looks wrong, try the other directions."""
        best = self._pipeline.predict(pixels)[0]
        if not best['rec_texts']:
            return best
        upright = best['doc_preprocessor_res']['output_img']

        def read_turned(quarter_turns: int):
            return self._pipeline.predict(turn(upright, quarter_turns), use_doc_orientation_classify=False)[0]

        turns = 0
        for quarter_turns in (2, 3):
            if read_quality(best)[0] >= TRUSTED_SCORE:
                break
            other = read_turned(quarter_turns)
            if read_quality(other)[1] > read_quality(best)[1]:
                best, turns = other, quarter_turns
        if has_sideways_lines(best):
            other = read_turned(turns + 1)
            if read_quality(other)[0] >= TRUSTED_SCORE and read_quality(other)[1] >= read_quality(best)[1] * 0.9:
                best = other
        return best
