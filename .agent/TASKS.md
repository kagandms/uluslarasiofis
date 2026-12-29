# TASKS

> Public repository: public-safe wording only. Sources: build output and `docs/README.md`. Autonomous runs: at most 2 tasks; skip `(owner)` tasks.

- [x] Resolve the `INEFFECTIVE_DYNAMIC_IMPORT` build warning (`src/services/ocrService.js` static import in `yknManager.js`, PR #107, 2026-12-16).
- [x] Run the two CI-only checks (`npm run test:receipt-stability -- 20`: 20/20 passed; `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities; recorded 2026-12-16).
- [x] (owner) Review the staff "Gelen Sorular" reply drafts on the local preview and send wording/layout feedback (applied and verified 2026-12-11).
- [x] (owner) Verify and refine the English/Russian/Turkmen/Arabic reply and Topi dialog texts (`src/server/domain/inquiryReplyTexts.js`, `src/server/domain/inquiryReplyDraft.js`, `src/public/referenceNumberNotice.js`; verified 2026-12-11).
- [x] (owner) Decide whether to simplify the old reference-number banner in the application wizard (owner decision: keep as-is).
- [x] Optional AI helper for `manual` / `partial` drafts (`POST /api/staff/inquiries/:id/ai-suggestion`, Workers AI binding `AI`, question text only, labelled UI block, rules stay first; implemented and verified 2026-12-11).
- [x] Add a short `docs/` page for the reply-draft rules (`docs/inquiry-reply-drafts.md`) and link it from `docs/README.md` (2026-12-16).
- [x] Rename the branch to `agent/inquiry-reply-drafts` before the first push; open a Draft PR into `production` (2026-12-11). Release uses the full path (migration 0052); owner only.
- [x] (owner) Update stale `docs/README.md` line 13 wording (`reference-mail-setup.md` confirmed live in production, 2026-12-16).
- [ ] Run the staff "Evrak tanıma ölçümü" (owner, needs staff login; date filter added on `agent/ofis-olcum-docs-evrak-pdf`), then tune detector rules for the weakest document types; consider in-browser OCR for text-less scans.
- [x] Fill the university timesheet form from "Puantaj Oluştur" (plan task 6B, branch `agent/puantaj-okul-sablonu`, 2026-12-24).
- [x] Review, merge and release the timesheet form (PR #132, 2026-12-24).
- [ ] (owner) Confirm with the university that half hours are accepted on the timesheet form.
- [x] Timesheet people, month editing, print and bulk export (branch `agent/puantaj-yonetimi`, 2026-12-24).
- [x] Merge the timesheet management PR (#133), set the `STAFF_ROSTER_PIN` secret and apply migration `0055` (2026-12-24).
- [ ] (owner) Approve the production release of the timesheet management change.
- [x] Local OCR on the office PC, off by default (branch `agent/yerel-ocr`, `docs/office-local-ocr.md`, 2026-12-24).
- [ ] (owner) Run `scripts/scanner/setup-ocr.ps1` on the office PC (never run on Windows yet), then decide on the release with migration `0056`.
- [x] Name, passport date and registration number selection rules adapted to office OCR text, same branch (2026-12-24). The browser extension keeps its own parser copy, unchanged.
- [x] Scanner warnings log a fixed `reason=` code, same branch (2026-12-25); not installed on the office PC yet.
- [x] Office PC panel (`scripts/office_panel/`, `docs/office-panel.md`), same branch (2026-12-25).
- [ ] (owner) Install the panel on the office PC: desktop shortcut and the `--ensure` task; real restart never tried on Windows.
- [x] Instant reading link: `/api/ocr` can use the office PC first, off by default, same branch (`docs/office-ocr-link.md`, 2026-12-25).
- [x] Relay deployed, office PC connected, real passports and forms tried (2026-12-25).
- [x] `OFFICE_OCR` and `OFFICE_OCR_READ=only` added in the dashboard, migration `0056` applied (2026-12-25).
- [x] Google/Azure code and secrets removed (2026-12-25, owner's request).
- [x] Database snapshots are read in pages and stored compressed; restore covered by a test (branch `agent/gece-yedegi`, 2026-12-28).
- [ ] (owner) Review, merge and release the snapshot change (full path: `preflight`, then `publish`), then confirm that the first snapshot completes.
