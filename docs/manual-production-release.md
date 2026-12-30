# Manual production release

Only `.github/workflows/production-release.yml` publishes. Dispatch it on `production` with the
full reviewed SHA; the workflow rejects a SHA that differs from current `origin/production`.
`operation=preflight` does not publish; it is the first step of the full path. Small, code-only fixes may
use the fast path in `AGENTS.md` and request `operation=publish` directly, because that run repeats the
same validation and protected checks before it deploys and stops on any failure. On that path the run may be
dispatched while CI for the same SHA is still running, but the Production environment review waits until both
have succeeded. `operation=publish` requires a
separate, explicit user request for that exact SHA and operation, followed by the configured
Production environment review. Never dispatch automatically. The workflow does not merge branches;
an unmerged candidate SHA cannot pass its `production` HEAD checks. This candidate sets the reviewed
code-only baseline in `config/production-publication.json` to
`b98ecc7021b9343231ac8f3c337e34e93dda8eae`, which contains production schema migrations
`0034_yoksis_document_audit.sql`, `0035_yoksis_audit_glob_limit.sql`,
`0036_application_spreadsheet_records.sql`, `0037_application_gocnet_attempts.sql`,
`0038_final_application_documents.sql`, and `0039_staff_order_and_acknowledgement_indexes.sql`. The 5 November 2026 read-only review confirmed the 0038
ledger entry, both added column definitions, and all eight expected catalog rows against the exact
migration source. Aggregate policy/status counts were consistent with the intended submitted-policy
snapshot and draft upgrade, but do not prove historical migration effects or live code identity. This
baseline records the reviewed source boundary only; it does not prove live artifact equality or rollback
safety, and it does not apply a migration. Earlier release and rollback evidence remains under
`docs/production-only-evidence/`; the R2 recovery copy is in the same Cloudflare account.

## Release procedure

1. Start from a clean candidate and use the exact full SHA at current `production` HEAD. Run
   **Production release (manual)** on `production` with `operation=preflight`, then approve the GitHub
   **Production** environment review.
   CI validates that SHA; the protected job checks the artifact, Cloudflare metadata, D1 ledger and
   exact-artifact dry-run. `preflight` does not publish or apply migrations.
2. Review all preflight evidence and the remaining recovery limits. A deployment requires a separate,
   explicit user request for that exact SHA and scope. Only then run the workflow with
   `operation=publish`; the Production environment review is still required. The workflow publishes
   the tested artifact and performs read-only post-deploy metadata and six fixed-route GET checks.
   HTTP success is availability evidence only; it does not prove application behavior.
3. Inspect the active Worker version, release annotation, manifest checksum and health results. A
   failed or uncertain result requires investigation before another attempt. There is no automatic
   retry, rollback, migration, restore, or print queue replay.

Production environment reviewer/branch restrictions and administrator bypass settings must remain
unchanged. Cloudflare credentials exist only in that environment. `production-release` concurrency
serializes runs of this workflow; it does not lock Dashboard deployments, direct Wrangler/CLI
commands, other automation, or other sessions. Those external writers must be paused and checked
before and during a release. HEAD is refreshed before activation and the live version must still
match preflight. The same SHA already active is rejected. `npm run deploy:production` is blocked
locally with instructions to use this workflow. Raw Wrangler commands are not technically blocked
by that package-script guard.

## Exact artifact and preserved settings

CI uploads then downloads its manifest-bound artifact, verifies file list/length/SHA-256/source SHA,
then prepares and verifies the upload package without credentials or rebuilding. Only the two reviewed
hidden build paths are allowed by the existing manifest guard. Package/config checksums remain checked.
Wrangler `--no-bundle --dry-run --outfile` is used **locally only**, never for remote deployment.
Code modules must match the artifact byte for byte. Wrangler normalizes source-map paths during
serialization; the uploader explicitly restores the original tested source-map bytes before hashing.
Static assets use the existing pinned Wrangler BLAKE3 hash protocol and exact manifest bytes.

The publisher stages static assets and a Worker version, then issues exactly one 100% deployment POST.
All requests stop on failure without SDK retries. Staging failure leaves the active version unchanged;
unused staged assets/versions may remain. No production D1/R2 object API is used. This assets upload
is Cloudflare's Worker static-assets storage, not the application's DOCUMENTS/PRINT_FILES buckets.
Bindings, including all runtime secrets, inherit by name using the API-supported `version_id: latest`; values are never fetched or supplied.
The latest uploaded version must equal the approved active version before staging and again immediately
before the strict version upload. After staging, latest must be our candidate before activation. Any
mismatch stops without retry, deletion, rollback or promotion. Existing external writers must remain
paused; these reads cannot provide a server-side atomic lock against Dashboard uploads.
Live compatibility settings must match the reviewed configuration. Placement/limits/cache options
are copied unchanged; no routes/subdomain/cron/settings PATCH is issued. Metadata is compared after
activation and read-only binding/secret/cron preflight runs again. Application crons continue normally.

Normal releases reject any difference in `wrangler.jsonc`, `migrations/`, or the runtime secret metadata
allowlist against the pinned reviewed baseline. Such changes need a separate explicit configuration/data
approval and reviewed baseline update. This protects declared configuration/schema changes; application
code still needs human review for new data-mutating behavior. There is no automatic data migration.

## Critical feature checks

The local suites below cover source behavior; post-release checks must not be described as end-to-end
acceptance. Six HTTP 200 responses alone are not a functional test.

| Area | Existing local coverage | Read-only post-release evidence | Requires separately authorized UAT for end-to-end behavior |
| --- | --- | --- | --- |
| New documents, accommodation/host conditions, age/application type, old policy snapshots | `test/finalDocumentPolicy.test.js`, `test/finalDocumentFlow.test.js`, `test/conditional-documents.test.js`, `test/submissionReadiness.test.js` | Active version SHA/annotation and release artifact identity; no applicant decision is proven | Synthetic application through each conditional branch, save/reload, upload/readiness, including an old submitted application |
| Draft persistence and submission readiness | `test/backendApiContract.test.js`, `test/applicationTracking.test.js`, `test/submissionReadiness.test.js` | Read-only version/config checks cannot prove a successful owner-session write or submit | Authorized synthetic owner-session save/reload and eligible/not-ready submission cases |
| Staff detail and PDF | `test/staffApplicationsUi.test.js`, `test/applicationDocumentPdf.test.js`, `test/backendApiContract.test.js` | Public GET checks do not prove authenticated staff rendering or PDF contents | Authorized staff test record, detail view, and generated PDF inspection |
| YKN/GöçNet and spreadsheet | `test/yoksisDocumentAudit.test.js`, `test/gocnetTransfer*.test.js`, `test/applicationSpreadsheet.test.js`, relevant cases in `test/staffApplicationsUi.test.js` | Worker identity/settings checks prove no application-level transfer | Authorized non-production/test records for YKN/GöçNet and Apps Script writes; no real student update without its own authorization |
| Scanner and Print Agent | `test/scanner/*.py`, `test/scannerApi.test.js`, `test/scannerQueue.test.js`, `scripts/print_agent/test_print_agent.py`, `test/print*.test.js`, `test/production-print-config.test.js` | Secret/binding/cron metadata and active-version checks prove configured metadata only | Authorized scanner sample and Print Agent v7 hardware/queue UAT; never infer physical output from HTTP status or unit tests |

Post-release read-only checks can establish the active Worker version and release SHA annotation,
artifact/config identity, declared bindings/secrets/cron metadata, migration-ledger names, and the
responses of fixed public GET routes. They cannot prove a student upload, policy decision, staff
workflow, spreadsheet mutation, scanner processing, or physical print. Such state-changing and
hardware checks require separately authorized UAT with synthetic records and controlled test files.

## 0038 baseline evidence and history requirement

The previous code-only baseline was `2f583e170fd929a0efc170df86656c0565f6ad58`. Its only
protected-path difference to the selected anchor `b1590deca163e6aeb30038722e02d74fd4933646` is
`migrations/0038_final_application_documents.sql`; the migration SHA-256 is
`626e7d5c9d445d4e81ba22f4a5abc3b7e743f0514ccec5dcc1d5192b3c9b6401`, matching the preserved
release source copy. From that anchor to this candidate, `migrations/`, `wrangler.jsonc`, and
`scripts/ci/runtime-secret-metadata.mjs` have no differences. The read-only production checks recorded
the ledger row, the `final_document_policy` and `host_is_turkish` column definitions, and all eight
catalog rows matching 0038. Aggregate policy/status counts were consistent with the intended snapshot
and draft-upgrade behavior; because later application operations can change those counts, they are not
proof of historical effects. No applicant content was selected. No migration, ledger, schema, or live
data was changed.

The baseline anchor commit must remain in production history because the code-only scope check requires
it to be an ancestor of each candidate. A squash merge removes that exact commit, and a rebase merge
rewrites its SHA; either can break the baseline ancestry check. Preserve the anchor with a merge method
that retains its exact commit ancestry. This baseline does not establish live code identity or rollback
safety.

The active Worker has not been bound to a source SHA/artifact manifest. This candidate preserves the
final-document feature only; it does not establish that every live behavior or out-of-band change is
represented in this branch. Before any future release, inventory and reconcile the active version's
available source/config metadata and all known live-only changes against production source and
release evidence.

## 0039 baseline evidence

Dated 10 November 2026. Source: the owner applied `migrations/0039_staff_order_and_acknowledgement_indexes.sql`
(SHA-256 `0df6385981c1fd700cb35ce8cdb1e9441c1c1cc63d0e2f0c004f8f9d68edfdba`) to production D1 with `wrangler d1 migrations apply`; this release workflow never
applies migrations. It only creates indexes: `idx_applications_staff_order` (already present in production,
created by hand, so a no-op there) and the partial `idx_audit_events_contact_acknowledgement`
(`WHERE event_type = 'application.contact_responsibility_accepted'`). No rows were read or changed by content.
Validation status: read-only production checks after the apply confirmed the ledger row, both index
definitions, a query plan that seeks the new index, and that the lookup for the application with the most
audit events (252) now reads 4 rows instead of about 496. The baseline advance only records the reviewed
source boundary; it does not prove live artifact equality or rollback safety.

## 0040 baseline evidence

Dated 10 November 2026. Source: the owner applied `migrations/0040_application_ratings.sql`
(SHA-256 `3963242e0f8fb0378a1b7aa5316f64c4053a524e8f0ea3773875d1362a0ce9e1`) to production D1 with
`npm run db:migrate:production` (`wrangler d1 migrations apply --remote --env production`) after an explicit
owner request; this release workflow never applies migrations. The migration only creates the new table
`application_ratings` (one student rating and optional feedback per application, with CHECK constraints and
the `idx_application_ratings_updated` index). No existing table or row was changed.
Validation status: `wrangler d1 migrations list --remote --env production` reports no pending migrations after the
apply. The baseline advance records the reviewed source boundary that includes this schema change; it does not prove
live artifact equality, rollback safety, or that the Worker has been published.

## 0041 baseline evidence

Dated 10 November 2026. The owner applied `migrations/0041_drop_duplicate_revision_file_scan_index.sql`
(SHA-256 `23126acbf102ca5cf587197a20706cbd3344a29129675cd6ae90de97feb28106`) to production D1 with `wrangler d1 migrations apply`; this workflow never applies migrations.
It drops only `idx_document_files_scan_status`, a redundant index with the same leading column as
`idx_revision_files_scan_pending`, which the scanner claim and reconcile queries keep using. Read-only checks
after the apply confirmed the ledger row, that the redundant index is gone and the pending index remains.
No content rows were read or changed. The baseline advance records the reviewed source boundary only.

## Canonical portal domain baseline evidence

Dated 14 November 2026. The owner approved four `wrangler.jsonc` production variable changes introduced by commit `e1c4be0810be0c85b8527390b388b50bec10e271` for the new canonical domain `topkapiunigoc.com`: `PUBLIC_PORTAL_ORIGIN_ALLOWLIST` now lists `https://goc.topkapiuni.workers.dev,https://topkapiunigoc.com` (`PUBLIC_PORTAL_ORIGIN` is unchanged), and `PORTAL_CANONICAL_ORIGIN` = `https://topkapiunigoc.com`, `PORTAL_REDIRECT_ENABLED` = `false`, `PORTAL_REDIRECT_SCOPE` = `home` were added. The owner set the live variables in the Cloudflare dashboard (plain text); this workflow never sets them.
Read-only check afterwards (`wrangler versions view`, version `b2befc3e-77de-43a5-b901-54c2285412ec`): the four values equal the declared configuration and the live Worker has 15 secret bindings. The legacy-host redirect is disabled (`PORTAL_REDIRECT_ENABLED` = `false`); only the `www` host redirect is active once the code is published. The custom domains `topkapiunigoc.com` and `www.topkapiunigoc.com` were attached to Worker `goc` in the dashboard; no routes are declared in `wrangler.jsonc`. No secret values were read or recorded. The baseline advance records the reviewed source boundary only; it does not prove live artifact equality.

## Telegram recovery bot and print QR origin baseline evidence

Dated 16 November 2026. The owner approved, in the session conversation, the protected-path changes contained in commit `3fd520bf273fd44c91bb8af862c725174d3070fa`: the runtime secret allowlist gained `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (17 reviewed names; both are optional and are not in the required print secrets list, the bot stays disabled when either is missing); `wrangler.jsonc` gained the plain-text variable `TELEGRAM_BOT_USERNAME` (staging empty, production `topkapiunigoc_bot`); and the production `PUBLIC_PORTAL_ORIGIN` changed from `https://goc.topkapiuni.workers.dev` to `https://topkapiunigoc.com` (commit `8547d71`, so new receipts and the A4 student guide QR codes encode the canonical domain; the workers.dev origin remains in `PUBLIC_PORTAL_ORIGIN_ALLOWLIST`). No migration changed.
The owner set both live variables and the two secrets by hand (dashboard and `wrangler secret put --env production`); this workflow never sets them. Read-only check afterwards (`wrangler versions view`, version `57e774e8-0ee0-4869-ac0f-995875aa0b4f`, active at 100%): `TELEGRAM_BOT_USERNAME` and `PUBLIC_PORTAL_ORIGIN` equal the declared configuration and the live Worker has 17 secret bindings including both Telegram names. No secret values were read or recorded. The baseline advance records the reviewed source boundary only; it does not prove live artifact equality or that the Telegram webhook works end to end.

## 0043 and 0044 baseline evidence

Dated 17 November 2026. Source: the owner explicitly approved, in the session conversation, applying
`migrations/0043_approve_documents_of_migrated_applications.sql` (SHA-256
`cb84fd32da8d13ac1f3dd4dd101d69b131485bacf4a003dfa21a93bf9ba55db6`) and
`migrations/0044_staff_record_notes.sql` (SHA-256
`94e69c474716526060fe186acb7e83454a4916bece97bc06843b50816cc11dd4`) to production D1 with
`npm run db:migrate:production`; this workflow never applies migrations. A Time Travel bookmark was recorded
before the apply (`000006c3-0000022e-00005126-77871334fbd4e68dfe2ed802556bf005`). `0043` approved the current clean,
finalized document revisions of applications already in `sent_to_migration`, `migration_approved` or `completed`
(861 applications in scope, 857 changed, 7408 revisions) and wrote one system audit event per changed
application (857 rows, request id `migration-0043`); application status and `updated_at` were not changed.
`0044` created the empty `staff_record_notes` table. `0044` first failed once with the transient D1 overload
error 7429 and was re-applied successfully. Read-only checks afterwards: `wrangler d1 migrations list --remote`
reports no pending migrations, zero eligible revisions remain unapproved, 857 audit rows exist,
`staff_record_notes` has 0 rows and the in-scope application count is unchanged. The baseline advance records
the reviewed source boundary (commit `04d72c2be5d65536cf1a7d141f6f9f24f26b7e4a`) that includes these schema
changes; it does not prove live artifact equality, rollback safety, or that the Worker has been published.

## 0045 and Workers AI binding baseline evidence

Dated 23 November 2026. Source: the owner explicitly approved, in the session conversation, applying
`migrations/0045_office_inquiries.sql` (SHA-256
`58d2fc63afa63c5a83ad5c799fffb99de1d7687ceb775530e73ba1ea27a0dead`) to production D1 with the same command
as `npm run db:migrate:production` (`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`);
this workflow never applies migrations. A Time Travel bookmark was recorded before the apply
(`000006fe-00000516-0000512c-633ce9efd80481ed86cdff5349933546`). The migration only creates the new table
`office_inquiries` (visitor questions from the home page form, kept until staff delete them) and two indexes
`idx_office_inquiries_status_created` and `idx_office_inquiries_created`; no existing table or row was read
or changed. Read-only checks after the apply: `wrangler d1 migrations list --remote --env production` reports
no pending migrations, the table and both indexes exist, and `office_inquiries` has 0 rows.

The same candidate adds the Workers AI binding declaration (`"ai": {"binding": "AI"}`) to `wrangler.jsonc`
(top level, staging and production) for the home page assistant. The release workflow never creates it: the
owner adds the binding by hand in the Cloudflare dashboard (Workers & Pages > goc > Settings > Bindings >
Add > Workers AI, variable name `AI`) after the release; until then the assistant answers `503`
(`CHATBOT_UNAVAILABLE`) and the widget is hidden behind `?bot=1`. `scripts/ci/worker-settings.mjs` accepts
an optional live `AI` binding of type `ai`.

The code-only baseline advanced to `998cfeb4a25bf51b54a6cfc6f08b2cfa12866ba7` (the reviewed source that
contains migration `0045` and the `ai` declaration). Validation status: the baseline records the reviewed
source boundary only; it does not prove live artifact equality or rollback safety. The first preflight run
`45142517656` for `998cfeb` stopped, as designed, at the code-only scope check because these protected paths
differed from the previous baseline `04d72c2be5d65536cf1a7d141f6f9f24f26b7e4a`.

## 0046 and 0047 baseline evidence

Dated 24 November 2026. Source: the owner explicitly approved, in the session conversation, applying
`migrations/0046_yoksis_audit_import.sql` (SHA-256
`e77eae5d5858cbdd9bef2960c31ff8542a55db2c005561d5f2375967abb90f37`) and `migrations/0047_chat_log.sql` (SHA-256
`e5ba1df656632c98dbb21bed31ab712a15fbe24342bd3433d702f14212ab29e9`) to production D1 with the same command
as `npm run db:migrate:production` (`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`);
this workflow never applies migrations. A Time Travel bookmark was recorded before the apply
(`00000711-00000166-0000512d-568b3a5f78aaa95f699376e3616a1352`). `wrangler d1 migrations list --remote --env production`
listed exactly these two as pending before the apply. Both migrations only add schema. `0046` creates the table
`yoksis_audit_imports` with the index `idx_yoksis_audit_imports_finalized`, adds eight columns to
`yoksis_document_audit_records` and creates the index `idx_yoksis_audit_records_import`. `0047` creates the tables
`chat_sessions` and `chat_turns` with the indexes `idx_chat_sessions_last_at`, `idx_chat_turns_created`,
`idx_chat_turns_feedback_created` and `idx_chat_turns_outcome_created`. No existing row was read or changed.
Read-only checks after the apply: the migrations list reports no pending migrations, the three new tables and all
six indexes exist, the new tables have 0 rows, and `yoksis_document_audit_records` still has the same 1593 rows.

The same candidate adds the self-hosted MediaPipe face detector bundle (`vendor/mediapipe`, new dependency in
`package.json`) for the automatic passport photo crop; it does not touch `wrangler.jsonc`, secrets, bindings or
cron triggers. The code-only baseline advanced to `bf929bef91ed5ebd7aa1572814bfb151f76db283` (the reviewed
source that contains migrations `0046` and `0047`). Validation status: the baseline records the reviewed source
boundary only; it does not prove live artifact equality or rollback safety. The live active version at the time of
writing is the release of `9cf071d`; the next preflight for the candidate that carries this baseline has not run.

## 0048 and 0049 baseline evidence

Dated 27 November 2026. Source: the owner approved, in the session conversation, applying
`migrations/0048_office_inquiry_notes.sql` (SHA-256
`bc836bd507f40fec2efc5d2a3beb0980fbd224cf9a7f5ae484a2549bff5b4a8e`) and
`migrations/0049_migration_office_states.sql` (SHA-256
`f22b0062e749c4e730f800279dbbdfef88f6a626c3f24ab3675d5d857f37a2b2`) to production D1 with
`npm run db:migrate:production`, and then, as a separate approval, advancing this baseline, merging into
`production` and pushing. This workflow never applies migrations. A Time Travel bookmark was recorded before the
apply (`0000071f-00000e12-00005130-ae09804b1e0a2a2b7bed2066beb9e59a`), and the pending list contained exactly
these two. Both only add schema: `0048` adds three nullable columns to `office_inquiries`; `0049` creates
`migration_office_states` with two indexes and adds `record_date` to `yoksis_document_audit_records`. Read-only
checks afterwards: no pending migrations, the columns, table and indexes exist, the new table has 0 rows, row
counts of `office_inquiries` (10), `yoksis_document_audit_records` (2194), `applications` (1544) and
`physical_intakes` (714) were unchanged, and `PRAGMA foreign_key_check` returned no rows. The active Worker
version was still the release of `097020c`.

The code-only baseline advanced to `fb3af1b93b1d888135cc96361f63a41ef2daaa4f` (the reviewed source that contains
the final form of `0048` and `0049`). `wrangler.jsonc`, secrets, bindings, cron triggers and `package.json` did
not change. Validation status: the baseline records the reviewed source boundary only; it does not prove live
artifact equality or rollback safety. No preflight has run for the candidate that carries this baseline. Details:
[release preparation](2026-11-27-yetkili-yayin-hazirligi.md).

## 0050 baseline evidence

Dated 1 December 2026. Source: the owner approved, in the session conversation, applying
`migrations/0050_application_pre_review.sql` (SHA-256
`6000d4437c87c0242b760e4955b90bec51322664657efb0f0722ef1c1916693e`) to production D1 with
`npm run db:migrate:production` (`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`),
advancing the code-only baseline, pushing `production`, and running the full release workflow (`preflight` then
`publish`). This workflow never applies migrations. A Time Travel bookmark was recorded before the apply
(`00000728-0000148c-00005134-f833817cb141b0ae679be12ba0d0891b`), and `wrangler d1 migrations list --remote --env production`
listed only `0050_application_pre_review.sql` as pending. The migration only adds schema: three nullable columns on
`applications` (`pre_review_level` with a `CHECK` constraint, `pre_review_summary_json`, `pre_review_updated_at`) and
one index (`idx_applications_pre_review_level`). No existing rows were read or modified. Read-only checks after the
apply: `wrangler d1 migrations list --remote --env production` reports no pending migrations, all three columns and
`idx_applications_pre_review_level` exist, `applications` row count remained unchanged (`1671`), and
`PRAGMA foreign_key_check` returned no rows.

The code-only baseline advanced to `25df8a4c13a95f64155a9c00c8c88238080d802d` (the reviewed source that contains
`0050_application_pre_review.sql`). `wrangler.jsonc`, secrets, bindings, and cron triggers did not change.
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety.

## 0051 baseline evidence

Dated 9 December 2026. Source: the owner approved, in the session conversation, applying
`migrations/0051_missing_document_messages.sql` (SHA-256
`b812c5509cae5ed0409523736a228722c168c55b661688d7fb40c73a0456b69e`) to production D1 with
`npm run db:migrate:production` (`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`)
and advancing the code-only baseline. This workflow never applies migrations. The first preflight run
`48324156087` for `47b46a02a64637da141e8ba491995dd05c2e4876` stopped, as designed, at the code-only scope check.
A Time Travel bookmark was recorded before the apply (`00000834-000000b0-0000513c-fe61b42ca74119cd36d19af8ec3444ed`),
and `wrangler d1 migrations list --remote --env production` listed only `0051_missing_document_messages.sql` as
pending. The migration only adds schema: the tables `missing_document_cases` and `missing_document_messages` with
the indexes `idx_missing_document_cases_one_open`, `idx_missing_document_cases_open_reminder`,
`idx_missing_document_cases_record`, `idx_missing_document_messages_record_created` and
`idx_missing_document_messages_case_created`. No existing row was read or changed. Read-only checks after the apply:
the migrations list reports no pending migrations, both tables and all five indexes exist, and both tables have 0 rows.

The code-only baseline advanced to `47b46a02a64637da141e8ba491995dd05c2e4876` (the reviewed source that contains
`0051_missing_document_messages.sql`). `wrangler.jsonc`, secrets, bindings, and cron triggers did not change.
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety.

## 0052 baseline evidence

Dated 11 December 2026. Source: the owner explicitly approved, in the session conversation, applying
`migrations/0052_office_inquiry_reply_drafts.sql` (SHA-256
`99fcf442d8e09aa7e90e7d59f7ca6958f65d0a8096078edcc74231b4426e7a15`) to production D1 with
`npm run db:migrate:production` (`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`),
merging PR #100 into `production` with a merge commit (`68b7fa270ab76f417a6f228e2fc8c87dcf4f94f6`), advancing the
code-only baseline, and running the full release workflow (`preflight`, evidence review, then owner-approved `publish`).
This workflow never applies migrations. A Time Travel bookmark was recorded before the apply
(`00000847-000005b0-0000513e-3ff106261868418df344ad54d5202553`), and `wrangler d1 migrations list --remote --env production`
listed only `0052_office_inquiry_reply_drafts.sql` as pending. The migration only adds schema: seven nullable columns on
`office_inquiries` (`reply_draft_kind`, `reply_draft_reason`, `reply_draft_text`, `reply_draft_application_id`,
`reply_draft_phone_match`, `reply_draft_match_source`, `reply_draft_generated_at`) with `CHECK` constraints and one
partial index (`idx_office_inquiries_draft_pending`). No existing row content was read or modified. Read-only checks after
the apply: `wrangler d1 migrations list --remote --env production` reports no pending migrations, all seven columns and
`idx_office_inquiries_draft_pending` exist, `office_inquiries` row count remained unchanged (`47`), and
`PRAGMA foreign_key_check` returned no rows.

The code-only baseline advanced to `68b7fa270ab76f417a6f228e2fc8c87dcf4f94f6` (the reviewed source that contains
`0052_office_inquiry_reply_drafts.sql`). `wrangler.jsonc`, secrets, bindings, and cron triggers did not change.
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety.

## Document re-upload mail configuration evidence

Dated 22 December 2026. The owner asked, in the session conversation, for the Cloudflare mail setup to be completed.
The following were added to the live `goc` Worker in the Cloudflare dashboard (Production only): the `EMAIL` "Send email"
binding and the variables `MAIL_SENDER_ADDRESS`, `MAIL_REPLY_TO` and `RESUBMISSION_MAIL_ENABLED` = `true`. The dashboard
showed all four afterwards. `wrangler.jsonc` declares the same values under `env.production`; migrations, secrets and cron
triggers did not change.

The code-only baseline advanced to `38c2bed30a26f42fea1607f1283cd239670704ef` (the reviewed source that contains this
configuration). Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact
equality or rollback safety. Real mail delivery has not been tested yet, and no preflight has run for the candidate that
carries this baseline.

## 0054 baseline evidence

Dated 23 December 2026. Source: the owner approved, in the session conversation, merging PR #126 into `production`
(merge commit `9853d9b2e9353ea07f68b37acaf52d8293a7952f`), applying `migrations/0054_tebligat_events.sql` (SHA-256
`305e75bfbdee062464dd79b3e3246fdbf8c20e24dafe96f4dac9e3966a2d1321`) to production D1 with
`npm run db:migrate:production`, advancing the code-only baseline and running the full release workflow. This workflow
never applies migrations. A Time Travel bookmark was recorded before the apply
(`0000092a-00001456-0000514a-c6429492d62e223df080401609db7ef6`), and `wrangler d1 migrations list --remote --env production`
listed only `0054_tebligat_events.sql` as pending. The migration only adds schema: the table `tebligat_events` with the
indexes `idx_tebligat_events_record` and `idx_tebligat_events_one_delivery`. No existing row was read or changed. Read-only
checks after the apply: the migrations list reports no pending migrations, the table and both indexes exist, the table has
0 rows, and `PRAGMA foreign_key_check(tebligat_events)` returned no rows.

The code-only baseline advanced to `9853d9b2e9353ea07f68b37acaf52d8293a7952f` (the reviewed source that contains
`0054_tebligat_events.sql`). `wrangler.jsonc`, secrets, bindings, and cron triggers did not change.
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety.

## 0055 baseline evidence

Dated 24 December 2026. Source: the owner approved, in the session conversation, merging PR #133 into `production`
(merge commit `67761741f4c2fc0ec035bb8ab4404e49579492a7`), applying `migrations/0055_staff_timesheet_management.sql` (SHA-256
`91cc63888de8b6b913355afde118e2c82de4a81926e13540e3f6361c135beba7`) to production D1 with
`npm run db:migrate:production`, advancing the code-only baseline and running `preflight`. This workflow never applies
migrations. A Time Travel bookmark was recorded before the apply
(`0000092d-000027fc-0000514b-57c5493d62ff1eefc26f6780de0d2013`), and `wrangler d1 migrations list --remote --env production`
listed only `0055_staff_timesheet_management.sql` as pending. The migration rebuilds `staff_work_hours` with a `source`
column, copies every row, and adds the tables `staff_timesheet_people`, `staff_timesheet_settings` and
`staff_work_hour_changes`. Read-only checks before and after the apply: the table has 96 rows in both, and the row count,
total minutes, first and last work date, distinct ids and timestamp bounds per person are identical; all 96 rows have
`source = 'recorded'`. The migrations list reports no pending migrations, the replacement table is gone, both indexes exist
and `PRAGMA foreign_key_check(staff_work_hours)` returned no rows.

The owner also added the runtime secret `STAFF_ROSTER_PIN` to the live `goc` Worker. Its value was entered by the owner and
is not recorded anywhere. The reviewed secret-name list in `scripts/ci/runtime-secret-metadata.mjs` contains this name.

The code-only baseline advanced to `67761741f4c2fc0ec035bb8ab4404e49579492a7` (the reviewed source that contains
`0055_staff_timesheet_management.sql` and the secret name). `wrangler.jsonc` and cron triggers did not change.
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety.

## 0056 and office reading configuration evidence

Dated 25 December 2026. Source: the owner approved, in the session conversation, taking the office PC reading live. Two
settings were added to the live `goc` Worker in the Cloudflare dashboard (Production only): the service binding `OFFICE_OCR`
to `goc-okuma`, entrypoint `PortalEntrypoint`, and the variable `OFFICE_OCR_READ` = `only`. The dashboard showed both after a
reload; `wrangler.jsonc` declares the same values under `env.production`. `migrations/0056_document_ocr_facts.sql` (SHA-256
`c51d7248626381646739110c308ed08c9c7ecaf78419a5699cf0f81b0017314a`) was applied to production D1 with
`npm run db:migrate:production`; it was the only pending migration. A Time Travel bookmark was recorded before the apply
(`0000092f-00003e39-0000514c-f23b9a159bfd1c4f85bf8612fb616fe8`). The migration only creates the table `document_ocr_facts`;
no existing row was read or changed. Read-only checks afterwards: no pending migrations, the table exists and has 0 rows.

The code-only baseline advanced to `f689b945691bdd5e588ecbe0891a5d3ba00af886` (the reviewed source that contains `0056`, the
binding and the variable). Secrets and cron triggers did not change. Validation status: the baseline records the reviewed
source boundary only; it does not prove live artifact equality or rollback safety.

## Cloud reader removal evidence

Dated 25 December 2026. The owner asked, in the session conversation, to remove the Google and Azure readers and their keys now
that the office PC is the only reader. The runtime secrets `AZURE_VISION_ENDPOINT`, `AZURE_VISION_KEY` and
`GOOGLE_VISION_API_KEY` leave the reviewed list (16 names remain) and are deleted from the live `goc` Worker right before the
release that carries this section. The live code already ran with `OFFICE_OCR_READ` = `only`, so it did not use them. No
secret value was read or recorded. Migrations, `wrangler.jsonc` and cron triggers did not change.

The code-only baseline advanced to `705ed07a9e366933d1f819b64f6ff03d3cbb6e1b` (the reviewed source with the shorter list).
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality or
rollback safety. A rollback to an older version cannot read with a cloud service any more.

## Migration Authority mail configuration

Dated 29 December 2026. The owner decided, in the session conversation, that students get a mail when their application is
forwarded to the Migration Authority and none about its approval. `wrangler.jsonc` declares the new variable
`MIGRATION_MAIL_ENABLED` = `true` under `env.production` only. Migrations, secrets, bindings and cron triggers did not change.

**The live variable has not been added yet.** The owner adds it in the Cloudflare dashboard right before `preflight` of the
release that carries this section: `scripts/ci/worker-settings.mjs` stops a release while the live variables differ from
`wrangler.jsonc`, in either direction. No other release may run in between.

The code-only baseline advanced to `1387150bbf804acaa65ab1ff5e9b0267e27a859d` (the reviewed source that contains this variable).
Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality or
rollback safety. Real delivery of this mail has not been tested, and no preflight has run for the candidate that carries this
baseline.

## 0057 baseline evidence

Dated 30 December 2026. Source: the owner explicitly approved, in the session conversation, applying
`migrations/0057_residence_form_prefill_logs.sql` (SHA-256
`dd4cb81468ebdd5d0420416e3326b81d6a9ea6e17f305850a277f579b60f25da`) to production D1 with
`wrangler d1 migrations apply uluslarasiofis-production --remote --env production`; this workflow never applies migrations.
A Time Travel bookmark was recorded before the apply (`0000093a-000015a8-00005151-7b5236e53291de03d265cfa75761a995`), and the
pending list contained only `0057_residence_form_prefill_logs.sql`. The migration only creates the empty table
`residence_form_prefill_logs` (with `ON DELETE CASCADE` on `application_id`) and index
`idx_residence_form_prefill_logs_source_submitted`; no existing table or row was changed. Read-only checks afterwards:
`wrangler d1 migrations list --remote --env production` reports no pending migrations, the table and index exist in
`sqlite_master`, and `residence_form_prefill_logs` has 0 rows.

The code-only baseline advanced to `cc90288f924c1712a9794da7df0110f4dc99706f` (the reviewed source that contains migration
`0057`). Validation status: the baseline records the reviewed source boundary only; it does not prove live artifact equality
or rollback safety, and no preflight has run for the candidate that carries this baseline.

## Workers AI binding (chatbot)

Dated 2026-11-23. The Workers AI binding (`AI`) is **not** created or updated by the release
workflow. The owner adds it by hand once in the Cloudflare dashboard (**Workers & Pages > goc >
Settings > Bindings > Add > Workers AI**, variable name `AI`). Releases inherit it by name
(`bindings_inherit=strict` / `type: inherit`, `version_id: latest`), and preflight accepts `AI`
(type `ai`) as optional so releases work both before and after that manual dashboard step. Before
the live binding exists, `POST /api/public/chat` answers HTTP `503` (`CHATBOT_UNAVAILABLE`) and the
widget stays hidden behind `?bot=1`. `scripts/ci/local-worker-smoke.mjs` strips `ai` only from its
temporary checkout copy on purpose so `vite dev` runs offline without credentials and verifies the
`503` fallback. Validation status: written, not yet exercised by a live release.

## Permissions and remaining recovery risk

Existing account-scoped **Workers Scripts Edit** must permit Worker assets upload, version creation and
activation; the token also needs its D1 ledger-query access. Exact-SHA run #34 completed authenticated
read-only metadata and ledger checks, but did not exercise publish permission. If a future preflight or
publish check is denied, stop and report the endpoint, HTTP status and numeric error code without provider
payloads.

The 23 October recovery evidence includes a D1 SQL export, Time Travel bookmark, isolated SQLite restore
and `0028` rehearsal, plus a hash-verified R2 recovery copy and restore probe. The R2 copy is in the
existing print bucket in the same Cloudflare account, so it is not an independent-account backup. The
rollback check applies only to the current production schema; reassess it after `0028` and before any
transition-route record is accepted. A new production migration or data restore remains a separate
approved operation; this release workflow never applies migrations or restores data.

## 10057 compatibility correction

The historical failed run 38860053033 reached version creation and received HTTP 400 / 10057 before
activation. Static assets may have been staged; this was not an active Worker deployment. The former
explicit UUID inheritance was incompatible with the account API; binding `version_id` uses the
API-supported `latest` value. Regression tests and the protected release workflow enforce that
contract. The latest recorded active Worker is `c0a250d6-4ef8-4eff-bd27-b40246b5a5f9` (23 October
2026); run #34 also completed the exact-SHA preflight checks. A later publish still requires explicit
authorization and a fresh preflight against the then-current `production` SHA.
