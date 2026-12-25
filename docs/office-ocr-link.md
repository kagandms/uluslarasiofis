# Instant reading on the office PC

Status (2026-12-25): code and tests are ready on `agent/yerel-ocr`. Nothing is deployed or installed; without the switch below `/api/ocr` works exactly as before.

## How it works

`/api/ocr` (YKN, physical application, GÖÇNET, Ön Kontrol) → service binding → relay Worker `goc-okuma` (`workers/office-ocr/`) → WebSocket opened by the office PC → `scripts/scanner/ocr_link.py`.

- The PC connects outwards; no port is opened. The portal reaches the relay only through the binding (`PortalEntrypoint`); the public address accepts only the PC's own secret on `/link`.
- Pages and text stay in memory. Logs hold only the outcome, a fixed reason code and the duration.
- The relay is separate because the portal's release checks deliberately refuse Durable Object migrations.
- When the PC is off, busy (3 pages waiting), slow (20 seconds) or finds no text, `first` continues with the cloud reader. A read served by the PC does not use the daily cloud allowance.

| `OFFICE_OCR_READ` | Effect |
|---|---|
| not set, or no `OFFICE_OCR` binding | Cloud reader only (today) |
| `first` | Office PC first, cloud reader as backup |
| `only` | Office PC only; otherwise staff are asked to type the data in |

## Speed (office PC, 2026-12-25)

Before the current engine settings, real passports took 4-7 seconds and scanned forms 10-12 seconds end to end. Reading lines one by one on all processors then cut a dense synthetic page from 9.3 to 4.8 seconds at the same accuracy (99.8% of words); real forms were not measured again. Do not lower the detection resolution: small text dropped from 99% to 95%.

## Turn on (owner approval for each step)

1. Deploy the relay from the repository root: `npx wrangler deploy --config workers/office-ocr/wrangler.jsonc`. It refuses every connection until its secret exists.
2. On the office PC, install the engine with `setup-ocr.ps1` (see [local OCR](office-local-ocr.md)); run it again if it was installed before this change.
3. The owner makes the secret there, as in step D1 of the [setup runbook](office-pc-migration-runbook-2026-12-07.md), but in the file `ocr-link.secret` and with `npx wrangler secret put OFFICE_OCR_SECRET --config workers/office-ocr/wrangler.jsonc`.
4. Start `scripts\scanner\TopkapiOkuma.vbs`. With the secret file present, the [office panel](office-panel.md) shows this program, can restart it, and its 5-minute task starts it after a reboot.
5. Portal release, in a reviewed change to production in `wrangler.jsonc`: `"services": [{ "binding": "OFFICE_OCR", "service": "goc-okuma", "entrypoint": "PortalEntrypoint" }]` and `OFFICE_OCR_READ=first`. A new binding is refused by `scripts/ci/worker-settings.mjs` until the reviewed baseline includes it, so this needs the full release path, not a code-only one.

Turn off: remove `OFFICE_OCR_READ`. On the PC, move `ocr-link.secret` away and end the program.

## Checks

`node --test test/officeOcrLink.test.js test/officeOcrRelay.test.js test/ocrProviderGuard.test.js` (the second runs the relay in the local Worker runtime) and `python -B -m unittest discover -s test/scanner`.
`ocr-link.log` on the PC: `link_connected`, `read_ok`, `read_failed`, and `link_failed` with the [scanner's reason codes](office-local-ocr.md#scanner-log-reasons).
