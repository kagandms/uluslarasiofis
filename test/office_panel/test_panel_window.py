from __future__ import annotations

import importlib.util
import struct
import sys
import unittest
import zlib
from importlib.machinery import SourceFileLoader
from pathlib import Path
from unittest.mock import patch

PANEL = Path(__file__).resolve().parents[2] / 'scripts' / 'office_panel'
sys.path.insert(0, str(PANEL))

import office_status as office
import panel_drawing as drawing

try:
    import tkinter
    tkinter.Tk().destroy()
    import panel_window
except Exception:  # no tkinter, or no screen to draw on
    panel_window = None

class DrawingTests(unittest.TestCase):
    def test_every_text_is_readable_on_its_background(self) -> None:
        pairs = [(ink, back) for back, ink, _ in drawing.TONES.values()] + [(drawing.INK, drawing.CARD), (drawing.INK, drawing.GROUND),
            (drawing.INK, drawing.QUIET_HOVER), (drawing.MUTED, drawing.CARD), (drawing.MUTED, drawing.GROUND),
            (drawing.CARD, drawing.BURGUNDY), (drawing.CARD, drawing.BURGUNDY_DARK), (drawing.BURGUNDY, drawing.GROUND),
            (drawing.DISABLED, drawing.CARD), (drawing.TONES['warning'][1], drawing.GROUND)] + [(drawing.CARD, sign) for _, _, sign in drawing.TONES.values()]
        for ink, back in pairs:
            self.assertGreaterEqual(drawing.contrast(ink, back), 4.5, (ink, back))

    def test_pictures_have_the_real_pixel_size_and_even_borders(self) -> None:
        for scale in (1, 1.25, 1.5, 2):
            png = drawing.draw_button(128, 42, scale, '#ffffff', '#000000', False)
            width, height = struct.unpack('>II', png[16:24])
            self.assertEqual((width, height), (round(128 * scale), round(42 * scale)))
            size = struct.unpack('>I', png[33:37])[0]
            pixels, stride = zlib.decompress(png[41:41 + size]), width * 3 + 1
            self.assertEqual(len(pixels), stride * height)
            row = pixels[stride * (height // 2) + 1:stride * (height // 2 + 1)][::3]
            column = pixels[1 + width // 2 * 3::stride]
            for line in (row, column):
                line, edge = line.strip(b'\xff'), bytes(max(1, round(scale)))
                self.assertEqual(line, edge + b'\xff' * (len(line) - 2 * len(edge)) + edge)
        for state in drawing.TONES:
            self.assertTrue(drawing.draw_sign(state, 1.25).startswith(b'\x89PNG'))


class EntryTests(unittest.TestCase):
    def test_ensure_needs_no_window_and_reports_failure(self) -> None:
        loader = SourceFileLoader('office_panel_entry', str(PANEL / 'office_panel.pyw'))
        entry = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
        with patch.object(sys, 'dont_write_bytecode', True):
            loader.exec_module(entry)
        self.assertNotIn('tkinter', (PANEL / 'office_panel.pyw').read_text(encoding='utf-8'))
        self.assertNotIn('tkinter', (PANEL / 'office_status.py').read_text(encoding='utf-8'))
        with patch('office_status.list_processes', return_value=[]), patch('office_status.start_missing') as start:
            self.assertEqual(entry.ensure(), 0)
            start.side_effect = RuntimeError
            self.assertEqual(entry.ensure(), 1)


@unittest.skipIf(panel_window is None, 'needs tkinter and a screen')
class WindowTests(unittest.TestCase):
    def setUp(self) -> None:
        services = (*office.SERVICES, office.READER)
        for name, value in (('list_services', lambda: services), ('read_pc_name', lambda: 'okul-pc-runner-2'),
                ('list_processes', lambda: []), ('is_switched_off', lambda service: False),
                ('read_service', lambda *_: office.Status('running', 'Çalışıyor'))):
            patcher = patch(f'office_status.{name}', value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.root = tkinter.Tk()
        self.root.withdraw()
        self.addCleanup(self.root.destroy)

    def make(self, scale: float) -> object:
        with patch('panel_window.Panel.refresh'):
            return panel_window.Panel(self.root, scale)

    def test_all_known_sentences_fit_beside_the_button(self) -> None:
        texts = [office.capitalize(text) for text in office.REASONS.values()] + [f'Son tarama 26.12 13:53: {text}' for text in
            office.SCAN_RESULTS.values()] + ['Yazıcı hazır değil (kapalı, kâğıt veya ağ)', 'Kapandı, kendiliğinden yeniden açılıyor',
            'Program çalışmıyor. Yeniden başlatın.', 'Son okuma 26.12 13:53 (14,8 sn)']
        panel = self.make(1.25)
        for text in texts:
            self.assertLessEqual(panel.font(13).measure(text), panel.px(panel_window.TEXT_WIDTH), text)

    def test_low_memory_hint_fits_and_is_not_a_problem(self) -> None:
        for scale in (1, 1.25, 1.5):
            panel = self.make(scale)
            with patch('office_status.read_free_memory', return_value=0.5):
                panel.show({key: office.Status('running', 'Çalışıyor') for key in panel.cards}, office.datetime(2026, 12, 25, 20, 48, 48))
            self.assertGreater(panel.canvas.bbox(panel.memory)[0], panel.canvas.bbox(panel.footer)[2] + panel.px(12))
            self.assertEqual(panel.canvas.itemcget(panel.sentence, 'text'), 'Her şey çalışıyor')
            panel.canvas.destroy()

    def test_refresh_updates_in_place_and_hides_the_button_when_off(self) -> None:
        panel = self.make(1)
        now = office.datetime(2026, 12, 25, 14, 10)
        items = panel.canvas.find_all()
        panel.show({'scanner': office.Status('off', 'Bilerek kapalı', 'x'), 'printer': office.Status('stopped', 'Durdu', 'x'),
            'ocr': office.Status('running', 'Çalışıyor', 'Son tarama 26.12 13:53: taranamadı veya reddedildi · Bugün 12 belge')}, now)
        self.assertEqual(panel.canvas.find_all(), items)
        self.assertEqual(panel.canvas.itemcget(panel.sentence, 'text'), '1 sorun var')
        self.assertEqual([panel.canvas.itemcget(card.window, 'state') for card in panel.cards.values()], ['hidden', 'normal', 'normal'])
        self.assertEqual([card.button.urgent for card in panel.cards.values()], [False, True, False])
        self.assertEqual(panel.canvas.itemcget(panel.cards['ocr'].lines[1], 'text'), 'Bugün 12 belge')

    def test_restart_asks_first_and_failure_is_told(self) -> None:
        panel = self.make(1)
        panel.show({key: office.Status('running', 'Çalışıyor') for key in panel.cards}, office.datetime(2026, 12, 25, 14, 10))
        button = panel.cards['scanner'].button
        with patch('panel_window.messagebox.askyesno', return_value=False) as ask, patch('panel_window.threading.Thread') as thread:
            button.press(None)
            ask.assert_called_once()
            thread.assert_not_called()
            ask.return_value = True
            button.press(None)
            thread.assert_called_once()
            self.assertEqual(panel.canvas.itemcget(panel.sentence, 'text'), 'Yeniden başlatılıyor')
            button.press(None)
            self.assertEqual(ask.call_count, 2)
        with patch('panel_window.office.restart', side_effect=RuntimeError), patch('panel_window.threading.Thread'), \
                patch('panel_window.messagebox.showerror') as error:
            panel.do_restart(office.SERVICES[0])
            panel.results.get()()
            error.assert_called_once()
        self.assertEqual((panel.busy_key, panel.restarted), ('', {}))


if __name__ == '__main__':
    unittest.main()
