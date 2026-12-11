# TASKS

> Public repository: public-safe wording only. Sources: build output and `docs/README.md`. Autonomous runs: at most 2 tasks; skip `(owner)` tasks.

- [ ] Resolve the `INEFFECTIVE_DYNAMIC_IMPORT` build warning: `src/services/ocrService.js` is imported dynamically in `src/managers/yknManager.js` and statically in `src/staff/main.js`. Make the import style consistent. Verify: `npm run build:production` prints no warning, `npm test` passes.
- [ ] Run the two CI-only checks that were not run during setup (`npm run test:receipt-stability -- 20`, `npm audit --omit=dev --audit-level=high`) and record the results in `.agent/HANDOFF.md` section 5. Do not change dependencies without owner approval.
- [ ] (owner) Review the staff "Gelen Sorular" reply drafts on the local preview and send wording/layout feedback (see `.agent/HANDOFF.md` §3). Skipped in autonomous runs.
- [ ] (owner) Approve the English/Russian/Turkmen/Arabic reply and Topi dialog texts marked `DRAFT: needs office approval` (`src/server/domain/inquiryReplyTexts.js`, `src/public/referenceNumberNotice.js`).
- [ ] (owner) Decide whether to simplify the old reference-number banner in the application wizard now that the Topi dialog exists.
- [ ] Optional AI helper for `manual` / `partial` + topic `other` drafts (Workers AI binding `AI`, question text only, labelled suggestion, rules stay first). Not started; wait for owner go-ahead.
- [ ] Add a short `docs/` page for the reply-draft rules and link it from `docs/README.md` (shared single-owner file: owner or explicit assignment).
- [ ] Rename the branch to `agent/inquiry-reply-drafts` before the first push; open a Draft PR into `production`. Release uses the full path (migration 0052); owner only.
- [ ] (owner) `docs/README.md` line 13 says the reference-number e-mail setup is "not yet deployed": the reference-number e-mail is confirmed working in production; update the stale index wording (`docs/reference-mail-setup.md`).
