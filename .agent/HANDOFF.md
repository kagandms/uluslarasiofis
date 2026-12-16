# HANDOFF

> Public repository: keep every entry public-safe (see `AGENTS.md` → redaction rule). Updated at the end of each session. Last update: 2026-12-16 · Antigravity (Gemini 4 Neon)

## 1. Aktif Branch ve Son Commit
- Branch: `agent/bulk-pdf-unreadable-fix` (cut from `production` at `4820682`, after PR #102 and PR #103 merged). Draft PR into `production` awaiting owner review of non-TR draft warning strings.
- **Released 2026-12-11:** PR #100 (`68b7fa2`) and PR #101 (`27efa1f`, migration `0052`) are live. PR #103 (`home-cta-stagger`) is merged on `production` (`4820682`), code-only fast release pending.

## 2. Tamamlananlar
**Rule-based staff inbox reply drafts + Topi reference-number dialog (PR #100, merged and released 2026-12-11):**
1. **Core rule engine & persistence:** `inquiryIdentifiers.js`, `inquiryTopics.js`, `inquiryLanguage.js`, `inquiryPersonLookupRepository.js`, `inquiryDraftService.js`, `inquiryReplyDraft.js`, `inquiryReplyTexts.js`, `migrations/0052_office_inquiry_reply_drafts.sql`.
2. **Owner preview review fixes applied:**
   - Message-language detection (`inquiryLanguage.js`) so replies use the language actually written in the inquiry instead of the form UI language.
   - Broadened `immigration_missing_sms` for e-İkamet missing-document phrasings.
   - Separated `type_correction` (ready reply: application type cannot be changed after submission) from `duration_correction` (manual).
   - Ready `payment` reply directing visitors to the university's Accounting (Financial Affairs) office.
   - `upload_problem` produces a ready re-login draft even without a matched DB row (unsent `draft` status still takes precedence).
   - Migration-forwarding date inquiries include the matched record's formatted Istanbul `updated_at` date (`DD.MM.YYYY`).
   - Status/confirmation inquiries without a matched record guide visitors to check "Başvurumu Sorgula" with their ITU code and share their ITU/student number; short submission checks ask for the number when unmatched.
   - Phone-mismatch warning suppressed when matched by `student_number` (retained for `name` matches).
3. **Optional Workers AI suggestion helper:** `POST /api/staff/inquiries/:id/ai-suggestion` (`inquiryAiSuggestionService.js`) for `manual` and `partial` drafts only. Rules remain first; passes only the question text and detected language (zero personal/record data); displayed in a separate clearly labelled UI block with "Taslağa ekle".
4. **Dark-mode button & dialog contrast fix:** Added `body.dark-mode` overrides for `.btn-secondary` and `.btn-outline` in `src/index.css`, plus `color-scheme: dark` on `body.dark-mode` and `.missing-doc-dialog` in `src/staff/missingDocuments.css`.
5. **Owner decisions finalized:**
   - Old wizard "Başvuru Numarası" banner kept as-is.
   - EN/RU/TK/AR reply drafts and Topi notice strings verified and refined against portal i18n labels, grammar, and register consistency.

## 2b. Bulk PDF upload fix (2026-12-16)
- Unreadable or low-confidence pages in a combined PDF are no longer copied onto the previous page's document; they stay unassigned for the student to pick (`src/public/bulkPdfSplit.js`).
- A PDF that cannot be read in the browser now shows a visible warning (5 languages; non-TR texts are drafts needing office approval) instead of a silent "unmatched" row (`bulkDocumentText.js`, `bulkDocumentDrop.js`).
- Not fixed: scanned PDFs without a text layer still cannot be split automatically (no OCR). Follow-up idea: run the staff "Evrak tanıma ölçümü" and tune detector rules for the weakest document types.
- Verification: `npm test` 2998 tests, 2997 pass, 0 fail, 1 skipped; `npm run build:production` ok.

## 3. Tam Kaldığımız Yer (Next Exact Step)
1. Nothing pending from the reply-draft release. Watch how the office uses the drafts before deciding on any automatic student reply (owner).
2. Backlog in `.agent/TASKS.md`: `INEFFECTIVE_DYNAMIC_IMPORT` warning, the two CI-only checks, the reply-draft rules docs page, stale `docs/README.md` line 13 (owner).

## 4. Denenip Başarısız Olanlar (Tekrar Etme)
- `getPlatformProxy` from `wrangler` for scripted local D1 access picked a different local database file and tried a remote AI connection. Do not use it. Use Node's built-in `node:sqlite` with a minimal D1 adapter against the local sqlite file.
- `agy --print --model X "prompt"` fails; use `agy --model X --mode accept-edits --print="<prompt>"`.
- macOS has no `timeout` command.
- Reference-looking seed codes containing `0`/`1` are rejected by `isValidApplicationReference` (`[2-9A-HJKMNP-Z]`).
- Do not run `wrangler d1 execute` without `--local` (would hit remote).

## 5. Son Test / Doğrulama Çıktısı (2026-12-11, this worktree)
- `npm test`: 2993 tests, 2992 pass, 0 fail, 1 skipped
- `npm run build:production`: ok, only the known `INEFFECTIVE_DYNAMIC_IMPORT` warning
- `WRANGLER_SEND_METRICS=false npm run ci:local`: PASS (52 migrations on empty local D1; synthetic Worker smoke)
- Not run: scanner/print-agent Python tests, `test:receipt-stability`, `npm audit`, any remote/dry-run command.

## 6. BLOCKED
- None.
