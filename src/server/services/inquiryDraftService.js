import { parseApplicationReference } from '../../shared/applicationReference.js';
import { extractInquiryIdentifiers } from '../../shared/inquiryIdentifiers.js';
import {
    hasEmptyInquiryDraftBody,
    pickManualInquiryFallbackText,
    replaceInquiryDraftBody
} from '../../shared/inquiryManualFallback.js';
import { searchTokens } from '../../shared/searchFold.js';
import { detectInquiryMessageLanguage } from '../domain/inquiryLanguage.js';
import { buildInquiryReplyDraft } from '../domain/inquiryReplyDraft.js';
import { classifyInquiryTopic } from '../domain/inquiryTopics.js';
import { readPublicTrackingByReference } from '../routes/applicationTrackingRoutes.js';

// Bu süreden eski taslaklar, başvuru durumu değişmiş olabileceğinden yeniden hazırlanır.
export const INQUIRY_DRAFT_MAX_AGE_MS = 30 * 60 * 1000;
// Tek liste isteğinde hazırlanacak en çok taslak sayısı (D1 okuma maliyetini sınırlar).
export const INQUIRY_DRAFT_BATCH_LIMIT = 12;
// Tek liste isteğinde boş kalan (manual) taslaklar için otomatik Topi (AI) çağrı üst sınırı.
export const INQUIRY_AUTO_AI_BATCH_LIMIT = 4;

function digitsOnly(value) {
    return String(value ?? '').replace(/\D/gu, '');
}

/**
 * Soru telefonu ile başvurudaki telefonu son 10 haneye göre karşılaştırır.
 * @param {string|null} inquiryPhone Soru formundaki telefon.
 * @param {string|null} applicationPhone Başvuruda kayıtlı telefon.
 * @returns {'match'|'mismatch'|'unknown'} Karşılaştırma sonucu.
 */
export function comparePhones(inquiryPhone, applicationPhone) {
    const a = digitsOnly(inquiryPhone).slice(-10);
    const b = digitsOnly(applicationPhone).slice(-10);
    if (a.length < 7 || b.length < 7) return 'unknown';
    return a === b ? 'match' : 'mismatch';
}

// ITU-YY-XXXXXXX online başvuruda da elden teslimde de kullanılır; online kaydı olmayan kod aday sayılmaz ki
// mesajdaki öğrenci/pasaport numarasıyla fiziksel kayıt yine bulunabilsin.
async function dropInPersonReferences(repositories, identifiers) {
    const referenceNumbers = [];
    for (const reference of identifiers.referenceNumbers) {
        const isDated = parseApplicationReference(reference)?.kind === 'dated';
        if (!isDated || await repositories.applications.findByReferenceNumber(reference)) referenceNumbers.push(reference);
    }
    return { ...identifiers, referenceNumbers };
}

async function collectReferenceCandidates(repositories, identifiers) {
    const references = new Set(identifiers.referenceNumbers);
    for (const studentNumber of identifiers.studentNumbers) {
        // Trackable lookup includes migration_approved (closed for new-term entitlement, but still answerable),
        // preferring an open application over an approved one.
        const application = await repositories.applications.findTrackableByStudentNumber(studentNumber);
        if (application?.reference_number) references.add(String(application.reference_number).toUpperCase());
    }
    for (const passportNumber of identifiers.passportNumbers) {
        const found = await repositories.applications.findTrackableReferenceNumbersByPassport(passportNumber);
        for (const reference of found) references.add(String(reference).toUpperCase());
    }
    return [...references];
}

function describeSource(identifiers) {
    if (identifiers.referenceNumbers.length > 0) return 'reference';
    if (identifiers.studentNumbers.length > 0) return 'student_number';
    return 'passport';
}

async function readStoredPhone(repositories, referenceNumber) {
    if (!referenceNumber) return null;
    return repositories.applications.findStudentPhoneByReferenceNumber(referenceNumber);
}

// Mesajdaki numaralarla eşleştirme: online başvuru, gönderilmemiş taslak, fiziksel kayıt sırasıyla denenir.
async function resolveByIdentifiers(repositories, database, inquiry, extracted) {
    const identifiers = await dropInPersonReferences(repositories, extracted);
    const candidates = await collectReferenceCandidates(repositories, identifiers);
    const source = describeSource(identifiers);
    if (candidates.length > 1) return { match: { ambiguous: true }, applicationId: null, phoneMatch: 'unknown', source };
    if (candidates.length === 1) {
        const tracking = await readPublicTrackingByReference(repositories, candidates[0], database);
        const stored = await repositories.applications.findByReferenceNumber(candidates[0]);
        if (tracking.found) {
            return {
                match: tracking,
                applicationId: stored?.id ?? null,
                phoneMatch: comparePhones(inquiry.phone, stored?.student_phone),
                source
            };
        }
        // Takip ekranı taslakları göstermez; gönderilmemiş taslak ayrı belirlenir.
        if (stored?.status === 'draft') {
            return {
                match: { found: true, application: { status: 'draft' } },
                applicationId: stored.id,
                phoneMatch: comparePhones(inquiry.phone, stored.student_phone),
                source
            };
        }
        // Kod hiçbir kayıtla eşleşmedi: yanlış yazılmış olabilir; telefon ve ad ile aramaya geçilir.
        return null;
    }
    for (const studentNumber of identifiers.studentNumbers) {
        // findActiveByStudentNumber no longer returns migration_approved; only an unsent draft is handled here,
        // and approved applications were already matched through the trackable lookup above.
        const active = await repositories.applications.findActiveByStudentNumber(studentNumber);
        if (active?.status === 'draft') {
            return {
                match: { found: true, application: { status: 'draft' } },
                applicationId: active.id,
                phoneMatch: comparePhones(inquiry.phone, active.student_phone),
                source: 'student_number'
            };
        }
    }
    const physical = await repositories.inquiryPersonLookup.findPhysicalByIdentifiers(identifiers);
    if (physical.length > 1) return { match: { ambiguous: true }, applicationId: null, phoneMatch: 'unknown', source: 'student_number' };
    if (physical.length === 1) {
        return {
            match: { found: true, application: { status: physical[0].status, updated_at: physical[0].updated_at ?? null } },
            applicationId: null,
            phoneMatch: 'unknown',
            source: identifiers.studentNumbers.length > 0 ? 'student_number' : 'passport'
        };
    }
    return null;
}

function withinOneEdit(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
    const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
    return shorter.slice(i) === longer.slice(i + 1);
}

// Kısa olan adın tüm sözcükleri (en çok 1 harf farkla) uzun olan adda varsa iki ad aynı kişiye aittir.
function namesMatch(tokensA, tokensB) {
    if (tokensA.length === 0 || tokensB.length === 0) return false;
    const [shorter, longer] = tokensA.length <= tokensB.length ? [tokensA, tokensB] : [tokensB, tokensA];
    return shorter.every((token) => longer.some((other) => withinOneEdit(token, other)));
}

function nameTokensOf(record) {
    return searchTokens(`${record?.first_name ?? ''} ${record?.last_name ?? ''}`);
}

// Aynı telefonda birden çok kayıt varsa önce ada göre daraltılır; aynı kişinin taslak + tek gönderilmiş kaydı gönderilmiş olana indirilir.
function pickPhoneCandidate(byPhone, inquiry) {
    if (byPhone.length === 1) return byPhone[0];
    const inquiryTokens = nameTokensOf(inquiry);
    const narrowed = byPhone.filter((row) => namesMatch(inquiryTokens, nameTokensOf(row)));
    const pool = narrowed.length > 0 ? narrowed : byPhone;
    if (pool.length === 1) return pool[0];
    const firstTokens = nameTokensOf(pool[0]);
    const sameName = pool.every((row) => namesMatch(firstTokens, nameTokensOf(row)));
    const nonDraft = pool.filter((row) => row.status !== 'draft');
    return sameName && nonDraft.length === 1 ? nonDraft[0] : null;
}

// Numara bulunamadıysa telefon, sonra ad-soyad ile aranır. Yalnızca tek kişiye eşleşirse kullanılır.
async function resolveByPerson(repositories, inquiry) {
    const lookup = repositories.inquiryPersonLookup;
    const byPhone = await lookup.findByPhone(inquiry.phone);
    if (byPhone.length > 0) {
        const picked = pickPhoneCandidate(byPhone, inquiry);
        if (!picked) return { match: { ambiguous: true }, applicationId: null, phoneMatch: 'match', source: 'phone' };
        return {
            match: { found: true, application: { status: picked.status, updated_at: picked.updated_at ?? null } },
            applicationId: picked.id,
            phoneMatch: 'match',
            source: 'phone'
        };
    }
    const byName = await lookup.findByName(inquiry.first_name, inquiry.last_name);
    if (byName.length > 1) return { match: { ambiguous: true }, applicationId: null, phoneMatch: 'unknown', source: 'name' };
    if (byName.length === 1) {
        const candidate = byName[0];
        const storedPhone = candidate.source === 'online' ? await readStoredPhone(repositories, candidate.reference_number) : null;
        return {
            match: { found: true, application: { status: candidate.status, updated_at: candidate.updated_at ?? null } },
            applicationId: candidate.source === 'online' ? candidate.id : null,
            phoneMatch: comparePhones(inquiry.phone, storedPhone),
            source: 'name'
        };
    }
    return null;
}

/**
 * Bir soru için önce kurallara dayalı yanıt taslağı hazırlar ve kaydeder.
 * Kural motoru gövde üretemezse (`manual`) isteğe bağlı Topi (AI) önerisini dener;
 * AI yanıt vermezse veya kapalıysa 5 dilli güvenli yedek metni doğrudan taslağa yerleştirir.
 * Sıra: mesajdaki numaralar, telefon, ad-soyad. Hiçbiri bulunamazsa numara isteyen taslak çıkar.
 * @param {object} repositories `createRepositories` çıktısı.
 * @param {D1Database} database D1 bağlamı.
 * @param {{id: string, message: string, language: string, phone: string, first_name?: string, last_name?: string}} inquiry Soru satırı.
 * @param {{suggestAi?: ((input: {message: string, language: string, applicationId: string|null, matchSource: string|null}) => Promise<string|null|undefined>)|null}} [options] İsteğe bağlı AI öneri sağlayıcısı.
 * @returns {Promise<{kind: string, reason: string, text: string, application_id: string|null, phone_match: string, match_source: string|null, generated_at: string}>} Kaydedilen taslak.
 */
export async function prepareInquiryDraft(repositories, database, inquiry, options = {}) {
    const identifiers = extractInquiryIdentifiers(inquiry.message);
    const topic = classifyInquiryTopic(inquiry.message);
    const language = detectInquiryMessageLanguage(inquiry.message, inquiry.language);
    const resolved = (await resolveByIdentifiers(repositories, database, inquiry, identifiers))
        ?? (await resolveByPerson(repositories, inquiry))
        ?? { match: { found: false }, applicationId: null, phoneMatch: 'unknown', source: null };
    const draft = buildInquiryReplyDraft({
        language,
        message: inquiry.message,
        topic,
        identifiers,
        match: resolved.match
    });
    let draftText = draft.text;
    if (draft.kind === 'manual' && hasEmptyInquiryDraftBody(draftText)) {
        let suggestedBody = null;
        if (typeof options.suggestAi === 'function') {
            try {
                const candidate = await options.suggestAi({
                    message: inquiry.message,
                    language,
                    applicationId: resolved.applicationId,
                    matchSource: resolved.source
                });
                if (typeof candidate === 'string' && candidate.trim()) {
                    suggestedBody = candidate.trim();
                }
            } catch {
                // Otomatik AI önerisi alınamazsa güvenli 5 dilli sabit metne düşülür.
            }
        }
        const body = suggestedBody ?? pickManualInquiryFallbackText(language);
        draftText = replaceInquiryDraftBody(draftText, body);
    }
    const nowIso = new Date().toISOString();
    await repositories.officeInquiries.saveReplyDraft({
        id: inquiry.id,
        kind: draft.kind,
        reason: draft.reason,
        text: draftText,
        applicationId: resolved.applicationId,
        phoneMatch: resolved.phoneMatch,
        matchSource: resolved.source,
        nowIso
    });
    return {
        kind: draft.kind,
        reason: draft.reason,
        text: draftText,
        application_id: resolved.applicationId ?? null,
        phone_match: resolved.phoneMatch,
        match_source: resolved.source,
        generated_at: nowIso
    };
}

/**
 * Taslağı olmayan, bayatlamış veya gövdesi boş kalmış `manual` `new` sorular için sınırlı sayıda taslak hazırlar.
 * @param {object} repositories `createRepositories` çıktısı.
 * @param {D1Database} database D1 bağlamı.
 * @param {Array<object>} rows Soru satırları (liste çıktısı).
 * @param {number} [nowMs] Geçerli zaman (ms).
 * @param {{suggestAi?: ((input: {message: string, language: string, applicationId: string|null, matchSource: string|null}) => Promise<string|null|undefined>)|null}} [options] İsteğe bağlı AI öneri sağlayıcısı.
 * @returns {Promise<Map<string, object>>} Soru kimliğine göre yeni hazırlanan taslaklar.
 */
export async function ensureInquiryDrafts(repositories, database, rows, nowMs = Date.now(), options = {}) {
    const prepared = new Map();
    const baseSuggestAi = typeof options.suggestAi === 'function' ? options.suggestAi : null;
    let autoAiAttempts = 0;
    const boundedSuggestAi = baseSuggestAi
        ? async (payload) => {
            if (autoAiAttempts >= INQUIRY_AUTO_AI_BATCH_LIMIT) return null;
            autoAiAttempts += 1;
            return baseSuggestAi(payload);
        }
        : null;

    for (const row of rows) {
        if (prepared.size >= INQUIRY_DRAFT_BATCH_LIMIT) break;
        if (row.status !== 'new') continue;
        const generatedMs = row.reply_draft_generated_at ? Date.parse(row.reply_draft_generated_at) : NaN;
        const isFresh = Number.isFinite(generatedMs) && nowMs - generatedMs < INQUIRY_DRAFT_MAX_AGE_MS;
        const isEmptyManual = row.reply_draft_kind === 'manual' && hasEmptyInquiryDraftBody(row.reply_draft_text);
        if (isFresh && !isEmptyManual) continue;
        try {
            prepared.set(
                row.id,
                await prepareInquiryDraft(repositories, database, row, { suggestAi: boundedSuggestAi })
            );
        } catch {
            // Taslak hazırlanamazsa liste yine açılır; soru elle yanıtlanır.
        }
    }
    return prepared;
}
