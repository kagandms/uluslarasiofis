"""Speed and Turkish accuracy check on synthetic pages. Run by setup-ocr.ps1; uses no real document and no portal."""
from __future__ import annotations

import io
import os
import sys
import time
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from ocr_engine import ENGINE_ID, OcrEngine

LINES = ['ÖĞRENCİ BELGESİ aktif öğrenci kaydı doğrulanmıştır, Doğum Tarihi 01.02.2003',
         'Sağlık sigortası başlangıç tarihi ve bitiş tarihi: 12.10.2026',
         'YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI İŞLETME (İNGİLİZCE)',
         'Taahhütname ile yurt ücreti ödendiğini gösterir makbuz']
FONTS = [Path(os.environ.get('WINDIR', r'C:\Windows')) / 'Fonts' / 'times.ttf',
         Path('/System/Library/Fonts/Supplemental/Times New Roman.ttf')]
MIN_WORD_ACCURACY = 0.95
MAX_DENSE_PAGE_SECONDS = 20


def make_page(line_count: int, rotation: int = 0) -> tuple[bytes, list[str]]:
    font = ImageFont.truetype(str(next(path for path in FONTS if path.exists())), 26)
    page = Image.new('RGB', (1654, 2339), 'white')
    draw = ImageDraw.Draw(page)
    lines = [LINES[index % len(LINES)] for index in range(line_count)]
    for index, line in enumerate(lines):
        draw.text((120, 80 + index * 31), line, font=font, fill=(40, 40, 40))
    stream = io.BytesIO()
    page.rotate(rotation, expand=True).save(stream, 'JPEG', quality=90)
    return stream.getvalue(), ' '.join(lines).split()


def word_accuracy(text: str, expected: list[str]) -> float:
    found = text.split()
    hits = 0
    for word in expected:
        if word in found:
            found.remove(word)
            hits += 1
    return hits / len(expected)


def main() -> int:
    started = time.monotonic()
    engine = OcrEngine(Path(sys.argv[1]))
    print(f'Motor: {ENGINE_ID} | yukleme: {time.monotonic() - started:.1f} sn')
    engine.read(make_page(4)[0])
    passed = True
    for label, line_count, rotation in (('Normal sayfa', 15, 0), ('Yogun sayfa', 70, 0), ('Yan donmus sayfa', 15, 90)):
        content, expected = make_page(line_count, rotation)
        started = time.monotonic()
        text, _ = engine.read(content)
        seconds = time.monotonic() - started
        accuracy = word_accuracy(text, expected)
        good = accuracy >= MIN_WORD_ACCURACY and seconds <= MAX_DENSE_PAGE_SECONDS
        passed = passed and good
        print(f'{label}: {seconds:.1f} sn | dogru kelime %{accuracy * 100:.0f} | {"TAMAM" if good else "SORUN"}')
    print('SONUC: ' + ('HAZIR' if passed else 'UYGUN DEGIL'))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
