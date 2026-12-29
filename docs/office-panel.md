# Office PC panel

One small window (`scripts/office_panel/`) that shows document scanning, printing and page reading on an office PC.

## What it shows

- On top: the PC's name (`Gri Dell PC` for `okul-pc-runner-1`, `Lenovo ThinkPad` for `okul-pc-runner-2` in `runner-id.txt`; no file means the first PC) and one sentence for the whole PC: "Her şey çalışıyor" or "N sorun var".
- One card per service: a state in words, the last result and **Yeniden başlat**. The button turns burgundy only when there is a problem.
- **Yazdırma** appears only where the Print Agent is installed (`%USERPROFILE%\.topkapi-print-agent` or its startup file).
- **Bilerek kapalı** (grey) means the service was closed from the [staff screen](bilgisayar-yonetimi.md) or, for the scanner, with `setup-office-pc.ps1 -Scanner Off`. It is not counted as a problem, has no button, and `--ensure` does not start it. **Durdu** (red) means the program should be running but is not.
- "Bugün N belge / sayfa" is shown only when the part of the log that is read reaches back to midnight.
- With less than 1 GB of free memory, an amber line at the bottom asks to close browser tabs and programs. It is not counted as a problem.
- For 90 seconds after a restart, old trouble in the log is shown as "Başlıyor".

## How it works

- Scanning and printing stay separate programs, each kept alive by its own hidden `wscript` loop. The panel only reads their processes and logs; closing it changes nothing.
- **Yeniden başlat** stops that service only, checks that it is gone, then starts it the usual way (`TopkapiScanner` task or `TopkapiPrintAgent.vbs`). It never starts a second copy.
- `office_panel.pyw --ensure` starts, without a window, a service whose loop and program are both gone. This includes the staff screen's listener where it is switched on, so this task must stay even if the window is no longer used. It is meant for a scheduled task every 5 minutes. One service that fails to start does not keep the others down; the exit code is then 1.
- **Belge okuma** gets a button and `--ensure` only after the [instant reading link](office-ocr-link.md) has its secret file. Otherwise the scanner starts OCR when needed.
- It needs only the installed Python 3.12, no administrator rights, and never opens a secret or a document.

An idle scanner writes nothing to its log, so "Çalışıyor" means the program is running and reported no problem in the last 90 seconds. Reasons come from [the scanner log codes](office-local-ocr.md#scanner-log-reasons).

The window follows the Windows display scale and works with Tab, Enter and Space. `office_status.py` decides what is said, `panel_window.py` places it, and `panel_drawing.py` draws the shapes, because tkinter's own round shapes are jagged on Windows. The `topi-*.png` files are the idle pose of `design/mascot/topi/topi-cat.svg`, rendered with Chrome (2026-12-27) at 100, 125, 150 and 200 %.

## Test and demo

- `python -B -m unittest discover -s test/office_panel` (the window tests are skipped without tkinter or a screen).
- `python test/office_panel/demo_panel.py problem --scale 1.5` opens the real window with made-up states; it reads and starts nothing.
- On a Mac, `python3.13 test/office_panel/demo_panel.py --shots DIRECTORY` saves a picture of every state. Do not add the pictures to Git.
