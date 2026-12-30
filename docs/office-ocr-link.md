# Instant reading on the office PC

Status (2026-12-25): live with one PC. The shared queue for several PCs (2026-12-27) and reading for students (2026-12-28) are tested locally and not released yet. The office PCs are the portal's only readers; the cloud readers (Google, Azure), their code and their secrets were removed at the owner's request.

## How it works

`/api/ocr` (YKN, physical application, GÖÇNET, Ön Kontrol) → service binding → relay Worker `goc-okuma` (`workers/office-ocr/`) → WebSocket opened by each office PC → `scripts/scanner/ocr_link.py`.

- Each PC connects outwards; no port is opened. The portal reaches the relay only through the binding (`PortalEntrypoint`); the public address accepts only a PC's own secret on `/link`.
- Pages and text stay in memory. Logs hold only the outcome, a fixed reason code and the duration.
- The relay is separate because the portal's release checks deliberately refuse Durable Object migrations.
- The secret decides which PC is connected: `OFFICE_OCR_SECRET` is `okul-pc-runner-1`, `OFFICE_OCR_SECRET_2` is `okul-pc-runner-2`. A reconnect replaces only the same PC's older connection. The PC program is the same for both and did not change.
- Each PC reads one page at a time. A page goes to a free PC (the faster one first), otherwise it waits in one shared queue; staff pages go before student pages (`priority: 'other'`).
- If a PC drops while reading, its page is given once more to a connected PC. A page unanswered for 25 seconds also goes to another PC, and the first answer counts.
- The relay gives up after 50 seconds, because staff pages wait 60. It accepts only as many pages as the connected PCs can finish in 45 seconds at their measured speed (5 per PC at 9 seconds a page) and answers `busy` at once for the rest.
- For the staff screen the relay stores each PC's name and last contact, nothing else.

`OFFICE_OCR_READ` = `only` or `staff` switches staff reading on (see the switches below); any other value, or no `OFFICE_OCR` binding, switches it off. When reading is off, or every PC is off or busy, staff are asked to try again or type the data in.

## Reading for students (2026-12-28)

A student who uploads the residence form as a photo or scan has pages 1 and 2 read before an application exists. `/api/ocr` stays staff-only; students use `/api/public/residence-form-reads` (`src/server/routes/residenceFormReadRoutes.js`):

1. `POST` gives a permission for 180 seconds: a public id in the answer and a secret token in an HttpOnly cookie. Without a connected PC or a free place it answers 503, and the student types.
2. `POST /{id}/pages/1`, then `/2`: one JPEG each (at most 3 MB, sides 600-2600 px, 6 megapixels), each number once. The answer holds only the recognised fields, plus `page.cells` (up to 24 label anchors and bounded candidate boxes for `first_name`, `last_name`, and `student_email`, or `null`) for on-device cell verification. The portal waits 45 seconds.
3. `DELETE /{id}` ends the permission and withdraws its pages. If a browser disappears without it, a page already sent is still read, its answer is dropped, and the permission expires.

No page, text or field value is stored or logged. `public_rate_limits` holds hashed counters only; permission and browser rows older than two hours are removed when the next permission is given. If the database fails, nothing is read.

| Limit | Value | Reason |
| --- | --- | --- |
| Forms per browser | 10 an hour | A family or a small agency on one computer |
| Forms per address (IPv6: per /64 network) | 120 in 15 minutes | A campus behind one address |
| Pages per address | 240 in 15 minutes | Two for each of those forms |
| Student pages in all | 800 an hour | What two PCs can read; the queue limit normally comes first |
| Waiting and running pages per address | Half of the places, at least one | Others keep their turn during a bulk upload; one PC has 5 places, so 2 |

The last limit also applies to a campus behind one address: with one PC, two of its students are read at a time and the others type.

Relay methods, all through the binding:

- `read(page, { priority, id, source })`: `id` is an unguessable UUID chosen by the portal, needed only to cancel; `source` is a hash of the address. Staff calls send neither.
- `cancel(id)`: the caller gets `cancelled` at once. A PC already reading the page finishes it, its answer is ignored, and no second try starts.
- `estimate({ priority, source })`: `{ status: 'ok', pageMs, waitMs }`, `offline` or `busy`, from the pages ahead and the measured speed.

Deploy the relay before the portal. With an older relay the portal still works: the estimate is `null` and cancelling does nothing, but addresses have no share limit.

Switches: `OFFICE_OCR_READ` = `only` lets staff and students read; `staff` stops student reading only; any other value stops both. While student reading is off, students still upload the form, PDFs with text are read on their device, and after photos they type. Releasing needs no manual setting: the live value is already `only`. After changing the value in the dashboard, change it in `wrangler.jsonc` too: the release checks compare both and stop while they differ. A portal version older than this switch treats `staff` as off for everyone.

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

There is no cloud fallback. If the office PC is lost for long, install the engine on another PC with steps 2-4; the relay keeps one connection per secret. For a second PC beside the first, follow the [second PC runbook](ikinci-ofis-bilgisayari-kurulumu.md). To stop the PC side, move `ocr-link.secret` away and end the program.

## Take a PC's access away

Delete its secret, then deploy the relay again. Cloudflare may keep running the old code for up to 5 minutes after a secret change alone; `wrangler.jsonc` asks for an immediate switch on deploy.

## Peak simulation (2026-12-27, local, 9 seconds a page)

100 pages arriving together, relay code in the local Worker runtime with fake PCs (`node test/simulations/office-ocr-peak.mjs`):

| | One PC | Two equal | Second at half speed | One of two drops midway |
| --- | --- | --- | --- | --- |
| Answered within the live limits | 5 | 10 | 7 | 7 |
| All 100 read, limits lifted | 15 min | 7.5 min | 10 min | 11.5 min |

No page was lost or answered twice. Ten staff pages sent during the rush waited 22 seconds at most. A student feature therefore needs its own way out when the queue is full. `node test/simulations/office-ocr-client.mjs <python>` runs the real PC program against the relay.

## Checks

`node --test test/officeOcrLink.test.js test/officeOcrQueue.test.js test/officeOcrRelay.test.js test/ocrRoute.test.js test/residenceFormReadApi.test.js` (`officeOcrRelay` runs the relay in the local Worker runtime) and `python -B -m unittest discover -s test/scanner`.
`ocr-link.log` on the PC: `link_connected`, `read_ok`, `read_failed`, and `link_failed` with the [scanner's reason codes](office-local-ocr.md#scanner-log-reasons).
