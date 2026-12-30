# Documentation index

## Start here

| Need | Source |
| --- | --- |
| Development and workspace rules | [AGENTS.md](../AGENTS.md), [README.md](../README.md) |
| Current production release procedure | [Manual production release](manual-production-release.md) |
| Staff workflow release preparation (2026-11-27; migrations applied, code not released) | [Yayın hazırlığı](2026-11-27-yetkili-yayin-hazirligi.md) |
| Handing work to another AI agent (Antigravity `agy`) | [Delegated AI agent task template](ai-agent-task-template.md), [GEMINI.md](../GEMINI.md) |
| Repository workspace closeout and remaining follow-ups | [Repository hygiene closeout (2026-11-06)](repo-hygiene-closeout-2026-11-06.md) |
| Release preparation history, not a runnable procedure | [Cloud CI/release preparation](deployment/cloud-ci-release.md), [cloud CI validation](deployment/cloud-ci-validation.md) |
| Application reference-number e-mail setup (Apps Script, live in production) | [Reference mail setup](reference-mail-setup.md) |
| Staff inbox reply-draft rules and optional Workers AI helper | [Staff inbox reply drafts](inquiry-reply-drafts.md) |

## Components

| Area | Edit and test | Guide/status |
| --- | --- | --- |
| Worker and web portal | [`src/`](../src/), [`test/`](../test/) | Root README and current release procedure above. |
| YKN extension | [`ykn_eklenti-main/`](../ykn_eklenti-main/), [`test/`](../test/); package with `npm run package:extension` from [`scripts/package-extension.mjs`](../scripts/package-extension.mjs). | [`2026-09-07-ykn-extension-distribution.md`](2026-09-07-ykn-extension-distribution.md) describes packaging behavior; current source and generator define the package. The generated `public/downloads/` contents are ignored outputs, not source. |
| Apps Script and spreadsheet proxy | [`apps_script.txt`](../apps_script.txt), [`src/server/services/appsScriptProxy.js`](../src/server/services/appsScriptProxy.js); see [`test/appsScriptDailySheets.test.js`](../test/appsScriptDailySheets.test.js) and [`test/applicationSpreadsheet.test.js`](../test/applicationSpreadsheet.test.js). | The root README describes the proxy contract. [`phase8g-integration-reconciliation.md`](phase8g-integration-reconciliation.md) is historical; the external Apps Script deployment identity is not verified here. |
| Scanner | [`scripts/scanner/`](../scripts/scanner/), [`test/scanner/`](../test/scanner/), plus [`test/scannerApi.test.js`](../test/scannerApi.test.js) and [`test/scannerQueue.test.js`](../test/scannerQueue.test.js). | [`phase8h-scanner-design.md`](phase8h-scanner-design.md) is design material; [`pilot-local-clamav-runbook.md`](pilot-local-clamav-runbook.md) is pilot-only, not current production setup. |
| Windows Print Agent | [`scripts/print_agent/`](../scripts/print_agent/) and its [README](../scripts/print_agent/README.md); run the documented Python unit-test command there. | [`print-agent-orientation-v7/`](print-agent-orientation-v7/) records the v7 package and tests. The root [`print-agent-windows-v7.zip`](../print-agent-windows-v7.zip) SHA matches that report, but two packaged Python files differ from current source after [PR #58](https://github.com/kagandms/uluslarasiofis/pull/58), commit `7b9b61a` raised the print-upload limit to 100 MB and added size-boundary tests; PR #58 left the existing ZIP unchanged. This is a historical deliverable, not a package proven reproducible from today's tree. The installed field-agent version remains unverified. |

## Plans, evidence, and drafts

- [Second office PC runbook (Turkish, for 2026-12-29)](ikinci-ofis-bilgisayari-kurulumu.md) — reading first, scanner installed but off; order of steps, prompts for the AI agent on that PC, undo.
- [Office PC setup runbook (2026-12-07)](office-pc-migration-runbook-2026-12-07.md) — scanner and Print Agent v7 installed from scratch on a new office PC with rotated machine secrets; applied, print-tested and reboot-tested on 2026-12-07.
- [Project assessment and to-do list (2026-12-08)](plans/2026-12-08-proje-degerlendirmesi-yapilacaklar.md) — prioritized read-only review findings (urgent: GöçNet registration-number pattern fixed to 2026); not implemented unless marked.
- [Missing-document WhatsApp message and application speed-up plan (2026-12-08)](plans/2026-12-08-eksik-evrak-whatsapp-ve-basvuru-hizlandirma-plani.md) — approved, unimplemented plan against `ce10e24`: staff WhatsApp missing-document message with Göç-send block and reminders, 4-step application wizard, bulk drag-and-drop with document type recognition. Every part is demonstrated locally before release.
- [Application prefill from the residence form (2026-12-27)](plans/2026-12-27-formdan-otomatik-doldurma-plani.md) — phase 1 and photo reading implemented and tried locally on `agent/form-ile-doldurma`, not merged or released; [local trial checklist](plans/2026-12-27-formdan-doldurma-yerel-deneme-listesi.md). Synthetic sample forms: `node scripts/create-sample-residence-forms.mjs`.
- [Local OCR on the office PC (2026-12-24)](office-local-ocr.md) — optional, off by default; setup, release order and how to turn it off.
- [Instant reading on the office PC](office-ocr-link.md) — `/api/ocr` answered by the office PC, the portal's only reader; live since 2026-12-25.
- [Office PC panel](office-panel.md) — one window for scanning, printing and local OCR status and restart; not installed yet.
- [Managing the office PCs from the staff screen](bilgisayar-yonetimi.md) — start and stop scanning, reading and printing with the management PIN; not released yet (2026-12-29).
- [Cloudflare Containers scanner plan (2026-12-07)](cloudflare-container-scanner-plan-2026-12-07.md) — deferred, unimplemented plan to remove the office PC dependency.
- [Staff daily workflow plan (2026-11-27)](plans/2026-11-27-yetkili-gunluk-is-akisi-plani.md) — status wording, re-requesting files that fail the security scan, inquiry notes, more forgiving Topi document-print requests, timesheet Excel export and YÖKSİS Excel status sync. Planned against `097020c`; implemented and validated locally on branch `claude/portal-update-features-plan-7a67da`, not merged to `production`, migrations 0048/0049 applied to production on 2026-11-27, code not released.
- [Topi staff assistant, YKN automatic chain and YÖKSİS Excel import plan (2026-11-23)](2026-11-23-topi-yetkili-ykn-otomasyon-excel-plani.md) — implemented on task branches and merged into the local test branch `test/combined-2026-11-23` (not merged to `production`, not released); sections 13–15 record extra owner requests, decisions (self-hosted MediaPipe face detection, re-request on approved documents) and the current state. Phase 5 (chat log) and section 12 stage 0 are in progress on their own task branches. YKN chain trial waits for YÖKSİS access.
- [Topi public chatbot evaluation evidence (2026-11-23)](2026-11-23-chatbot-eval-evidence.md) records the real Workers AI gate run (two rounds) for the public chatbot; historical evidence, not a release approval.
- [Home page question form and AI chatbot plan (2026-11-18)](2026-11-18-home-question-form-and-chatbot-plan.md) is an unimplemented, unvalidated plan against `fdcb930`; re-verify it before executing.
- [Cloudflare usage card](cloudflare-usage-card.md) documents the staff home usage card, its limits and credentials.
- [`superpowers/plans/`](superpowers/plans/) and [`superpowers/specs/`](superpowers/specs/) contain scoped plans/specifications; their presence does not mean implementation or external activation occurred.
- Dated root documents, [`notes/`](notes/), and [`audits/`](audits/) are historical or point-in-time analysis. Check their stated date, source SHA and validation status against current code before treating a claim as current. [`notes/2026-11-05-application-document-requirements-draft.md`](notes/2026-11-05-application-document-requirements-draft.md) is explicitly a draft.
- [`evidence/`](evidence/), [`validation/`](validation/), and the dated `*-evidence/` directories retain test, release, and operational records. They prove only the checks and versions recorded in each artifact; they do not establish current live state.
- [`production-v7-readiness/`](production-v7-readiness/), [`production-go-live-v7/`](production-go-live-v7/), and [`production-only-evidence/`](production-only-evidence/) describe past readiness, release, or recovery states, not the current Worker version.
- [`deployment/`](deployment/) contains both historical records and release material; use [Manual production release](manual-production-release.md) for the current procedure.

## Packages and prototype outputs

| Area | Where to edit | How it is produced | Why it remains / status |
| --- | --- | --- | --- |
| Print Agent v7 | [`scripts/print_agent/`](../scripts/print_agent/) | The v7 ZIP is documented in [`print-agent-orientation-v7/report.md`](print-agent-orientation-v7/report.md) and its [package manifest](print-agent-orientation-v7/package-manifest.json); no current reproducible packager was identified. | Versioned historical handoff with a recorded hash. Its package source snapshot differs from today's two Python files; inspect source and package provenance before redistributing. |
| YKN download | [`ykn_eklenti-main/`](../ykn_eklenti-main/) | `npm run package:extension` generates versioned ZIP, latest ZIP, and metadata under `public/downloads/`. | Generated delivery files are ignored; edit extension source, not generated downloads. |
| Student print guide | [`scripts/create-student-print-guide.mjs`](../scripts/create-student-print-guide.mjs), [`scripts/lib/student-print-guide.mjs`](../scripts/lib/student-print-guide.mjs), and [`scripts/templates/student-print-guide.html`](../scripts/templates/student-print-guide.html) | `node scripts/create-student-print-guide.mjs`; [`docs/student-print-guide-evidence/README.md`](student-print-guide-evidence/README.md) records validation and reproduction. | Tracked `output/pdf/student-print-guide-a4.*` files are office deliverables and validation artifacts, not scratch build output. Regeneration overwrites them; use `PRINT_GUIDE_OUTPUT` for a separate destination. |
| `test-homepage/` | [`test-homepage/`](../test-homepage/) | Local prototype files; no production build or automated test reference was found. | [`navigation-design.md`](../test-homepage/navigation-design.md) describes the prototype scope. Its current product status is unverified; it is not the production portal source. |

Temporary logs, screenshots, and build outputs are not retained by default. Keep durable fixtures, evidence, or delivery files only with their purpose, producing source/version, and reproduction method recorded. Do not infer that an old package or evidence folder is current because of its name or date.
