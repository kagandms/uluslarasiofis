# HANDOFF

> Public repository: keep every entry public-safe (see `AGENTS.md` → redaction rule). Updated at the end of each session. Last update: 2026-12-10 · Claude Code

## 1. Aktif Branch ve Son Commit
- Branch: `agent/handoff-setup` (Draft PR → `production`; merge is the owner's decision, with a merge commit).
- `production` at setup time: `4cb8cf4`.
- One older remote branch (`claude/…`) is retained on purpose; do not touch it.

## 2. Tamamlananlar
- Agent handoff protocol merged into `AGENTS.md` (owner-gated merge/release, session start/end, circuit breaker, redaction rule); conflicting authority wording in `AGENTS.md` and `GEMINI.md` made owner-gated.
- `CLAUDE.md` added (`@AGENTS.md` + Claude rules). `.agent/` created.
- Verification list in `AGENTS.md` confirmed on a clean clone.

## 3. Tam Kaldığımız Yer (Next Exact Step)
- `.agent/TASKS.md` task 1: the `INEFFECTIVE_DYNAMIC_IMPORT` build warning for `src/services/ocrService.js` (`src/managers/yknManager.js` vs `src/staff/main.js`).

## 4. Denenip Başarısız Olanlar (Tekrar Etme)
- `npm run deploy:dry-run:production` is not usable in agent sessions: its pre-step runs a live `wrangler secret list --env production`.
- `docs/ai-agent-task-template.md` and `docs/manual-production-release.md` still describe the orchestrator as authorized to merge and release; the `AGENTS.md` handoff section overrides them (owner to align the wording later).

## 5. Son Test / Doğrulama Çıktısı (2026-12-10, clean clone)
- `npm ci` ok · `npm test`: 2928 tests, 2927 pass, 0 fail, 1 skipped
- `npm run build:production`: ok, 1 warning (`INEFFECTIVE_DYNAMIC_IMPORT`)
- `npm run ci:local`: PASS (51 migrations on empty local D1; synthetic Worker smoke)
- Python: `test/scanner` 41 tests OK; `scripts/print_agent` 47 tests OK
- Not run: `npm run test:receipt-stability -- 20`, `npm audit --omit=dev --audit-level=high`, `npm run deploy:dry-run:production`

## 6. BLOCKED
- None.
