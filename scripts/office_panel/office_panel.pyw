"""One small window for the office PC services. `--ensure` starts missing services without a window."""
from __future__ import annotations

import queue
import sys
import threading
import tkinter as tk
from collections.abc import Callable
from datetime import datetime
from tkinter import messagebox

import office_status as office

REFRESH_MS = 10_000
COLORS = {office.RUNNING: '#1a7f4b', office.WARNING: '#b45309', office.STOPPED: '#b3261e', office.OFF: '#6b7280'}
INK, MUTED, LINE, PAPER = '#1f2933', '#5b6672', '#e2e6ea', '#ffffff'
FONT = 'Segoe UI'
RESTART_WARNINGS = {
    'scanner': 'Belge tarama yeniden başlatılsın mı?\n\nTaranmakta olan belge varsa sonra yeniden taranır.',
    'printer': 'Yazdırma yeniden başlatılsın mı?\n\nYazıcı şu an çıktı veriyorsa önce bitmesini bekleyin; yarıda kalabilir.',
    'ocr': 'Belge okuma yeniden başlatılsın mı?\n\nO sırada okunan belge varsa portalda yeniden okutmak gerekir.',
}


class Panel:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.results: queue.Queue[Callable[[], None]] = queue.Queue()
        self.busy = False
        self.rows: dict[str, tuple[tk.Label, tk.Label, tk.Label]] = {}
        self.buttons: list[tk.Button] = []
        root.title('Ofis Bilgisayarı')
        root.configure(bg=PAPER, padx=24, pady=20)
        root.resizable(False, False)
        self.services = office.list_services()
        for service in self.services:
            self.add_row(service.key, service.title, service)
        if office.READER not in self.services:
            self.add_row('ocr', 'Belge okuma', None)
        self.footer = tk.Label(root, text='Kontrol ediliyor...', bg=PAPER, fg=MUTED, font=(FONT, 9), anchor='w')
        self.footer.pack(fill='x', pady=(12, 0))
        root.after(100, self.drain)
        self.refresh()

    def add_row(self, key: str, title: str, service: office.Service | None) -> None:
        row = tk.Frame(self.root, bg=PAPER)
        row.pack(fill='x')
        row.columnconfigure(1, weight=1, minsize=390)
        dot = tk.Label(row, text='●', bg=PAPER, fg=MUTED, font=(FONT, 14))
        dot.grid(row=0, column=0, rowspan=2, padx=(0, 12), pady=10)
        heading = tk.Label(row, text=title, bg=PAPER, fg=INK, font=(FONT, 11, 'bold'), anchor='w')
        heading.grid(row=0, column=1, sticky='sw', pady=(10, 0))
        text = tk.Label(row, text='Kontrol ediliyor...', bg=PAPER, fg=MUTED, font=(FONT, 10), anchor='w',
            justify='left', wraplength=380)
        text.grid(row=1, column=1, sticky='nw', pady=(0, 10))
        if service is not None:
            button = tk.Button(row, text='Yeniden başlat', font=(FONT, 10), padx=10, command=lambda: self.ask_restart(service))
            button.grid(row=0, column=2, rowspan=2, padx=(16, 0))
            self.buttons.append(button)
        tk.Frame(self.root, bg=LINE, height=1).pack(fill='x')
        self.rows[key] = (dot, text, heading)

    def drain(self) -> None:
        """Apply worker results on the window's own thread; tkinter is not thread safe."""
        while not self.results.empty():
            self.results.get()()
        self.root.after(100, self.drain)

    def refresh(self) -> None:
        if not self.busy:
            threading.Thread(target=self.read, daemon=True).start()
        self.root.after(REFRESH_MS, self.refresh)

    def read(self) -> None:
        try:
            now = datetime.now()
            processes = office.list_processes()
            states = {service.key: office.read_service(service, processes, now) for service in self.services}
            states.setdefault('ocr', office.read_ocr(processes))
            self.results.put(lambda: self.show(states, now))
        except Exception:
            self.results.put(lambda: self.footer.configure(text='Durum okunamadı. Birazdan yeniden denenecek.', fg=COLORS['stopped']))

    def show(self, states: dict[str, office.Status], now: datetime) -> None:
        if self.busy:
            return
        for key, status in states.items():
            dot, text, _ = self.rows[key]
            dot.configure(fg=COLORS[status.state])
            text.configure(text=' · '.join(part for part in (status.text, status.detail) if part),
                fg=MUTED if status.state in (office.RUNNING, office.OFF) else COLORS[status.state])
        self.footer.configure(text=f'Son kontrol {now:%H:%M:%S}, 10 saniyede bir yenilenir.', fg=MUTED)

    def ask_restart(self, service: office.Service) -> None:
        if self.busy or not messagebox.askyesno(service.title, RESTART_WARNINGS[service.key], parent=self.root):
            return
        self.set_busy(True)
        self.footer.configure(text=f'{service.title} yeniden başlatılıyor...', fg=MUTED)
        threading.Thread(target=self.do_restart, args=(service,), daemon=True).start()

    def do_restart(self, service: office.Service) -> None:
        try:
            office.restart(service)
            message = ''
        except Exception:
            message = f'{service.title} yeniden başlatılamadı. Bir dakika bekleyin; hâlâ çalışmıyorsa bilgisayarı yeniden başlatın.'
        self.results.put(lambda: self.finish_restart(message))

    def finish_restart(self, message: str) -> None:
        self.set_busy(False)
        if message:
            messagebox.showerror('Ofis Bilgisayarı', message, parent=self.root)
        threading.Thread(target=self.read, daemon=True).start()

    def set_busy(self, busy: bool) -> None:
        self.busy = busy
        for button in self.buttons:
            button.configure(state='disabled' if busy else 'normal')


def main() -> int:
    if '--ensure' in sys.argv[1:]:
        try:
            office.start_missing(office.list_processes())
            return 0
        except Exception:
            return 1
    root = tk.Tk()
    Panel(root)
    root.mainloop()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
