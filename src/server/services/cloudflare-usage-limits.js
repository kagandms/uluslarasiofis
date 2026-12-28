// Workers Paid ($5/month) plan limits shown on the staff usage card. Re-verify before changing any value.
export const LIMITS_VERIFIED_ON = '2026-11-18';

const WORKERS_LIMITS_URL = 'https://developers.cloudflare.com/workers/platform/limits/';
const D1_LIMITS_URL = 'https://developers.cloudflare.com/d1/platform/limits/';
const D1_PRICING_URL = 'https://developers.cloudflare.com/d1/platform/pricing/';
const EMAIL_PRICING_URL = 'https://developers.cloudflare.com/email-service/platform/pricing/';
const R2_PRICING_URL = 'https://developers.cloudflare.com/r2/pricing/';

/** Metrics in the order the card displays them. */
export const USAGE_METRICS = Object.freeze([
    { key: 'workers_requests', label: 'Workers istekleri', period: 'month', limit: 10_000_000, unit: 'count', sourceUrl: WORKERS_LIMITS_URL,
        note: 'Statik varlık isteklerinin sayılıp sayılmadığı dokümanda hâlâ belirtilmemiştir.' },
    { key: 'd1_rows_read', label: 'D1 okunan satır', period: 'month', limit: 25_000_000_000, unit: 'count', sourceUrl: D1_PRICING_URL },
    { key: 'd1_rows_written', label: 'D1 yazılan satır', period: 'month', limit: 50_000_000, unit: 'count', sourceUrl: D1_PRICING_URL },
    { key: 'd1_largest_db_bytes', label: 'D1 en büyük veritabanı', period: 'now', limit: 10_737_418_240, unit: 'bytes', sourceUrl: D1_LIMITS_URL },
    { key: 'd1_total_bytes', label: 'D1 toplam depolama', period: 'now', limit: 1_099_511_627_776, unit: 'bytes', sourceUrl: D1_LIMITS_URL },
    { key: 'r2_class_a', label: 'R2 yazma/listeleme (A)', period: 'month', limit: 1_000_000, unit: 'count', sourceUrl: R2_PRICING_URL },
    { key: 'r2_class_b', label: 'R2 okuma (B)', period: 'month', limit: 10_000_000, unit: 'count', sourceUrl: R2_PRICING_URL },
    { key: 'r2_storage_bytes', label: 'R2 depolama', period: 'now', limit: 10_737_418_240, unit: 'bytes', sourceUrl: R2_PRICING_URL },
    { key: 'emails_sent', label: 'Gönderilen e-posta', period: 'billing', limit: 3_000, unit: 'count', sourceUrl: EMAIL_PRICING_URL,
        note: 'Hak hesap başınadır ve fatura dönemine göre yenilenir. 2026-12-28\'de doğrulandı.' }
].map((metric) => Object.freeze(metric)));

// Operation names from the R2 pricing page (verified 2026-11-08); analytics actionType values are assumed to match.
export const R2_CLASS_A_ACTIONS = Object.freeze([
    'ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload',
    'CreateMultipartUpload', 'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart',
    'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors', 'PutBucketLifecycleConfiguration'
]);
export const R2_CLASS_B_ACTIONS = Object.freeze([
    'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation',
    'GetBucketCors', 'GetBucketLifecycleConfiguration'
]);

/** Price after the included mails; a started thousand is counted as full because the page does not describe rounding. */
export const EMAIL_EXTRA_PRICE = Object.freeze({ blockSize: 1_000, blockPriceUsd: 0.35 });
// Mails refused at the API boundary, also because of the suppression list, are free. The docs name these states only by
// their dashboard label; every other state, a bounce included, counts.
export const UNBILLED_EMAIL_STATUSES = Object.freeze(['rejected', 'suppressed', 'failed']);
