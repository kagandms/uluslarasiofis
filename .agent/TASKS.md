# TASKS

> Public repository: public-safe wording only. Sources: build output and `docs/README.md`. Autonomous runs: at most 2 tasks; skip `(owner)` tasks.

- [ ] Resolve the `INEFFECTIVE_DYNAMIC_IMPORT` build warning: `src/services/ocrService.js` is imported dynamically in `src/managers/yknManager.js` and statically in `src/staff/main.js`. Make the import style consistent. Verify: `npm run build:production` prints no warning, `npm test` passes.
- [ ] Run the two CI-only checks that were not run during setup (`npm run test:receipt-stability -- 20`, `npm audit --omit=dev --audit-level=high`) and record the results in `.agent/HANDOFF.md` section 5. Do not change dependencies without owner approval.
- [x] (owner) Review the staff "Gelen Sorular" reply drafts on the local preview and send wording/layout feedback (applied and verified 2026-12-11).
- [x] (owner) Verify and refine the English/Russian/Turkmen/Arabic reply and Topi dialog texts (`src/server/domain/inquiryReplyTexts.js`, `src/server/domain/inquiryReplyDraft.js`, `src/public/referenceNumberNotice.js`; verified 2026-12-11).
- [x] (owner) Decide whether to simplify the old reference-number banner in the application wizard (owner decision: keep as-is).
- [x] Optional AI helper for `manual` / `partial` drafts (`POST /api/staff/inquiries/:id/ai-suggestion`, Workers AI binding `AI`, question text only, labelled UI block, rules stay first; implemented and verified 2026-12-11).
- [ ] Add a short `docs/` page for the reply-draft rules and link it from `docs/README.md` (shared single-owner file: owner or explicit assignment).
- [x] Rename the branch to `agent/inquiry-reply-drafts` before the first push; open a Draft PR into `production` (2026-12-11). Release uses the full path (migration 0052); owner only.
- [ ] (owner) `docs/README.md` line 13 says the reference-number e-mail setup is "not yet deployed": the reference-number e-mail is confirmed working in production; update the stale index wording (`docs/reference-mail-setup.md`).
- [ ] Run the staff "Evrak tanıma ölçümü" (owner, needs staff login), then tune detector rules for the weakest document types; consider in-browser OCR for text-less scans.
