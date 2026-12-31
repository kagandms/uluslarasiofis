# Staff Inbox Reply Draft Rules

> Status: Live in production since 2026-12-11 (PR #100, migration `0052_office_inquiry_reply_drafts.sql`).

## Purpose

When students submit questions through the home-page "Sorunuz mu var?" form, the staff inbox pre-builds a deterministic WhatsApp reply draft so office staff can review and send consistent answers in five languages (`tr`, `en`, `ru`, `tk`, `ar`) without copying boilerplate manually.

## Pipeline & Ownership

1. **Language detection (`src/server/domain/inquiryLanguage.js`):** Detects the language actually written in the inquiry message (instead of blindly trusting the form UI locale) so replies match the student's written language.
2. **Identifier extraction (`src/server/domain/inquiryIdentifiers.js`):** Extracts ITU reference numbers, student numbers, and passport numbers from the inquiry text.
3. **Person/application lookup (`src/server/repositories/d1/inquiryPersonLookupRepository.js`):** Matches at most one online/physical application record. Ambiguous matches fall back to `manual`.
4. **Topic classification (`src/server/domain/inquiryTopics.js`):** Deterministic keyword/pattern classifier for common office topics (`immigration_missing_sms`, `police_document`, `type_correction`, `duration_correction`, `payment`, `upload_problem`, `cancel_request`, `result_time`, `other`).
5. **Draft builder (`src/server/domain/inquiryReplyDraft.js` & `src/server/domain/inquiryReplyTexts.js`):**
   - Produces one of three draft kinds:
     - `ready`: Topic and/or matched application status map cleanly to an office-approved reply body.
     - `partial`: Missing/unmatched identifier, or `other` topic where only generic status information could be filled.
     - `manual`: Ambiguous match, `duration_correction`, or terminal/special application status requiring staff judgment.
   - `migrationWithDate` formats the matched record's `updated_at` in `Europe/Istanbul` (`DD.MM.YYYY`) when the message asks for the forwarding date.
6. **Workers AI suggestion & automatic fill for empty `manual` drafts (`src/server/services/inquiryAiSuggestionService.js`, `src/server/services/inquiryDraftService.js`, `src/shared/inquiryManualFallback.js`):**
   - Rules always run first. Only the question text, detected language, and (when a single record matched) allowlisted PII-free status facts are sent to Workers AI (`AI` binding) — never names, contacts, or identifiers.
   - When rules return `manual` (no deterministic reply body), `ensureInquiryDrafts` automatically requests a Topi (AI) suggestion (capped per list batch with a short timeout) and places it directly into the draft body, saving it in D1. If Workers AI is unavailable, times out, or returns empty, a safe 5-language fallback body (`MANUAL_INQUIRY_FALLBACK_TEXTS`) is inserted instead so the draft is never left blank.
   - Endpoint: `POST /api/staff/inquiries/:id/ai-suggestion` (staff-authenticated, `manual` and `partial` drafts). On unmodified `manual` drafts, clicking "Yeni Topi önerisi al" replaces the draft body directly; if staff already edited the draft (or on `partial` drafts), the suggestion is rendered in the secondary block with a "Taslağa ekle" button so manual edits are never overwritten. Never auto-sent.

## Verification

- Unit & API tests: `test/staffInquiryApi.test.js`, `test/staffInquiriesUi.test.js` (covered by `npm test`).
