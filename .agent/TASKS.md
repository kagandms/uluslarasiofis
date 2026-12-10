# TASKS

> Public repository: public-safe wording only. Sources: build output and `docs/README.md`. Autonomous runs: at most 2 tasks; skip `(owner)` tasks.

- [ ] Resolve the `INEFFECTIVE_DYNAMIC_IMPORT` build warning: `src/services/ocrService.js` is imported dynamically in `src/managers/yknManager.js` and statically in `src/staff/main.js`. Make the import style consistent. Verify: `npm run build:production` prints no warning, `npm test` passes.
- [ ] Run the two CI-only checks that were not run during setup (`npm run test:receipt-stability -- 20`, `npm audit --omit=dev --audit-level=high`) and record the results in `.agent/HANDOFF.md` section 5. Do not change dependencies without owner approval.
- [ ] (owner) `docs/README.md` line 13 says the reference-number e-mail setup is "not yet deployed": confirm the status and update the index wording if it changed (`docs/reference-mail-setup.md`).
