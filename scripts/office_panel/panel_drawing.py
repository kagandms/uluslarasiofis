"""Smooth shapes for the panel window. Windows draws tkinter's own circles and corners with jagged edges, so each shape
is computed here at the screen's real pixel size and handed over as a PNG. Needs neither tkinter nor any package."""
from __future__ import annotations

import math
import struct
import zlib

GROUND, CARD, LINE, SHADOW = '#f3f4f6', '#ffffff', '#e1e4e8', '#e9ebee'
INK, MUTED = '#1f2933', '#56616d'
BURGUNDY, BURGUNDY_DARK, BURGUNDY_SOFT = '#7e1830', '#641126', '#fbf2f4'
QUIET_LINE, QUIET_HOVER, DISABLED = '#c5cad1', '#f3f4f6', '#6b7280'
# state: (pill background, pill text, round header sign)
TONES = {'running': ('#e2f3e9', '#14663f', '#1a7f4b'), 'warning': ('#fdeccf', '#7f4304', '#b45309'),
    'stopped': ('#b3261e', '#ffffff', '#b3261e'), 'off': ('#e6e8ec', '#4a5461', '#6b7280'),
    'starting': ('#e3edf7', '#28527a', '#3b6c99')}


def parse_color(color: str) -> tuple[int, int, int]:
    return tuple(bytes.fromhex(color[1:]))


class Picture:
    """An opaque RGB picture. Shapes take unscaled sizes; an edge pixel gets the share of colour that the shape covers."""

    def __init__(self, width: float, height: float, scale: float, background: str) -> None:
        self.scale = scale
        self.width, self.height = max(1, round(width * scale)), max(1, round(height * scale))
        self.rows = [bytearray(parse_color(background) * self.width) for _ in range(self.height)]

    def _blend(self, x: int, y: int, share: float, color: tuple[int, int, int]) -> None:
        row, start = self.rows[y], x * 3
        for channel in range(3):
            row[start + channel] = round(row[start + channel] * (1 - share) + color[channel] * share)

    def _paint(self, box: tuple[float, float, float, float], distance, color: str) -> None:
        rgb = parse_color(color)
        for y in range(max(0, math.floor(box[1]) - 1), min(self.height, math.ceil(box[3]) + 1)):
            for x in range(max(0, math.floor(box[0]) - 1), min(self.width, math.ceil(box[2]) + 1)):
                share = min(1.0, 0.5 - distance(x + 0.5, y + 0.5))
                if share > 0:
                    self._blend(x, y, share, rgb)

    def box(self, left: float, top: float, right: float, bottom: float, radius: float, color: str, border: str = '') -> None:
        """A filled box with round corners. Its sides sit on whole pixels, so straight edges stay sharp."""
        left, top, right, bottom = (round(value * self.scale) for value in (left, top, right, bottom))
        radius *= self.scale
        if border:
            self._fill(left, top, right, bottom, radius, border)
            edge = max(1, round(self.scale))
            left, top, right, bottom, radius = left + edge, top + edge, right - edge, bottom - edge, radius - edge
        self._fill(left, top, right, bottom, radius, color)

    def _fill(self, left: int, top: int, right: int, bottom: int, radius: float, color: str) -> None:
        radius = min(radius, (right - left) / 2, (bottom - top) / 2)
        rgb, corner = parse_color(color), math.ceil(radius)
        for y in range(max(0, top), min(self.height, bottom)):
            down = max(top + radius - y - 0.5, y + 0.5 - bottom + radius, 0)
            inset = corner if down else 0
            for step in range(inset):
                share = min(1.0, 0.5 + radius - math.hypot(radius - step - 0.5, down))
                if share > 0:
                    for x in {left + step, right - 1 - step}:
                        self._blend(x, y, share, rgb)
            if right - left > 2 * inset:
                self.rows[y][(left + inset) * 3:(right - inset) * 3] = bytes(rgb * (right - left - 2 * inset))

    def line(self, points: list[tuple[float, float]], width: float, color: str) -> None:
        """A stroke with round ends through the points."""
        scaled, half = [(x * self.scale, y * self.scale) for x, y in points], width * self.scale / 2

        def distance(x: float, y: float) -> float:
            nearest = math.inf
            for (ax, ay), (bx, by) in zip(scaled, scaled[1:]):
                dx, dy = bx - ax, by - ay
                share = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / ((dx * dx + dy * dy) or 1)))
                nearest = min(nearest, math.hypot(x - ax - share * dx, y - ay - share * dy))
            return nearest - half

        xs, ys = zip(*scaled)
        self._paint((min(xs) - half, min(ys) - half, max(xs) + half, max(ys) + half), distance, color)

    def ring(self, x: float, y: float, radius: float, width: float, color: str) -> None:
        """A circle line, or a filled circle when the radius is zero (the width is then its diameter)."""
        cx, cy, size, half = x * self.scale, y * self.scale, radius * self.scale, width * self.scale / 2
        reach = size + half
        self._paint((cx - reach, cy - reach, cx + reach, cy + reach),
            lambda px, py: abs(math.hypot(px - cx, py - cy) - size) - half, color)

    def disc(self, x: float, y: float, radius: float, color: str) -> None:
        self.ring(x, y, 0, radius * 2, color)

    def png(self) -> bytes:
        def chunk(kind: bytes, data: bytes) -> bytes:
            return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
        pixels = zlib.compress(b''.join(b'\0' + bytes(row) for row in self.rows), 1)
        return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', self.width, self.height, 8, 2, 0, 0, 0)) \
            + chunk(b'IDAT', pixels) + chunk(b'IEND', b'')


def draw_card(width: float, height: float, scale: float) -> bytes:
    """A white card with a hairline border and a soft lower edge; the last two units are the shadow."""
    picture = Picture(width, height + 2, scale, GROUND)
    picture.box(0, 2, width, height + 2, 12, SHADOW)
    picture.box(0, 0, width, height, 12, CARD, LINE)
    return picture.png()


def draw_pill(width: float, height: float, scale: float, color: str) -> bytes:
    picture = Picture(width, height, scale, CARD)
    picture.box(0, 0, width, height, height / 2, color)
    return picture.png()


def draw_button(width: float, height: float, scale: float, fill: str, border: str, focused: bool) -> bytes:
    """A button with a 4 unit margin that holds the focus ring."""
    picture = Picture(width, height, scale, CARD)
    if focused:
        picture.box(0, 0, width, height, 12, BURGUNDY)
        picture.box(2, 2, width - 2, height - 2, 10, CARD)
    picture.box(4, 4, width - 4, height - 4, 8, fill, border)
    return picture.png()


def draw_sign(state: str, scale: float) -> bytes:
    """The large round sign beside the overall sentence; its shape differs too, not only its colour."""
    picture = Picture(52, 52, scale, GROUND)
    picture.disc(26, 26, 26, TONES[state][2])
    if state == 'running':
        picture.line([(16, 27), (23, 34), (37, 19)], 4.5, CARD)
    elif state in ('warning', 'stopped'):
        picture.line([(26, 14), (26, 28)], 5, CARD)
        picture.disc(26, 37, 3, CARD)
    elif state == 'off':
        picture.line([(17, 26), (35, 26)], 4.5, CARD)
    else:
        for x in (15, 26, 37):
            picture.disc(x, 26, 3.2, CARD)
    return picture.png()


def draw_icon(key: str, scale: float) -> bytes:
    """A 44 unit tile: a shield for scanning, a printer, a page under a lens for reading."""
    picture, pen = Picture(44, 44, scale, CARD), 2.2
    picture.box(0, 0, 44, 44, 11, BURGUNDY_SOFT)
    if key == 'scanner':
        picture.line([(22, 10), (32, 13.5), (32, 21.5), (30.5, 26.5), (27, 30.8), (22, 34), (17, 30.8), (13.5, 26.5),
            (12, 21.5), (12, 13.5), (22, 10)], pen, BURGUNDY)
        picture.line([(17.5, 21.8), (21, 25.3), (27, 18.6)], pen, BURGUNDY)
    elif key == 'printer':
        picture.line([(16, 17), (16, 10.5), (28, 10.5), (28, 17)], pen, BURGUNDY)
        picture.line([(16, 28.5), (11, 28.5), (11, 17.5), (33, 17.5), (33, 28.5), (28, 28.5)], pen, BURGUNDY)
        picture.line([(16, 24.5), (28, 24.5), (28, 33.5), (16, 33.5), (16, 24.5)], pen, BURGUNDY)
        picture.disc(29, 21, 1.3, BURGUNDY)
    else:
        picture.line([(19, 33.5), (12.5, 33.5), (12.5, 10.5), (23.5, 10.5), (29.5, 16.5), (29.5, 18)], pen, BURGUNDY)
        picture.line([(17, 17), (22, 17)], pen, BURGUNDY)
        picture.line([(17, 22.5), (19, 22.5)], pen, BURGUNDY)
        picture.ring(26.5, 26, 4.6, pen, BURGUNDY)
        picture.line([(30, 29.5), (33.5, 33)], 2.6, BURGUNDY)
    return picture.png()


def contrast(first: str, second: str) -> float:
    """WCAG contrast ratio of two colours."""
    def luminance(color: str) -> float:
        parts = [value / 255 for value in parse_color(color)]
        red, green, blue = (part / 12.92 if part <= 0.04045 else ((part + 0.055) / 1.055) ** 2.4 for part in parts)
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue
    light, dark = sorted((luminance(first), luminance(second)), reverse=True)
    return (light + 0.05) / (dark + 0.05)
