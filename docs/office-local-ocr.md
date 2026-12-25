# Local OCR on the office PC

Status (2026-12-24): code and tests are ready on `agent/yerel-ocr`. Not installed on the office PC, not released.
The Windows setup script has not been run on Windows yet.

## What it does

After ClamAV reports a document clean, the scanner reads page 1 with PP-OCRv5 Latin on ONNX Runtime. It runs in a
separate child process and only when no scan is waiting, so an OCR problem cannot delay or change a scan result.
The portal turns the text into a document kind and rule codes (`document_ocr_facts`, migration `0056`) and discards the
text. Nothing in the portal shows or uses these facts yet: this is an observation stage.

Two switches must both be on: the marker file made by `setup-ocr.ps1 -Enable`, and the Worker variable
`OFFICE_OCR_MODE=observe`. With either one off, scanning works exactly as before.

Limits: page 1 only; only documents scanned after activation; up to 20 documents wait in memory, and a scanner restart
drops them (they stay unread, never wrongly marked).

## Step 1: install and test (no portal change needed)

Needs 64-bit Python 3.11-3.13, 8 GB RAM (16 GB recommended) and 5 GB free disk. In PowerShell, from the repository folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\scanner\setup-ocr.ps1
```

It prints the PC's hardware and tests synthetic pages. Continue only when it prints `SONUC: HAZIR`
(at least 95% of words correct and at most 20 seconds per page).

## Step 2: release (owner approval, full path because of the migration and scanner)

1. Merge, then follow [manual-production-release.md](manual-production-release.md); apply migration `0056` before the code.
2. Set `OFFICE_OCR_MODE` to `observe` for production in `wrangler.jsonc` in a reviewed change.

## Step 3: turn on

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\scanner\setup-ocr.ps1 -Enable
```

Restart the scanner. After the next clean document its log shows `ocr_recorded`. `ocr_failed code=not_recorded` means the
portal switch is off or the connection failed; `ocr_failed code=unreadable` means the document or engine could not be read.

## Turn off

Run the script with `-Disable` and restart the scanner. Google OCR and Ön Kontrol are unchanged by this feature.

## Scanner log reasons

Warnings end with `reason=`. The value is a fixed code or a ClamAV rule name; it never holds a message, address, file name or secret.

| Reason | Meaning |
|---|---|
| `dns_failed`, `connection_failed`, `timeout`, `tls_failed` | The portal could not be reached or the connection was cut |
| `auth_rejected` | The portal refused the scanner secret (`scanner.secret` and `SCANNER_SECRET` differ) |
| `lease_expired` | The job was taken back or changed before the scanner finished |
| `rate_limited`, `http_<code>` | The portal answered with this HTTP error |
| `content_mismatch`, `invalid_response`, `response_too_large`, `redirect_rejected` | The answer was not the expected one |
| `local_file_error`, `unexpected_<Type>` | A problem on the PC or in the scanner itself |
| `Encrypted.*`, `Broken.*`, `Limits.*` (with `policy_blocked`) | The document is password protected, damaged, or over a scan limit |
