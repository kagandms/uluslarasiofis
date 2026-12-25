# Office PC panel

One small window (`scripts/office_panel/`) that shows document scanning, printing and local OCR on the office PC. Not installed yet.

- Scanning and printing stay separate programs, each kept alive by its own hidden `wscript` loop. The panel only reads their processes and logs; closing it changes nothing.
- **Yeniden başlat** stops that service only, checks that it is gone, then starts it the usual way (`TopkapiScanner` task or `TopkapiPrintAgent.vbs`). It never starts a second copy.
- `office_panel.pyw --ensure` starts, without a window, a service whose loop and program are both gone. It is meant for a scheduled task every 5 minutes.
- **Belge okuma** gets a button and `--ensure` only after the [instant reading link](office-ocr-link.md) has its secret file. Otherwise the scanner starts OCR when needed.
- It needs only the installed Python 3.12, no administrator rights, and never opens a secret or a document.

An idle scanner writes nothing to its log, so "Çalışıyor" means the program is running and reported no problem in the last 90 seconds. Reasons come from [the scanner log codes](office-local-ocr.md#scanner-log-reasons).

Test: `python -B -m unittest discover -s test/office_panel`.
