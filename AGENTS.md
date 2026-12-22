# Production development and release policy

## Ajan Devir, Branch ve Kota Protokolü (Agent handoff protocol)

This section takes precedence over any conflicting wording below, in `GEMINI.md`, in `docs/`, and in
the global files `~/.gemini/GEMINI.md`, `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`.

### Priority and authority
- Local repository rules override the global agent files where they conflict. No agent or
  orchestrator may merge into `production`, push to `production`, dispatch the **Production release
  (manual)** workflow, or approve its Production environment deployment review on its own. Merge and
  deploy happen only with the repository owner's explicit approval of the exact action (and, for a
  release, the exact full SHA) in the current session.
- In cloud Routine or other autonomous `agent/` sessions, an agent is explicitly authorized by this
  file to make atomic commits on the active `agent/<task>` branch and to run `git push` immediately
  after each commit. It is never authorized to do this on `production`.

### Branches and pull requests
- Default branch: **`production`** (it is also the only branch that is ever released).
- Work happens on `agent/<short-task-name>`; deliver with a **Draft PR** into `production`.
  No force-push. Do not delete branches or worktrees without the owner's approval.
- The owner merges PRs into `production` with a **merge commit**, never squash or rebase-merge (the
  reviewed baseline anchor commit must stay an ancestor; see the merge rule below).

### Session start and end
- **Start:** run `git fetch --all --prune`; list open `agent/*` branches (`git branch -r --list
  'origin/agent/*'`) and open PRs (`gh pr list --state open`). Unless the user names another branch,
  switch to the most recent active `agent/*` branch and read `.agent/HANDOFF.md` and
  `.agent/TASKS.md` from it; the copy on `production` may be stale. Then do the Git root/branch/
  divergence check described below.
- **End (or on any quota/limit warning, before other work):** update the six headings in
  `.agent/HANDOFF.md` and `.agent/TASKS.md`, make a detailed handoff commit, and run `git push`
  immediately.

### Quota and loop guards
- Atomic commits: one verified subtask, one descriptive commit, one immediate `git push`.
- An autonomous or scheduled run completes at most **2 small subtasks** from `.agent/TASKS.md`; new
  ideas go into `TASKS.md` as `- [ ]`, they are not implemented.
- **3-error circuit breaker:** if the same build, test or validation error is not fixed in 3
  consecutive attempts, stop: commit and push the current state to the active `agent/*` branch (or
  `wip/<task>`), record the error and the 3 approaches in `.agent/HANDOFF.md` under `BLOCKED` (in
  public-safe wording), and end the session.
- **Quota / limit emergency handoff and detailed commits (5-hour / 5-day / weekly limits):**
  - Agents cannot inspect remaining subscription quotas on their own; to prevent context loss on a
    sudden cut-off, update `.agent/HANDOFF.md` and `.agent/TASKS.md` **alongside every verified
    subtask commit** (not only at session end) and run `git push` immediately.
  - When the user warns that quota/limit is running low or the platform emits a rate/context limit
    warning, do not start new work: stop immediately, commit any safe partial state on the active
    `agent/*` branch (`wip(<scope>): ...` or a detailed handoff commit body listing *Completed*,
    *Next exact step (file/line)*, *Failed attempts*, and *Last verification output*), update
    `.agent/HANDOFF.md` + `.agent/TASKS.md`, and run `git push` immediately before exiting (all in
    **public-safe wording** per the redaction rule below).
- Tasks labelled `(owner)` in `TASKS.md` are skipped in autonomous runs.

### Public repository: redaction rule
This repository is **public**. Never write real person or student data, keys, tokens, internal
operational details, or exploitable vulnerability details into `.agent/HANDOFF.md`,
`.agent/TASKS.md`, `BLOCKED` notes, commit messages, PR descriptions or code comments. Describe a
security problem only as "needs owner review" and give no reproduction detail. Synthetic test
fixtures only; never paste production data into tests.

### Verification commands for agent sessions (run on a clean clone, 2026-12-10)
```bash
npm ci
npm test                      # runs package:extension first; 2927 pass, 1 skipped (~80 s)
npm run build:production      # credential-free build
WRANGLER_SEND_METRICS=false npm run ci:local   # local D1 migrations + synthetic Worker smoke
python3 -m venv .ci-venv && .ci-venv/bin/python -m pip install -r scripts/scanner/requirements.txt -r scripts/print_agent/requirements.txt
.ci-venv/bin/python -m unittest discover -s test/scanner -p 'test*.py'        # 41 tests
.ci-venv/bin/python -m unittest discover -s scripts/print_agent -p 'test*.py' # 47 tests
rm -rf .ci-venv               # keep it out of Git and out of the smoke copy
```
- **Never run in an autonomous session:** `npm run deploy:dry-run:production` (its pre-step runs
  `wrangler secret list --env production`, a live Cloudflare call), `npm run db:migrate:production`,
  `npm run deploy:production`, any `wrangler` command without `--local`, and dispatching any
  workflow. The owner runs the dry-run before delivery as described below.
- Not run in the 2026-12-10 verification: `npm run test:receipt-stability -- 20`,
  `npm audit --omit=dev --audit-level=high` (both are CI steps).
- Known build warning (not an error): `INEFFECTIVE_DYNAMIC_IMPORT` for `src/services/ocrService.js`.

---

## Existing repository policy

- Use one active project folder on `production`. On this Mac, it is
  `/Users/kagansmtdms/Downloads/Проектыы/uluslarasiofis-production` (task worktrees
  live beside it); other machines use their actual authorized repository folder.
- **Orchestrator & Delegated Workers:** **Antigravity / Gemini 4 (Neon or Carbon)** is the primary
  orchestrator. It handles root-cause diagnosis, task planning, diff review, local checks, Git
  operations, and release execution. Delegated workers (Gemini Hydrogen/Flash subagents, Claude Code,
  Codex) follow this file and [docs/ai-agent-task-template.md](docs/ai-agent-task-template.md): they
  may not commit, push, merge, publish, dispatch workflows, or delete anything unless explicitly
  assigned; the orchestrator reviews their diff before committing.
- Autonomous agent sessions never commit directly to `production` (see the handoff protocol above);
  the owner may commit small, scoped fixes after local validation. A new
  feature, or any change spanning more than one session, starts with zero open ambiguities (clarify
  requirements first) and uses a dedicated short-lived task branch in its own git worktree beside the
  main folder. Develop and test locally (`npm test`, `npm run build:production`,
  `npm run deploy:dry-run:production`), merge into `production`, publish and verify cleanly live;
  once live verification passes with no issues, the orchestrator may delete the merged temporary task
  branch. Only `production` is ever released: no feature branch is published, and two branches are
  never live at once. The live SHA is the one in the active Worker version's release annotation.
- Merge task branches into `production` with a **merge commit**. Do not squash or rebase-merge: the
  reviewed baseline anchor commit must stay an ancestor of `production` (see
  `docs/manual-production-release.md`) and either method can break that check.
- Several sessions or AIs may work at the same time only when each has its own worktree and branch.
  Never run two writers in the same worktree. At task start, state which files or directories the task
  owns and do not edit another task's files. Shared files have a single owner at a time:
  `migrations/`, `package.json`, `package-lock.json`, `wrangler.jsonc`,
  `config/production-publication.json`, and `docs/README.md`. Git resolves any remaining conflicts at
  merge time; re-run the tests after resolving them.
- At each session start, fetch `origin/production` and verify the actual Git root, branch, HEAD,
  ahead/behind state, worktree list, and tracked, staged, and untracked changes. Stop on unexpected
  divergence or dirty state (a task branch that is simply behind `production` is expected);
  preserve user changes and do not rely on an earlier snapshot.
- Keep application sources and tests in the existing component directories. Link new operating guides
  from [the documentation index](docs/README.md).
- Dated plans and evidence must state their date, scope/source and validation status; treat them as
  historical by default.
- Do not add temporary logs, screenshots, or build outputs to Git by default. Retained fixtures,
  evidence, and delivery outputs must state why they are kept and how they were produced.
- A distribution package must identify its version and exact source SHA or source manifest/checksum.
- Run `npm test`, `npm run build:production`, and `npm run deploy:dry-run:production` before delivery.
  The dry-run is not a publication.
- After scoped local validation passes, a reviewed commit may be pushed to `production` only by the
  owner, or by an orchestrator acting on the owner's explicit approval for that push in the current
  session, and only if repository protection permits; never change protection or bypass it. Push and CI are
  separate from publication and do not deploy the Worker.
- Production Worker `goc` is published **only** by the GitHub Actions **Production release (manual)**
  workflow, from `production`, for the exact full SHA equal to current `origin/production`. Once local
  and CI checks pass (see the fast path below for its one timing exception), only the owner dispatches this workflow and approves the Production
  environment deployment review; an orchestrator may do so only on the owner's explicit approval of
  the exact full SHA in the current session.
- Fast path for small, code-only fixes: the owner (or an orchestrator on the owner's explicit approval)
  may run `operation=publish` directly for an exact SHA, skipping a separate `preflight` run. The `publish` run executes the same CI validation
  and protected checks (SHA binding, artifact, Cloudflare metadata, migration ledger, dry-run,
  active-version comparison) before its single deployment step and stops without publishing if any
  check fails. Anything touching `migrations/`, `wrangler.jsonc`, D1/R2, cron, secrets, scanner, or
  Print Agent uses the full path: `preflight`, review of its evidence, then `publish`.
- To save time, on the fast path the approved `publish` run may be dispatched right after the merge,
  while the CI run for that same `production` SHA is still in progress. The Production environment
  review is given (and its link shared) only after **both** that CI run and the release run's own
  validation succeeded. If either fails, reject the review and do not publish. The full path still waits for
  CI before `preflight`.
- Before publication, verify the candidate checkout is clean, re-fetch and confirm the exact SHA,
  and reconcile the current active Worker version/source with the approved preflight (on the fast
  path, with the same run's preflight steps). Stop if any identity or live-version check is uncertain.
  The workflow concurrency lock serializes only runs of that workflow; Dashboard, direct CLI, other
  automation, and other sessions are outside that lock and must be paused and checked separately.
- `npm run deploy:production` intentionally exits with instructions and does not publish. Keep
  `npm run deploy:dry-run:production`, tests, and builds available. Never bypass the workflow with raw
  `wrangler deploy`.
- Preserve production D1/R2 data, secret bindings, cron jobs, scanner integration, Windows Print
  Agent v7, `PRINT_ENABLED=true`, and `PHYSICAL_INTAKE_MODE=on`. Never bypass exact-SHA, artifact,
  concurrency, active-version, settings, or migration-ledger checks, and never change the release
  baseline to bypass a blocked migration.
- Never touch `~/.codex/secure-backups` or `~/Documents/uluslarasiofis-*`.
- Historical worktrees, folders, unmerged branches, and remaining Cloudflare resources
  are retained until explicit user deletion approval. Only merged temporary task branches created for
  a verified live feature may be cleaned up by the orchestrator.
