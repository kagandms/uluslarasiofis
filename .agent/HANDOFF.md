# HANDOFF

> Public repository: keep every entry public-safe (see `AGENTS.md` → redaction rule). Updated at the end of each session. Last update: 2026-12-11 · Antigravity (Gemini 4 Neon)

## 1. Aktif Branch ve Son Commit
- Worktree: `.claude/worktrees/yeni-domain-gorunurluk-35fcae` (sibling of the main checkout). Branch: `agent/inquiry-reply-drafts` (cut from `production` at `c61aba5`; Draft PR into `production`).
- Nothing is released; nothing touched `production`.

## 2. Tamamlananlar
**Rule-based staff inbox reply drafts + Topi reference-number dialog (commit `7f6f8d6` + uncommitted owner-review updates ready to commit):**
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

## 3. Tam Kaldığımız Yer (Next Exact Step)
1. Owner review and merge of the Draft PR (`agent/inquiry-reply-drafts` → `production`, merge commit only).
2. Release via the **full path** (migration `0052`): `preflight`, evidence review, then `publish` — owner only.
3. Remaining backlog items in `.agent/TASKS.md` (`INEFFECTIVE_DYNAMIC_IMPORT`, CI-only checks, docs page, stale `docs/README.md` line 13).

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
- None. Waiting on owner PR review, merge approval, and full-path release (`preflight` → `publish`).
