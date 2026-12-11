import { requireStaff } from '../auth/staffAuth.js';
import { ApiError } from '../domain/errors.js';
import {
    createInquiryDto,
    validateInquiryId,
    validateInquiryListQuery,
    validateInquiryNoteUpdateBody,
    validateInquiryStatusUpdateBody
} from '../domain/officeInquiry.js';
import { readJsonBody } from '../http/requestBody.js';
import { generateInquiryAiSuggestion } from '../services/inquiryAiSuggestionService.js';
import { ensureInquiryDrafts } from '../services/inquiryDraftService.js';
import { createRepositories, requireMethod, requireSameOrigin } from './shared.js';

const STAFF_ROLES = Object.freeze(['reviewer', 'admin']);

/**
 * Yetkili personel için gelen soruları ve durum sayılarını listeler.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @returns {Promise<{items: Array<object>, counts: {new: number, answered: number}}>} Soru listesi ve sayımlar.
 * @throws {ApiError} Yöntem, oturum veya sorgu doğrulaması başarısızsa hata fırlatır.
 */
export async function listStaffInquiries(request, environment) {
    requireMethod(request, 'GET');
    await requireStaff(request, environment, STAFF_ROLES);
    const { searchParams } = new URL(request.url);
    const { status, limit } = validateInquiryListQuery(searchParams);
    const repositories = createRepositories(environment);
    const { officeInquiries } = repositories;
    const [rows, counts] = await Promise.all([
        officeInquiries.list({ status, limit }),
        officeInquiries.countByStatus()
    ]);
    const drafts = await ensureInquiryDrafts(repositories, environment.DB, rows);
    return {
        items: rows.map((row) => {
            const draft = drafts.get(row.id);
            return createInquiryDto(draft
                ? {
                    ...row,
                    reply_draft_kind: draft.kind,
                    reply_draft_reason: draft.reason,
                    reply_draft_text: draft.text,
                    reply_draft_phone_match: draft.phone_match,
                    reply_draft_match_source: draft.match_source,
                    reply_draft_generated_at: draft.generated_at
                }
                : row);
        }),
        counts
    };
}

/**
 * Yetkili personel için bir soru kaydının durumunu (`new` veya `answered`) günceller.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @param {string} inquiryId Soru kimliği.
 * @param {string} requestId İstek izleme kimliği.
 * @returns {Promise<{item: object}>} Güncellenmiş soru DTO'su.
 * @throws {ApiError} Köken, yetki, doğrulama veya kayıt eksikliğinde hata fırlatır.
 */
export async function updateStaffInquiry(request, environment, inquiryId, requestId) {
    requireMethod(request, 'PATCH');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const validatedId = validateInquiryId(inquiryId);
    const status = validateInquiryStatusUpdateBody(await readJsonBody(request, 4096));
    const updated = await createRepositories(environment).officeInquiries.updateStatus({
        id: validatedId,
        status,
        staffId: staff.id,
        nowIso: new Date().toISOString(),
        requestId,
        auditId: crypto.randomUUID()
    });
    if (!updated) {
        throw new ApiError(404, 'INQUIRY_NOT_FOUND', 'Soru kaydı bulunamadı.');
    }
    return { item: createInquiryDto(updated) };
}

/**
 * Yetkili personel için bir soru kaydını kalıcı olarak siler ve kişisel veri içermeyen denetim kaydı yazar.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @param {string} inquiryId Soru kimliği.
 * @param {string} requestId İstek izleme kimliği.
 * @returns {Promise<{deleted: true}>} Silme sonucu.
 * @throws {ApiError} Köken, yetki, doğrulama veya kayıt eksikliğinde hata fırlatır.
 */
export async function deleteStaffInquiry(request, environment, inquiryId, requestId) {
    requireMethod(request, 'DELETE');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const validatedId = validateInquiryId(inquiryId);
    const deleted = await createRepositories(environment).officeInquiries.deleteById({
        id: validatedId,
        staffId: staff.id,
        nowIso: new Date().toISOString(),
        requestId,
        auditId: crypto.randomUUID()
    });
    if (!deleted) {
        throw new ApiError(404, 'INQUIRY_NOT_FOUND', 'Soru kaydı bulunamadı.');
    }
    return { deleted: true };
}

/**
 * Yetkili personel için bir soru kaydının personel notunu günceller veya boş metinle siler.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @param {string} inquiryId Soru kimliği.
 * @param {string} requestId İstek izleme kimliği.
 * @returns {Promise<{item: object}>} Güncellenmiş soru DTO'su.
 * @throws {ApiError} Köken, yetki, doğrulama, kayıt eksikliği veya sürüm çakışmasında hata fırlatır.
 */
export async function updateStaffInquiryNote(request, environment, inquiryId, requestId) {
    requireMethod(request, 'PUT');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const validatedId = validateInquiryId(inquiryId);
    const { note, expectedNoteUpdatedAt } = validateInquiryNoteUpdateBody(await readJsonBody(request, 8192));
    const result = await createRepositories(environment).officeInquiries.updateNote({
        id: validatedId,
        note,
        expectedNoteUpdatedAt,
        staffId: staff.id,
        nowIso: new Date().toISOString(),
        requestId,
        auditId: crypto.randomUUID()
    });
    if (result.status === 'not_found') {
        throw new ApiError(404, 'INQUIRY_NOT_FOUND', 'Soru kaydı bulunamadı.');
    }
    if (result.status === 'conflict') {
        throw new ApiError(
            409,
            'INQUIRY_NOTE_CONFLICT',
            'Not başka bir yetkili tarafından güncellendi. Güncel not yükleniyor.'
        );
    }
    return { item: createInquiryDto(result.item) };
}

/**
 * Kuralların çözemediği bir soru için isteğe bağlı Workers AI yanıt önerisi üretir.
 * Modele yalnızca soru metni gönderilir; kişi/başvuru kaydı gönderilmez ve otomatik mesaj atılmaz.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @param {string} inquiryId Soru kimliği.
 * @returns {Promise<{suggestion: string, language: string}>} AI öneri metni ve dili.
 */
export async function suggestStaffInquiryReply(request, environment, inquiryId) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    await requireStaff(request, environment, STAFF_ROLES);
    const validatedId = validateInquiryId(inquiryId);
    const inquiry = await createRepositories(environment).officeInquiries.findById(validatedId);
    if (!inquiry) {
        throw new ApiError(404, 'INQUIRY_NOT_FOUND', 'Soru kaydı bulunamadı.');
    }
    return generateInquiryAiSuggestion(environment, {
        message: inquiry.message,
        language: inquiry.language
    });
}

/**
 * `/api/staff/inquiries`, `/api/staff/inquiries/<id>`, `/note` ve `/ai-suggestion` uçlarını yönlendirir.
 * @param {Request} request Worker isteği.
 * @param {object} environment Worker bağlamları.
 * @param {string} requestId İstek izleme kimliği.
 * @returns {Promise<object>} JSON yanıt nesnesi.
 * @throws {ApiError} Eşleşmeyen yol veya geçersiz HTTP yöntemi durumunda hata fırlatır.
 */
export async function handleStaffInquiries(request, environment, requestId) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/staff/inquiries') {
        return listStaffInquiries(request, environment);
    }
    const aiSuggestionMatch = pathname.match(/^\/api\/staff\/inquiries\/([^/]+)\/ai-suggestion$/);
    if (aiSuggestionMatch) {
        let inquiryId;
        try {
            inquiryId = decodeURIComponent(aiSuggestionMatch[1]);
        } catch {
            throw new ApiError(400, 'VALIDATION_ERROR', 'Soru kimliği geçersiz.');
        }
        if (request.method === 'POST') {
            return suggestStaffInquiryReply(request, environment, inquiryId);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Bu istek yöntemi desteklenmiyor.');
    }
    const noteMatch = pathname.match(/^\/api\/staff\/inquiries\/([^/]+)\/note$/);
    if (noteMatch) {
        let inquiryId;
        try {
            inquiryId = decodeURIComponent(noteMatch[1]);
        } catch {
            throw new ApiError(400, 'VALIDATION_ERROR', 'Soru kimliği geçersiz.');
        }
        if (request.method === 'PUT') {
            return updateStaffInquiryNote(request, environment, inquiryId, requestId);
        }
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Bu istek yöntemi desteklenmiyor.');
    }
    const match = pathname.match(/^\/api\/staff\/inquiries\/([^/]+)$/);
    if (!match) {
        throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
    }
    let inquiryId;
    try {
        inquiryId = decodeURIComponent(match[1]);
    } catch {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Soru kimliği geçersiz.');
    }
    if (request.method === 'PATCH') {
        return updateStaffInquiry(request, environment, inquiryId, requestId);
    }
    if (request.method === 'DELETE') {
        return deleteStaffInquiry(request, environment, inquiryId, requestId);
    }
    throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Bu istek yöntemi desteklenmiyor.');
}
