"""Shows the real panel window with made-up states; it reads and starts nothing on this computer.

    python3.13 test/office_panel/demo_panel.py problem              one state: fine, stopped, problem, second-pc, restarting, loading
    python3.13 test/office_panel/demo_panel.py fine --scale 1.5     as on a display scaled to 150 %
    python3.13 test/office_panel/demo_panel.py --shots DIRECTORY    macOS: saves a PNG of every state and exits

"Can't find a usable init.tcl" on a Mac: start the real program that the python3.13 link points to.
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
import tkinter as tk
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'scripts' / 'office_panel'))

import office_status as office
import panel_window

SCANNER, PRINTER = office.SERVICES
FINE = {'scanner': office.Status(office.RUNNING, 'Çalışıyor', 'Son tarama 13:53: temiz · Bugün 12 belge'),
    'printer': office.Status(office.RUNNING, 'Çalışıyor', 'Son bağlantı 14:09'),
    'ocr': office.Status(office.RUNNING, 'Çalışıyor', 'Son okuma 14:01 (4,8 sn) · Bugün 34 sayfa')}
STATES = {'fine': FINE,
    'stopped': {**FINE, 'scanner': office.read_service(SCANNER, [], datetime.now(), Path('/none'))},
    'problem': {**FINE, 'printer': office.Status(office.WARNING, 'Sorun var: yazıcı hazır değil (kapalı, kâğıt veya ağ)', 'Son bağlantı 14:09')},
    'second-pc': {'scanner': office.Status(office.OFF, 'Bilerek kapalı', 'Açmak için: setup-office-pc.ps1 -Scanner On'), 'ocr': FINE['ocr']},
    'restarting': FINE, 'loading': FINE}


def open_panel(state: str, scale: float | None) -> tuple[tk.Tk, panel_window.Panel]:
    second = state == 'second-pc'
    states = STATES[state]
    office.list_services = lambda: (SCANNER, office.READER) if second else (SCANNER, PRINTER, office.READER)
    office.read_pc_name = lambda: 'okul-pc-runner-2' if second else 'okul-pc-runner-1'
    office.is_switched_off = lambda service: False
    office.read_free_memory = lambda: 0.5 if second else None
    office.list_processes = lambda: []
    office.read_service = lambda service, *_: states[service.key]
    office.restart = lambda service: panel_window.threading.Event().wait(4)
    if state == 'loading':
        office.list_processes = lambda: panel_window.threading.Event().wait()
    panel_window.declare_dpi_awareness()
    root = tk.Tk()
    panel = panel_window.Panel(root, scale)
    if state == 'restarting':
        office.restart = lambda service: panel_window.threading.Event().wait()
        ask = panel_window.messagebox.askyesno

        def begin() -> None:
            panel_window.messagebox.askyesno = lambda *_, **__: True
            panel.ask_restart(office.READER)
            panel_window.messagebox.askyesno = ask
        root.after(600, begin)
    return root, panel


def take_shot(state: str, scale: float, focus: bool, target: Path) -> None:
    root, panel = open_panel(state, scale)
    root.geometry('+60+60')
    root.attributes('-topmost', True)
    root.lift()
    root.focus_force()
    if focus:
        root.after(800, lambda: panel.cards['scanner'].button.focus_force())

    def capture() -> None:
        root.update()
        # Only this window's own area, title bar included.
        x, y, width = root.winfo_x(), root.winfo_y(), root.winfo_width()
        area = f'-R{x},{y},{width},{root.winfo_rooty() - y + root.winfo_height()}'
        code = subprocess.run(['screencapture', '-x', area, str(target)], check=False).returncode
        print(f'{target.name}: {"ok" if code == 0 else "screencapture failed"} {width}x{root.winfo_height()}', flush=True)
        root.destroy()
    root.after(1600, capture)
    root.mainloop()


def main() -> None:
    parser = argparse.ArgumentParser(description='Office panel with made-up states')
    parser.add_argument('state', nargs='?', default='fine', choices=STATES)
    parser.add_argument('--scale', type=float)
    parser.add_argument('--focus', action='store_true', help='with --one: show the keyboard focus')
    parser.add_argument('--one', type=Path, help='save one PNG and exit')
    parser.add_argument('--shots', type=Path, help='save all PNGs in this directory and exit')
    options = parser.parse_args()
    if options.shots:
        options.shots.mkdir(parents=True, exist_ok=True)
        shots = [(state, 1.0, False) for state in STATES] + [('fine', 1.25, False), ('problem', 1.5, False), ('fine', 1.0, True)]
        for number, (state, scale, focus) in enumerate(shots, 1):
            name = f'{number}-{state}{"-focus" if focus else ""}{f"-{scale * 100:.0f}" if scale != 1 else ""}.png'
            # A new process for each: one Tk per program, as in real use.
            subprocess.run([sys.executable, '-B', __file__, state, '--scale', str(scale), '--one', str(options.shots / name),
                *(['--focus'] if focus else [])], env=os.environ, check=True)
    elif options.one:
        take_shot(options.state, options.scale or 1.0, options.focus, options.one)
    else:
        open_panel(options.state, options.scale)[0].mainloop()


if __name__ == '__main__':
    main()
