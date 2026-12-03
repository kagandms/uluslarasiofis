## Production development and release

Use one active project folder on the `production` branch. On this Mac it is
`/Users/kagansmtdms/Downloads/Проекты/uluslarasiofis-production`; other machines use
their actual authorized repository root (cloud checkout: `/workspace/uluslarasiofis`). Develop on
`production`; create another branch or worktree only when the user explicitly requests it. Sessions
sharing the active folder work sequentially and never write to it concurrently.

At each session start, fetch `origin/production` and verify the actual Git root, branch, HEAD,
ahead/behind state, worktree list, and tracked, staged, and untracked changes. Stop on unexpected
divergence or dirty state and preserve existing user changes.

After scoped local tests, build, and production dry-run, make a reviewed commit and push to
`production` only if repository protection permits; do not change protection or bypass it. CI is a
separate check. Push and CI do not deploy the live Worker. Production publication is separate and
requires an explicit request through the manual exact-SHA workflow, including the tested artifact,
active Worker version, and release record checks in [the manual release guide](docs/manual-production-release.md).

[Browse development, component, and release documentation](docs/README.md).

# Uluslararası Öğrenci Ofisi Portalı

The repository contains the public student portal, staff workspaces, a YKN Chrome extension, and a student-owned residence application wizard with private document uploads. Server-side readiness checks the final document policy before submission; the source checks do not replace live end-to-end acceptance.

For the component map, document status, and generated-output handling, see the [documentation index](docs/README.md).

## Routes

- `/`, `/basvuru/`, and `/basvurum/` are public.
- `/yetkili/` serves the staff application. Staff APIs require the configured shared D1 account and an opaque `staff_session` cookie. Individual staff management and application assignment are not part of the runtime model.
- `/api/*` is handled by the Cloudflare Worker.

The authenticated staff page keeps the existing YKN, Kapak Hazırla, Tebliğ Bul, and application-review workspaces. Belgeler provides the nine static office PDFs with search, category filters, preview, and download controls.

## Local development

1. Run `npm ci`.
2. Copy `.dev.vars.example` to `.dev.vars` and fill only the local service values you use.
3. Run `npm run db:migrate:local` to apply versioned migrations to the local D1 database.
4. Run `npm run dev:worker` to use the Vite Cloudflare runtime with local D1 and R2 bindings.
5. Run `npm test` for the full regression suite or `npm run build` for the production build.

`npm run dev` remains available for front-end-only work. It does not emulate Worker APIs. `pretest` and `prebuild` package the YKN extension before their main command. Local D1 and R2 emulation use the local bindings in `wrangler.jsonc` and are separate from production.

## Cloudflare production

The `production` Wrangler environment (`goc`) is bound to D1 database `uluslarasiofis-production` and private R2 buckets `uluslarasiofis-documents-production` and `uluslarasiofis-print-production`. Wrangler config does not declare a public R2 domain, and the application creates no public object URLs. Public `r2.dev` and custom-domain access must remain disabled on production R2 buckets.

Inspect the production build and dry-run locally without publishing with:

```sh
npm run build:production
npm run deploy:dry-run:production
```

Production deployments happen only through the manual GitHub Actions workflow documented in [the manual release guide](docs/manual-production-release.md). Local `npm run deploy:production` intentionally exits without publishing.

## Worker bindings and secrets

Local `.dev.vars` can contain:

- `STAFF_SHARED_USERNAME` for the single common staff account; configure the matching D1 account before enabling login.
- `STAFF_BOOTSTRAP_TOKEN` for local first-account bootstrap.
- `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, and `R2_SECRET_ACCESS_KEY` for server-side local R2 signing. Leave them empty when capability signing is not needed.
- `APPS_SCRIPT_URL` and `APPS_SCRIPT_API_KEY` for the existing tebligat proxy.
- `AZURE_VISION_ENDPOINT`, `AZURE_VISION_KEY`, and `GOOGLE_VISION_API_KEY` for the staff OCR endpoint.

`R2_BUCKET_NAME` is selected by the local or production Wrangler environment. It is a resource name, not a secret. The YKN extension manifest carries only the explicitly approved production portal origins.

## Backend foundation

- D1 repositories isolate student, application, document, staff, session, audit, notification, and rate-limit persistence. Application creation batches the student/application/session/audit writes. The database enforces normalized student number uniqueness, one active application per student, and the `initial`/`renewal` application types. The old `assignments` table remains in the existing migration history but is not queried by the runtime; schema cleanup requires a separately authorized migration.
- Applicant drafts require a student number, email, and phone. Their sessions use hashed opaque tokens. Public application reads, updates, requirements, and document mutations use only the valid owner session. `student_number` is an identifier and grants no authorization.
- `POST /api/public/applications/current/submit` requires the owner session, same origin, complete persisted fields, accepted declaration, policy-required current finalized documents, and applicable age, accommodation, host, fingerprint, and application-type conditions. An incomplete application remains not ready; a ready draft transitions once with its audit event. Local tests do not certify live end-to-end acceptance.
- The configured `STAFF_SHARED_USERNAME` is the only account allowed to log in or reuse a staff session. There are no runtime endpoints for individual account creation, password reset, deactivation, or staff assignment; legacy rows outside the configured identity are inaccessible. The shared account uses the existing PBKDF2-HMAC-SHA-256 password hash and opaque D1-backed `staff_session` cookie. Cookies are `HttpOnly`, `Secure`, and `SameSite=Strict`, expire absolutely, and are rejected after 30 minutes idle. `last_seen_at` is touched at most every five minutes during active use. The idle limit and touch interval live in `src/server/config/sessionPolicy.js`.
- R2 remains private. The storage provider adapter creates opaque UUID keys under `quarantine/`, performs Worker-mediated object operations, and creates method/object-bound S3 presigned PUT and GET capabilities with 30–300 second expiry. Student document upload intents are owner-session-bound; finalization checks the stored object metadata and advances a revision only after verification. New files remain `scan_status = 'pending'` until a scanner marks them clean. The adapter never creates public object URLs. Configure bucket CORS for the exact portal origins before enabling browser uploads. Presigned URLs must be treated as bearer tokens and never stored in D1 or logs.
- API errors use `{ error: { code, message, retryable }, requestId }` and an `X-Request-Id` header. Provider and database details stay server-side.
- Local tests do not certify deployed Cloudflare CPU budget for password KDF operations.

## Student residence application wizard

- `/basvuru/` creates a draft and binds it to an opaque owner session. Editable contact and residence fields autosave to D1 after a short debounce; no applicant fields, files, upload intents, or signed capabilities are persisted in browser storage. Returning with the same valid session reloads server state.
- The five-step wizard includes contact, residence, documents, a versioned product acknowledgement, and a safe review. The acknowledgement confirms the correctness of submitted contact/application information and responsibility for incorrect information; it is not final legal or KVKK text. `PUBLIC_DECLARATION_VERSION` is configured in `wrangler.jsonc`. The Worker stores the acknowledged version and its own timestamp with an audit event.
- Residence-document display and upload constraints come from `src/server/domain/documentPolicy.js`; D1 requirement rows supply active identities and document state. The final policy selects documents by accommodation, host answers, age, fingerprint, and application type. Submitted applications retain their policy snapshot while drafts use the final policy. The student requirements API returns only safe policy labels/help keys, accepted media types, byte limit, and current revision/review/scan state.
- The browser requests a short-lived method/header-bound upload capability, then sends file bytes directly to private R2 with XHR progress and abort/timeout handling. The Worker verifies stored object metadata before making the new revision current. Ambiguous finalize responses retry the same intent first. Scan remains pending until a real scanner updates it.
- Students can replace a current draft document by creating a new revision. Delete first removes revisions from current student visibility, then removes R2 objects. Failed R2 cleanup remains recorded in D1 and is retryable from the document card. Only owner sessions can read requirements or mutate a draft.
- `migrations/0003_session3_document_cleanup.sql` adds retryable private-object cleanup state. Remote migrations, bucket CORS changes, secret provisioning, deployment, and live upload/UAT require owner operations.

## Apps Script integration

The server proxy accepts only `getAll`, `search`, `add`, `update`, `unmark`, and `remove`, and sends the key in the server-side JSON POST body. The Apps Script source reads the key from Script Properties under `API_KEY`; its live deployment must be updated and checked separately.

## Extension packaging

The extension package includes exact production (`topkapiunigoc.com`, `www.topkapiunigoc.com`, `goc.topkapiuni.workers.dev`, `topkapiikamet.vercel.app`), Apply, YÖKSİS, and localhost origins. Do not add preview-domain or university-subdomain wildcards.
