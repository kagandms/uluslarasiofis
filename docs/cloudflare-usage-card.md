# Cloudflare usage card

The staff home (`yetkili/`) shows a small card at the top left. Opening it requests `GET /api/staff/admin/usage` (staff session required) and draws one bar per metric. Nothing is requested while the card is closed. The open/closed preference is kept in `localStorage` (`cloudflare-usage-card-open`).

## Metrics and limits (verified 2026-11-18)

| Metric | Period | Workers Paid limit | Source |
|---|---|---|---|
| Workers requests | month | 10,000,000 | https://developers.cloudflare.com/workers/platform/limits/ |
| D1 rows read | month | 25,000,000,000 | https://developers.cloudflare.com/d1/platform/pricing/ |
| D1 rows written | month | 50,000,000 | https://developers.cloudflare.com/d1/platform/pricing/ |
| D1 largest database | now | 10 GB | https://developers.cloudflare.com/d1/platform/limits/ |
| D1 total storage | now | 1 TB | https://developers.cloudflare.com/d1/platform/limits/ |
| R2 Class A operations | month | 1,000,000 | https://developers.cloudflare.com/r2/pricing/ |
| R2 Class B operations | month | 10,000,000 | https://developers.cloudflare.com/r2/pricing/ |
| R2 storage | now | 10 GB | https://developers.cloudflare.com/r2/pricing/ |
| E-mails sent | billing period | 3,000 included, then $0.35 per 1,000 | https://developers.cloudflare.com/email-service/platform/pricing/ (read 2026-12-28) |

Constants live in `src/server/services/cloudflare-usage-limits.js`. Daily limits reset at 00:00 UTC (03:00 in Türkiye); R2 operations are counted from the first of the month.

## Behaviour

- `src/server/services/cloudflare-usage-metrics.js` queries the Cloudflare GraphQL Analytics API (six separate dataset queries). A failing dataset marks only its metrics `unavailable`; the card shows "alınamıyor", never zero.
- The result is cached at the Worker edge for five minutes per UTC date. The Cloudflare numbers never touch D1; only the two portal numbers of the mail rows are read from it (see below).
- Values above 100% keep the real percentage while the bar is clamped. Warning colour from 70%, danger from 90%.
- Analytics can lag; the card is an operational indicator, not a real-time guarantee. Without the token every row shows "alınamıyor".

## E-mail rows

The card only informs. Nothing stops or delays a mail because of these numbers.

- Dataset `emailSendingAdaptiveGroups`, whole account, grouped by `status`, `isLastEvent` and `isVerifiedRecipient`. No address and no subject is requested. Source: https://developers.cloudflare.com/email-service/observability/metrics-analytics/ (read 2026-12-28; data is kept for 31 days).
- Counted like the price page describes it: accepted mails and bounces, once each (`isLastEvent = 1`). Not counted: mails to verified destination addresses, and mails refused at the API or by the suppression list.
- The free amount renews with the **billing period**. Set the Worker variable `CLOUDFLARE_BILLING_DAY` (`1`–`31`, the renewal day shown under **Manage Account > Billing** in Cloudflare) and write the same value under `env.production.vars` in `wrangler.jsonc`, following the configuration-change path of the release guide. Until then the calendar month is shown with "fatura günü ayarlanmadı". Periods are UTC days; in a shorter month the period starts on its last day.
- The extra price is an estimate: a started thousand counts as full, tax is not included.
- **The number can differ from the invoice.** Cloudflare says its GraphQL analytics should not be used as a measure for billing (https://developers.cloudflare.com/analytics/graphql-api/). "Adaptive" datasets can be sampled when there are many records; Cloudflare says small amounts are not sampled. The invoice is the only exact number.
- "Sırada bekleyen" (waiting Migration Authority mails) and "Gmail yedeği" (last 24 hours, limit 100) come from the portal's own tables, not from Cloudflare.

## Credentials

Reuses the Worker secret `D1_ANALYTICS_API_TOKEN` (Account Analytics:Read) and `D1_ANALYTICS_ACCOUNT_ID`; see [the runtime secret baseline](deployment/runtime-secret-baseline.md). If the token cannot read some datasets, those rows show "alınamıyor"; create a token with only Account Analytics:Read and store it under the same secret name.

## Unverified assumptions (check on staging before relying on them)

- Field names `rowsRead`/`rowsWritten` under `sum`, and the D1 storage dataset (`d1StorageAdaptiveGroups`, `max { databaseSizeBytes }`, `date` filter) are not shown with examples in the Cloudflare docs.
- R2 `actionType` values are assumed to equal the operation names on the R2 pricing page.
- E-mail: whether `D1_ANALYTICS_API_TOKEN` can read `emailSendingAdaptiveGroups` (the docs ask for Analytics Read). If not, the row shows "alınamadı".
- E-mail: the docs name the values of `status` only in part (`delivered`, `deliveryFailed`, `spamRejection`). The values for refused mails are assumed to be `rejected`, `suppressed` or `failed`; an unknown value is counted. `isLastEvent` is assumed to mark one event per mail.
- The Workers docs do not state whether static asset requests count toward the 100,000/day figure.
