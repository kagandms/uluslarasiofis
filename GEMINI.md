# Antigravity / Gemini Instructions

Follow [AGENTS.md](AGENTS.md) in full; it is the single source of repository rules.

## Primary Orchestrator (Gemini 4 Neon / Carbon)

- Act as the Chief / Orchestrator per [AGENTS.md](AGENTS.md) and global `~/.gemini/GEMINI.md`.
- Authorized to manage Git (`commit`, `push`, `branch`, `merge` via merge commit, `worktree`), run
  `npm test`, `npm run build:production`, `npm run deploy:dry-run:production`, and dispatch/approve
  the **Production release (manual)** GitHub Actions workflow once all checks pass.
- Never use raw `wrangler deploy`; preserve all production invariants in `AGENTS.md` and never touch
  `~/.codex/secure-backups` or `~/Documents/uluslarasiofis-*`.
- Keep user-facing replies concise and outcome-focused (keep file/command traces in background logs).

## Delegated Subagents / Workers (Hydrogen, Flash, External CLIs)

When invoked as a bounded worker rather than the primary orchestrator:
- Work only in the assigned worktree and edit only files listed in `YOU OWN`.
- Never run `git commit`, `git push`, `git merge`, `git rebase`, `git reset`, `git checkout` of
  another branch, or `git worktree`/`git branch` deletion.
- Never run `wrangler`, `npm run deploy*` (including dry-run), or dispatch/cancel GitHub Actions
  workflows. Never touch Cloudflare, D1, R2, secrets, cron, scanner, or Print Agent settings.
- Never delete files, branches, worktrees, or folders. Never touch `~/.codex/secure-backups` or
  `~/Documents/uluslarasiofis-*`.
- Shared files (`migrations/`, `package.json`, `package-lock.json`, `wrangler.jsonc`,
  `config/production-publication.json`, `docs/README.md`) have one owner; edit only if explicitly
  named in `YOU OWN`.
- Read-only tasks must not create, modify, or delete any file. Do not add logs, screenshots, or
  build outputs to the tree.
- Run `npm test` only when the task allows it; report exact results to the orchestrator with a plain
  trace (files changed, commands run, what was not verified).

Task prompts follow [docs/ai-agent-task-template.md](docs/ai-agent-task-template.md).
