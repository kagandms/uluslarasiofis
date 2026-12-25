# Instant reading on the office PC

Status (2026-12-25): live. The office PC is the portal's only reader; the cloud readers (Google, Azure), their code and their secrets were removed at the owner's request.

## How it works

`/api/ocr` (YKN, physical application, GÖÇNET, Ön Kontrol) → service binding → relay Worker `goc-okuma` (`workers/office-ocr/`) → WebSocket opened by the office PC → `scripts/scanner/ocr_link.py`.

- The PC connects outwards; no port is opened. The portal reaches the relay only through the binding (`PortalEntrypoint`); the public address accepts only the PC's own secret on `/link`.
- Pages and text stay in memory. Logs hold only the outcome, a fixed reason code and the duration.
- The relay is separate because the portal's release checks deliberately refuse Durable Object migrations.
- One page is read at a time and up to 5 wait. The relay gives up after 50 seconds, because staff pages wait 60.

`OFFICE_OCR_READ` = `only` switches reading on; any other value, or no `OFFICE_OCR` binding, switches it off. When reading is off, or the PC is off or busy, staff are asked to try again or type the data in.

## Speed (office PC, 2026-12-25)

Before the current engine settings, real passports took 4-7 seconds and scanned forms 10-12 seconds end to end. Reading lines one by one on all processors then cut a dense synthetic page from 9.3 to 4.8 seconds at the same accuracy (99.8% of words). Five real forms went from 11.3 to 9.0 seconds on average; the power mode changed in between. Do not lower the detection resolution: small text dropped from 99% to 95%.

## Accuracy (295 real pages of 16 document types, 2026-12-25)

Read on the office PC in memory only and compared with the application record and, where the PDF had one, its own text.

- Every page was answered. Pages with their own text (certificates, fee receipts, insurance): words and numbers matched completely; the dense residence form 94% of words and all numbers. The pre-check raised the same warnings as with the original text in all 79 of them.
- Residence form: the valid application number was found on 36 of the first 37 forms; the other upload was not a form. The name fields that differed from the record were read correctly; the form itself said something else.
- Weak point found: pages the direction model turned the wrong way. The engine now checks its own confidence and tries the other directions (one such receipt went from 238 to 984 characters). Upright pages are not slower.

## Turn on (owner approval for each step)

1. Deploy the relay from the repository root: `npx wrangler deploy --config workers/office-ocr/wrangler.jsonc`. It refuses every connection until its secret exists.
2. On the office PC, install the engine with `setup-ocr.ps1` (see [local OCR](office-local-ocr.md)); run it again if it was installed before this change.
3. The owner makes the secret there, as in step D1 of the [setup runbook](office-pc-migration-runbook-2026-12-07.md), but in the file `ocr-link.secret` and with `npx wrangler secret put OFFICE_OCR_SECRET --config workers/office-ocr/wrangler.jsonc`.
4. Start `scripts\scanner\TopkapiOkuma.vbs`. With the secret file present, the [office panel](office-panel.md) shows this program, can restart it, and its 5-minute task starts it after a reboot.
5. The `goc` Worker needs the service binding `OFFICE_OCR` → `goc-okuma`, entrypoint `PortalEntrypoint`, and the text variable `OFFICE_OCR_READ` = `only`, exactly as in `wrangler.jsonc`. The release keeps live settings and never adds them; `scripts/ci/worker-settings.mjs` stops it while they are missing or different.

There is no cloud fallback. If the office PC is lost for long, install the engine on another PC with steps 2-4; the relay keeps one connection, the latest. To stop the PC side, move `ocr-link.secret` away and end the program.

## Checks

`node --test test/officeOcrLink.test.js test/officeOcrRelay.test.js test/ocrRoute.test.js` (the second runs the relay in the local Worker runtime) and `python -B -m unittest discover -s test/scanner`.
`ocr-link.log` on the PC: `link_connected`, `read_ok`, `read_failed`, and `link_failed` with the [scanner's reason codes](office-local-ocr.md#scanner-log-reasons).
