# HANDOFF

> Public repository: keep every entry public-safe (see `AGENTS.md` → redaction rule). Updated at the end of each session. Last update: 2026-12-11 · Claude Code (quota handoff to the Antigravity orchestrator)

## 1. Aktif Branch ve Son Commit
- Worktree: `.claude/worktrees/yeni-domain-gorunurluk-35fcae` (sibling of the main checkout). Branch: `claude/incoming-questions-auto-reply-364b22` (cut from `production` at `c61aba5`). **Not pushed.** The branch name is not the `agent/<task>` form required by `AGENTS.md`; rename (`git branch -m agent/inquiry-reply-drafts`) before the first push, then open a Draft PR into `production`.
- Everything below is in the single handoff commit on that branch (see `git log -1`). Nothing is released; nothing touched `production`.

## 2. Tamamlananlar
**İstek (owner):** Staff "Gelen Sorular" inbox is piling up. Goal: staff only checks and clicks send. A rule-based (AI-free as far as possible) reply draft is prepared per question; "WhatsApp Web'de aç" opens WhatsApp Web with the text pre-filled; staff presses send and marks the question answered. Topya/Topi (Workers AI) is only a later helper for cases the rules cannot solve. No message is ever sent automatically.

**Built (all verified locally, see §5):**
1. `src/shared/inquiryIdentifiers.js`: extracts ITU reference / student number / passport candidates from the message (regex only).
2. `src/server/domain/inquiryTopics.js`: rule-based topic classifier (`result_time`, `cancel_request`, `police_document`, `immigration_missing_sms`, `forgot_number`, `upload_problem`, `type_correction`, `payment`, `other`), tolerant of typos and missing diacritics; priority order is documented in the file.
3. `src/server/repositories/d1/inquiryPersonLookupRepository.js` (+ `applicationRepository.js` additions `findTrackableReferenceNumbersByPassport`, `findStudentPhoneByReferenceNumber`): lookup by phone (last 10 digits, drafts included) and by first+last name (online + physical intakes, Turkish folding; needs two name tokens).
4. `src/server/services/inquiryDraftService.js`: resolution order = identifiers in the message (reference, student number, passport; unsent drafts; physical records) → phone → name. Only a single hit counts; several hits = ambiguous (manual). A reference that matches nothing falls through to phone/name. Stores the draft via `officeInquiries.saveReplyDraft`. `ensureInquiryDrafts` runs lazily when staff lists inquiries (max 12 per request, regenerates drafts older than 30 min, only `new` rows). No cron was needed.
5. `src/server/domain/inquiryReplyDraft.js` + `inquiryReplyTexts.js`: fixed skeleton (greeting, office intro, quoted question) + body by topic × record status. Kinds: `ready` / `partial` / `manual`. Reasons: `status_migration`, `status_review`, `status_resubmission`, `topic_cancel_active`, `topic_police`, `topic_immigration_sms`, `topic_upload`, `draft_application`, `status_needs_staff`, `needs_staff_topic`, `application_not_found`, `no_identifier`, `ambiguous_match`. Number is only requested when nothing matched.
6. `migrations/0052_office_inquiry_reply_drafts.sql`: `reply_draft_*` columns on `office_inquiries` (kind, reason, text, application id, phone match, match source, generated at) + partial index. DTO field `reply_draft` added to `createInquiryDto`.
7. Staff UI (`src/staff/inquiryManager.js`, `inquiries.css`): badge (hazır / kısmi / elle bakılacak), reason line, match-source line (name match = warning to verify the person), phone-mismatch warning, editable draft textarea (edits survive re-render), **"WhatsApp Web'de aç"** button (`web.whatsapp.com/send?...` opened in the named window `whatsapp-web`, so an open WhatsApp Web tab is reused), "Yanıt taslağı hazırlanıyor…" with up to 3 auto-refreshes.
8. Applicant side: `src/public/referenceNumberNotice.js` wired into `applicationWizard.js` `saveStep`. Right after the first "Devam et" (when the draft and its ITU number are created) Topi shows a dialog: save the number, screenshot or copy it, the number was also mailed to a masked address, check Spam. Shown once. The e-mail is NOT entered twice (owner decision).

**Owner-approved reply wording (TR, in `inquiryReplyTexts.js`):** migration text says the file was forwarded to the Migration Authority, the remaining time is entirely up to it and the office cannot speed up or slow down the process. Cancel request on a forwarded file: file is active, deleting is unnecessary and would not allow a new application. Police/permit-expiry: collect the notification (tebligat) document from the office, show it until the card is issued. Migration-Authority "missing documents" SMS: come to the office. Unsent draft: use "Başvuru Numaramı Unuttum", then "Başvuruma Devam Et". ru/tk/ar/en are machine-drafted and marked `// DRAFT: needs office approval`.

**Facts learned (do not re-investigate):**
- The ITU number is created when the first step's "Devam et" is pressed (draft created, then contact acknowledgement, then the number mail is queued). Drafts expire 30 days after last activity (`listExpiredDrafts`).
- The reference-number mail IS working in production (owner confirmed from the sent mailbox). `docs/README.md` line 13 ("not yet deployed") is stale.
- Reference numbers use the alphabet `[2-9A-HJKMNP-Z]` (no 0, 1, I, L, O); seed data with other characters fails `isValidApplicationReference`.
- Physical intakes have name, student number, passport and the same status enum, but no phone.

## 3. Tam Kaldığımız Yer (Next Exact Step)
1. **Owner review on the local preview** (owner logs in; the agent cannot enter passwords): `npm run db:migrate:local`, `npm run dev:worker`, open `http://localhost:5173/yetkili/` → Gelen Sorular. The local D1 holds local-only seed data (copies of real inquiries with fake contact details plus synthetic applications). That data lives in the ignored `.wrangler/` folder and must never be committed or described in Git. The local DB also needed a manual `ALTER TABLE ... ADD COLUMN reply_draft_match_source` because 0052 was edited after it was first applied locally; a fresh local DB does not need that.
2. Apply the owner's feedback from that review (wording, labels, layout).
3. Open question from the owner: the old "Başvuru Numarası" banner under the wizard heading now partly repeats the Topi dialog; simplify it? (not decided, not changed).
4. AI helper (not started): for drafts that end `manual`, or `partial` with topic `other`, optionally ask Workers AI (binding `AI`, see `src/server/services/chatbotModel.js`) for a short suggestion shown as an extra, clearly labelled block. Rules stay first; AI must never invent application facts; pass only the question text.
5. Release path when the owner approves: includes a migration, so the **full path** applies (`preflight`, evidence review, then `publish`) by the owner only.

## 4. Denenip Başarısız Olanlar (Tekrar Etme)
- `getPlatformProxy` from `wrangler` for scripted local D1 access picked a different local database file and tried a remote AI connection. Do not use it. A scripted check against the local sqlite file with Node's built-in `node:sqlite` and a tiny D1 adapter worked.
- `agy --print --model X "prompt"` fails ("--print took --model as its prompt"). Use `agy --model X --mode accept-edits --print="<prompt>"`. Model used for workers: `gemini-4-hydrogen-high`. No `--dangerously-skip-permissions`.
- macOS has no `timeout` command.
- Reference-looking seed codes containing `0`/`1` were rejected by the tracking lookup (see §2 facts).
- Do not run `wrangler d1 execute` without `--local` (it would hit remote).

## 5. Son Test / Doğrulama Çıktısı (2026-12-11, this worktree)
- `npm test`: 2978 tests, 2977 pass, 0 fail, 1 skipped
- `npm run build:production`: ok, only the known `INEFFECTIVE_DYNAMIC_IMPORT` warning
- `WRANGLER_SEND_METRICS=false npm run ci:local`: PASS (52 migrations on empty local D1; synthetic Worker smoke)
- End-to-end draft generation was run against the local D1 for 28 local-only inquiries: expected kinds/reasons produced (migration text, cancel, police, missing-docs SMS, unsent draft, phone mismatch warning, name match, not found).
- The staff screen itself was NOT viewed (login needed); the Topi dialog WAS viewed in the in-app browser on `http://localhost:5173/basvuru/`.
- Not run: scanner/print-agent Python tests, `test:receipt-stability`, `npm audit`, any remote/dry-run command.

## 6. BLOCKED
- None. Waiting on owner review of the local preview and the wording approvals listed in `.agent/TASKS.md`.
