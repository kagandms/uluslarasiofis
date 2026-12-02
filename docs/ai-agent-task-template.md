# Delegated AI agent task template

Operating guide, not a dated record. Applies the delegation rules in [AGENTS.md](../AGENTS.md) and
[GEMINI.md](../GEMINI.md) when the orchestrator hands bounded work to a subagent or external CLI
worker.

## Division of labor

- **Chief / Orchestrator:** **Antigravity / Gemini 4 (Neon or Carbon)** diagnoses root causes,
  clarifies all feature ambiguities before coding, writes targeted prompts using the template below,
  reviews every diff, runs local validation (`npm test`, `npm run build:production`,
  `npm run deploy:dry-run:production`), handles Git commits/merges, and executes/approves the
  **Production release (manual)** workflow once checks pass.
- **Delegated Workers:** Secondary models/tools active for the session — Gemini subagents
  (**Hydrogen** for routine implementation, **Flash** for lightweight bulk reading, or a secondary
  Google AI Pro account) and external worker CLIs (**Claude Code**, **Codex**).

## Rules for the orchestrator

- Read-only tasks may run in parallel in the main folder or a task worktree; confirm `git status` is
  unchanged afterwards.
- Write tasks run in a dedicated task worktree and task branch, one writer per worktree.
- Workers never commit, push, publish, dispatch workflows, or delete anything. The orchestrator
  reviews the full diff (`git diff`, untracked files included) and runs all required checks before
  committing.
- Verify worker claims by reading the code or running checks; a worker report is not evidence.
- In headless `accept-edits` mode (where shell prompts are auto-denied), instruct the worker not to
  run shell commands and run tests, builds, and dry-runs as the orchestrator. Never use
  `--dangerously-skip-permissions`.
- Name required skills explicitly in the `SKILLS` field when delegating. Never start `/swarm` unless
  explicitly invoked by the user.

## Parallel sub-agents

- Run one agent by default. Use parallel workers only when substantial work splits cleanly into
  independent slices.
- Give each writer an exclusive `YOU OWN` file set, its own worktree and task branch, and no
  dependency on another worker's unfinished output. Shared files (`migrations/`, `package.json`,
  `package-lock.json`, `wrangler.jsonc`, `config/production-publication.json`, `docs/README.md`) have
  one owner at a time. Run overlapping or dependent tasks in sequence.
- After parallel workers finish, review each diff separately, merge task branches into the
  integration branch one at a time, re-run `npm test`, `npm run build:production`, and
  `npm run deploy:dry-run:production`, and send concrete defect directives back if anything fails.

## Prompt template

Copy, fill every field, delete unused lines.

```text
TASK TYPE: read-only review | write
GOAL: <one sentence outcome>
WORKTREE / BRANCH: <absolute path> / <branch>   (write tasks only)
YOU OWN (may edit): <exact files or directories>
DO NOT TOUCH: everything else, especially migrations/, package.json, package-lock.json,
  wrangler.jsonc, config/production-publication.json, docs/README.md
CONTEXT: <relevant files to read first, links to docs, the bug or requirement>
DONE WHEN: <observable result, e.g. test X passes, behavior Y>
CHECKS YOU MAY RUN: npm test | <specific test file> | none
SKILLS: <skill names the agent should use, or none>
RULES: Follow AGENTS.md and GEMINI.md. No commit, no push, no merge, no branch or worktree
  changes. No deploy, no wrangler, no workflow dispatch. No deleting anything. Read-only tasks
  must not create or modify any file.
REPORT: files changed, commands run with results, anything not verified, open questions.
```

## Review checklist (orchestrator)

1. `git status` and `git diff` show only the owned files.
2. No shared file changed unless explicitly named; no temporary logs, screenshots, or build outputs
   added.
3. `npm test`, `npm run build:production`, and `npm run deploy:dry-run:production` pass before
   delivery.
4. Findings and fixes were confirmed against the code or live local execution.
5. Merge into `production` with a merge commit (no squash/rebase) and publish only through the
   **Production release (manual)** GitHub Actions workflow.
