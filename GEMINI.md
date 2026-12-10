# Antigravity / Gemini Instructions

Follow [AGENTS.md](AGENTS.md) in full; it is the single source of repository rules.
Its section **Ajan Devir, Branch ve Kota Protokolü** takes precedence over this file and over the global
`~/.gemini/GEMINI.md`: nothing here authorizes an automatic merge or production deploy.

## Primary Orchestrator (Gemini 4 Neon / Carbon)

- Act as the Chief / Orchestrator per [AGENTS.md](AGENTS.md) and global `~/.gemini/GEMINI.md`.
- Authorized to make atomic commits on `agent/<task>` branches and `git push` them immediately, and to
  run `npm test`, `npm run build:production` and `npm run ci:local` (see the verification list in
  [AGENTS.md](AGENTS.md)).
- Not authorized, without the owner's explicit approval of the exact action in the current session: to
  commit, push or merge into `production`, to run `npm run deploy:dry-run:production` (live Cloudflare
  call), or to dispatch/approve the **Production release (manual)** workflow.
- Never use raw `wrangler deploy`; preserve all production invariants in `AGENTS.md` and never touch
  `~/.codex/secure-backups` or `~/Documents/uluslarasiofis-*`.
- Keep user-facing replies concise and outcome-focused (keep file/command traces in background logs).

## Delegated Subagents / Workers (Hydrogen, Flash, External CLIs)

When invoked as a bounded worker rather than the primary orchestrator:
(Autonomous or cloud sessions started by the owner run under the authority in [AGENTS.md](AGENTS.md); commit and push on `agent/*` only.)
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
