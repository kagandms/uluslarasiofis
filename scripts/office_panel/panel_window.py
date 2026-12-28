"""Draws the panel window. What it says is decided in office_status.py, how shapes look in panel_drawing.py."""
from __future__ import annotations

import ctypes
import os
import queue
import threading
import tkinter as tk
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from tkinter import font as tkfont
from tkinter import messagebox

import office_status as office
import panel_drawing as drawing

REFRESH_MS = 10_000
WIDTH, MARGIN, HEADER, CARD_HEIGHT, CARD_GAP, FOOTER = 600, 24, 104, 84, 10, 40
BUTTON_WIDTH, BUTTON_HEIGHT, PILL_HEIGHT = 128, 42, 24
TITLE_BAR_AND_TASKBAR = 84
TOPI_SIZE = 56
TEXT_LEFT = MARGIN + 78
TEXT_WIDTH = WIDTH - MARGIN - 14 - BUTTON_WIDTH - TEXT_LEFT
CHECKING = office.Status(office.STARTING, 'Kontrol ediliyor')
UNKNOWN = office.Status(office.STARTING, 'Bilinmiyor', 'Durum okunamadı')
RESTARTING = office.Status(office.STARTING, 'Yeniden başlıyor', 'Bu birkaç saniye sürer')
RESTART_WARNINGS = {
    'scanner': 'Belge tarama yeniden başlatılsın mı?\n\nTaranmakta olan belge varsa sonra yeniden taranır.',
    'printer': 'Yazdırma yeniden başlatılsın mı?\n\nYazıcı şu an çıktı veriyorsa önce bitmesini bekleyin; yarıda kalabilir.',
    'ocr': 'Belge okuma yeniden başlatılsın mı?\n\nO sırada okunan belge varsa portalda yeniden okutmak gerekir.',
}


def declare_dpi_awareness() -> None:
    """Ask Windows for real pixels; without this it stretches the window and everything looks blurred."""
    if os.name == 'nt':
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(1)
        except (AttributeError, OSError):
            ctypes.windll.user32.SetProcessDPIAware()


def choose_scale(root: tk.Tk, card_count: int, wanted: float | None) -> float:
    """Follow the Windows display scale, but never grow past the screen."""
    scale = wanted or (root.winfo_fpixels('1i') / 96 if os.name == 'nt' else 1.0)
    height = HEADER + card_count * (CARD_HEIGHT + CARD_GAP) + FOOTER + TITLE_BAR_AND_TASKBAR
    return max(0.8, min(scale, root.winfo_screenheight() / height, root.winfo_screenwidth() / (WIDTH + 20)))


class Button(tk.Label):
    """A drawn button: the same on every system, and usable with Tab, Enter and Space."""

    def __init__(self, panel: Panel, command: Callable[[], None]) -> None:
        super().__init__(panel.canvas, text='Yeniden başlat', compound='center', bd=0, padx=0, pady=0,
            highlightthickness=0, bg=drawing.CARD, cursor='hand2', takefocus=True)
        self.panel, self.command = panel, command
        self.urgent = self.enabled = self.focused = self.hovered = False
        for event, name, value in (('<FocusIn>', 'focused', True), ('<FocusOut>', 'focused', False),
                ('<Enter>', 'hovered', True), ('<Leave>', 'hovered', False)):
            self.bind(event, lambda _, name=name, value=value: self.change(**{name: value}))
        for event in ('<ButtonRelease-1>', '<Return>', '<space>'):
            self.bind(event, self.press)

    def change(self, **values: bool) -> None:
        for name, value in values.items():
            setattr(self, name, value)
        lit = self.hovered and self.enabled
        if self.urgent and self.enabled:
            fill = border = drawing.BURGUNDY_DARK if lit else drawing.BURGUNDY
            ink = drawing.CARD
        else:
            fill, border = (drawing.QUIET_HOVER if lit else drawing.CARD), (drawing.QUIET_LINE if self.enabled else drawing.LINE)
            ink = (drawing.INK if self.hovered or self.focused else drawing.MUTED) if self.enabled else drawing.DISABLED
        self.configure(fg=ink, font=self.panel.font(13, self.urgent and self.enabled),
            image=self.panel.image('button', fill, border, self.focused))

    def press(self, _: tk.Event) -> str:
        if self.enabled:
            self.command()
        return 'break'


class CardView:
    """One service. Only what changed is touched, so a refresh never flickers."""

    def __init__(self, panel: Panel, top: int, key: str, title: str, service: office.Service | None) -> None:
        self.panel, self.top, self.service, self.shown = panel, top, service, None
        self.canvas, px = panel.canvas, panel.px
        self.canvas.create_image(px(MARGIN), px(top), anchor='nw', image=panel.image('card'))
        self.canvas.create_image(px(MARGIN + 18), px(top + 20), anchor='nw', image=panel.image('icon', key))
        self.text_left = px(TEXT_LEFT)
        self.title = self.canvas.create_text(self.text_left, 0, anchor='w', text=title, fill=drawing.INK, font=panel.font(16, True))
        self.pill_left = self.text_left + panel.font(16, True).measure(title) + px(10)
        self.pill = self.canvas.create_image(self.pill_left, 0, anchor='w')
        self.pill_text = self.canvas.create_text(0, 0, font=panel.font(12, True))
        self.lines = [self.canvas.create_text(self.text_left, 0, anchor='w', fill=drawing.MUTED, font=panel.font(13)) for _ in range(2)]
        self.button = Button(panel, lambda: panel.ask_restart(service))
        self.window = self.canvas.create_window(px(WIDTH - MARGIN - 14), px(top + CARD_HEIGHT / 2), anchor='e', window=self.button)

    def show(self, status: office.Status, busy: bool) -> None:
        card = office.make_card(status, self.service is not None)
        if (card, busy) == self.shown:
            return
        self.shown = (card, busy)
        px, canvas = self.panel.px, self.canvas
        background, ink, _ = drawing.TONES[card.state]
        image = self.panel.image('pill', self.panel.font(12, True).measure(card.pill) + px(22), background)
        lines = card.lines
        if len(lines) == 1 and ' · ' in lines[0] and self.panel.font(13).measure(lines[0]) > px(TEXT_WIDTH):
            lines = tuple(lines[0].split(' · ', 1))
        # One, two or three rows of text, always centred in the card.
        rows = {0: (42,), 1: (30, 56), 2: (22, 46, 64)}[len(lines)]
        middle = px(self.top + rows[0])
        canvas.coords(self.title, self.text_left, middle)
        canvas.coords(self.pill, self.pill_left, middle)
        canvas.itemconfigure(self.pill, image=image)
        canvas.coords(self.pill_text, self.pill_left + image.width() // 2, middle)
        canvas.itemconfigure(self.pill_text, text=card.pill, fill=ink)
        for index, item in enumerate(self.lines):
            shown = index < len(lines)
            canvas.itemconfigure(item, text=lines[index] if shown else '',
                fill=drawing.INK if index == 0 and card.urgent else drawing.MUTED)
            if shown:
                canvas.coords(item, self.text_left, px(self.top + rows[index + 1]))
        if not card.can_restart and self.button.focused:
            canvas.focus_set()
        canvas.itemconfigure(self.window, state='normal' if card.can_restart else 'hidden')
        self.button.change(urgent=card.urgent, enabled=not busy)


class Panel:
    def __init__(self, root: tk.Tk, scale: float | None = None) -> None:
        self.root = root
        self.results: queue.Queue[Callable[[], None]] = queue.Queue()
        self.busy_key = ''
        self.restarted: dict[str, datetime] = {}
        self.images: dict[tuple, tk.PhotoImage] = {}
        self.fonts: dict[tuple[int, bool], tkfont.Font] = {}
        self.services = office.list_services()
        rows = [(service.key, service.title, service) for service in self.services]
        if office.READER not in self.services:
            rows.append(('ocr', 'Belge okuma', None))
        self.scale = choose_scale(root, len(rows), scale)
        families = set(tkfont.families(root))
        self.family = next((name for name in ('Segoe UI', 'Helvetica Neue') if name in families), 'TkDefaultFont')
        self.strong_family = 'Segoe UI Semibold' if 'Segoe UI Semibold' in families else ''
        px, pc_name = self.px, office.read_pc_name()
        root.title(office.friendly_name(pc_name))
        root.iconphoto(True, tk.PhotoImage(data=drawing.draw_icon('scanner', 1)))
        root.resizable(False, False)
        height = HEADER + len(rows) * (CARD_HEIGHT + CARD_GAP) + FOOTER
        self.canvas = canvas = tk.Canvas(root, width=px(WIDTH), height=px(height), bg=drawing.GROUND, highlightthickness=0, bd=0)
        canvas.pack()
        canvas.create_rectangle(0, 0, px(WIDTH), px(4), fill=drawing.BURGUNDY, width=0)
        self.sign = canvas.create_image(px(MARGIN), px(28), anchor='nw')
        name = canvas.create_text(px(MARGIN + 68), px(36), anchor='w', text=office.friendly_name(pc_name), fill=drawing.BURGUNDY,
            font=self.font(14, True))
        canvas.create_text(canvas.bbox(name)[2] + px(8), px(37), anchor='w', text=pc_name, fill=drawing.MUTED, font=self.font(12))
        self.sentence = canvas.create_text(px(MARGIN + 67), px(64), anchor='w', fill=drawing.INK, font=self.font(28, True))
        self.topi = self.load_topi()
        canvas.create_image(px(WIDTH - MARGIN - 4), px(26), anchor='ne', image=self.topi)
        self.cards = {key: CardView(self, HEADER + index * (CARD_HEIGHT + CARD_GAP), key, title, service)
            for index, (key, title, service) in enumerate(rows)}
        self.footer = canvas.create_text(px(MARGIN + 2), px(height - 21), anchor='w', fill=drawing.MUTED, font=self.font(12))
        self.memory = canvas.create_text(px(WIDTH - MARGIN - 2), px(height - 21), anchor='e', fill=drawing.TONES['warning'][1],
            font=self.font(12))
        self.states: dict[str, office.Status] = {}
        self.render((office.STARTING, 'Kontrol ediliyor'), dict.fromkeys(self.cards, CHECKING), 'Programlara bakılıyor.')
        # Tab then goes to the first button; nothing looks chosen before the user asks for it.
        canvas.focus_set()
        root.after(100, self.drain)
        self.refresh()

    def px(self, value: float) -> int:
        return round(value * self.scale)

    def font(self, size: int, strong: bool = False) -> tkfont.Font:
        """Sizes are pixels (negative for tkinter), so text and shapes grow together."""
        if (size, strong) not in self.fonts:
            family = self.strong_family if strong and self.strong_family else self.family
            self.fonts[size, strong] = tkfont.Font(self.root, family=family, size=-self.px(size),
                weight='bold' if strong and not self.strong_family else 'normal')
        return self.fonts[size, strong]

    def image(self, kind: str, *details) -> tk.PhotoImage:
        """Draw each picture once and keep it; tkinter forgets a picture that nobody holds."""
        if (kind, *details) not in self.images:
            if kind == 'card':
                data = drawing.draw_card(WIDTH - 2 * MARGIN, CARD_HEIGHT, self.scale)
            elif kind == 'icon':
                data = drawing.draw_icon(details[0], self.scale)
            elif kind == 'sign':
                data = drawing.draw_sign(details[0], self.scale)
            elif kind == 'pill':
                data = drawing.draw_pill(details[0] / self.scale, PILL_HEIGHT, self.scale, details[1])
            else:
                data = drawing.draw_button(BUTTON_WIDTH, BUTTON_HEIGHT, self.scale, *details)
            self.images[kind, *details] = tk.PhotoImage(master=self.root, data=data)
        return self.images[kind, *details]

    def load_topi(self) -> tk.PhotoImage | None:
        """Topi was drawn once for each common scale, so she is never stretched. The panel also works without her."""
        sizes = [size for size in (112, 84, 70, 56) if size <= self.px(TOPI_SIZE) + 1] or [56]
        try:
            return tk.PhotoImage(master=self.root, file=str(Path(__file__).with_name(f'topi-{sizes[0]}.png')))
        except tk.TclError:
            return None

    def drain(self) -> None:
        """Apply worker results on the window's own thread; tkinter is not thread safe."""
        while not self.results.empty():
            self.results.get()()
        self.root.after(100, self.drain)

    def refresh(self) -> None:
        if not self.busy_key:
            threading.Thread(target=self.read, daemon=True).start()
        self.root.after(REFRESH_MS, self.refresh)

    def read(self) -> None:
        try:
            now = datetime.now()
            processes = office.list_processes()
            states = {service.key: office.read_service(service, processes, now) for service in self.services}
            if 'ocr' not in states:
                states['ocr'] = office.read_ocr(processes)
            self.results.put(lambda: self.show(states, now))
        except Exception:
            self.results.put(self.show_unreadable)

    def show(self, states: dict[str, office.Status], now: datetime) -> None:
        if self.busy_key:
            return
        self.states = {key: office.settle(status, self.restarted.get(key), now) for key, status in states.items()}
        self.render(office.summarize(list(self.states.values())), self.states, f'Son kontrol {now:%H:%M:%S}',
            office.describe_memory(office.read_free_memory()))

    def show_unreadable(self) -> None:
        if not self.busy_key:
            self.render((office.WARNING, 'Durum okunamadı'), dict.fromkeys(self.cards, UNKNOWN), 'Birazdan yeniden denenecek.')

    def render(self, overall: tuple[str, str], states: dict[str, office.Status], footer: str, memory: str = '') -> None:
        self.canvas.itemconfigure(self.sign, image=self.image('sign', overall[0]))
        self.canvas.itemconfigure(self.sentence, text=overall[1])
        self.canvas.itemconfigure(self.footer, text=footer)
        self.canvas.itemconfigure(self.memory, text=memory)
        for key, status in states.items():
            self.cards[key].show(status, bool(self.busy_key) or status is CHECKING)

    def ask_restart(self, service: office.Service) -> None:
        if self.busy_key or office.is_switched_off(service) \
                or not messagebox.askyesno(service.title, RESTART_WARNINGS[service.key], parent=self.root):
            return
        self.busy_key = service.key
        self.render((office.STARTING, 'Yeniden başlatılıyor'), {**self.states, service.key: RESTARTING},
            f'{service.title} yeniden başlatılıyor. Diğerleri çalışmaya devam ediyor.')
        threading.Thread(target=self.do_restart, args=(service,), daemon=True).start()

    def do_restart(self, service: office.Service) -> None:
        try:
            office.restart(service)
            message = ''
        except Exception:
            message = f'{service.title} yeniden başlatılamadı. Bir dakika bekleyin; hâlâ çalışmıyorsa bilgisayarı yeniden başlatın.'
        self.results.put(lambda: self.finish_restart(service, message))

    def finish_restart(self, service: office.Service, message: str) -> None:
        self.busy_key = ''
        if message:
            messagebox.showerror('Ofis Bilgisayarı', message, parent=self.root)
        else:
            self.restarted[service.key] = datetime.now()
        threading.Thread(target=self.read, daemon=True).start()


def main() -> None:
    declare_dpi_awareness()
    root = tk.Tk()
    Panel(root)
    root.mainloop()
