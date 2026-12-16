import { handlePhysicalReceiptRoute } from './physical-receipt-routes.js';
import { savePhysicalRegistration } from './physical-registration-routes.js';
import { ApiError } from '../domain/errors.js';
import { requirePhysicalStaff } from './physical-access-routes.js';
import { readJsonBody } from '../http/requestBody.js';
import { requireMethod, requireSameOrigin } from './shared.js';
import { createPhysicalIntakeRepository } from '../repositories/d1/physical-intake-repository.js';
import { normalizePhysicalStudentNumber, listPhysicalTransitions,
    requirePhysicalVersion, requirePhysicalRejectionReason, readAcademicTermFilter, isTermEntitlementConflict, createTermEntitlementUsedError, PHYSICAL_STATUS_FILTERS } from '../domain/physical-intake-policy.js';
import { savePhysicalPdf, openPhysicalPdf, removePhysicalPdf } from './physical-pdf-routes.js';
import { purgePhysicalIntakeById } from '../services/physicalIntakePurge.js';

function requireKeys(body, allowed) {
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new ApiError(400, 'VALIDATION_ERROR', 'İstek alanlarını kontrol edin.');
}

async function readDetail(repository, id) {
    const intake = await repository.find(id);
    if (!intake) throw new ApiError(404, 'PHYSICAL_NOT_FOUND', 'Fiziksel teslim kaydı bulunamadı.');
    const [filesResult, receipts, hasOpenMissingDocuments] = await Promise.all([
        repository.files(id),
        repository.receipts(id),
        repository.hasOpenMissingCase(id)
    ]);
    const files = filesResult.results;
    const currentPdf = files.find(file => file.id === intake.current_pdf_id) || null;
    return {
        intake,
        files,
        receipts: receipts.results,
        current_pdf: currentPdf,
        allowed_transitions: listPhysicalTransitions(intake, { hasOpenMissingDocuments })
    };
}

function readQuery(body) {
    requireKeys(body, ['q', 'status', 'page', 'page_size', 'from_date', 'to_date', 'has_note', 'reminder', 'academic_term']);
    const academicTerm = readAcademicTermFilter(body.academic_term);
    const q = body.q ?? '';
    const status = body.status ?? 'all';
    const hasNote = body.has_note === undefined ? 'all' : body.has_note;
    if (typeof hasNote !== 'string' || !['all', 'yes', 'no'].includes(hasNote)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Not filtresini kontrol edip tekrar deneyin.');
    }
    const reminder = body.reminder === undefined ? 'all' : body.reminder;
    if (typeof reminder !== 'string' || !['all', 'due'].includes(reminder)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Hatırlatma filtresini kontrol edip tekrar deneyin.');
    }
    const page = body.page ?? 1;
    const pageSize = body.page_size ?? 25;
    const fromDate = readOptionalDate(body.from_date, 'Başlangıç tarihi');
    const toDate = readOptionalDate(body.to_date, 'Bitiş tarihi');
    if (typeof q !== 'string' || q.length > 120 || typeof status !== 'string'
        || status === 'deleted' || !Object.hasOwn(PHYSICAL_STATUS_FILTERS, status)
        || !Number.isSafeInteger(page) || page < 1 || page > 100_000
        || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100
        || (fromDate && toDate && fromDate > toDate)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Arama ve sayfalama alanlarını kontrol edin.');
    }
    const nowMs = Date.now();
    return {
        q: q.trim(), statuses: PHYSICAL_STATUS_FILTERS[status],
        migrationMissingDocuments: status === 'migration_missing_documents',
        hasNote: hasNote === 'all' ? null : hasNote,
        reminder,
        academicTerm,
        nowMs,
        fromDate, toDate, page, pageSize
    };
}

/** Maps GET query-string parameters onto the JSON body shape that `readQuery` validates. */
function readQueryString(searchParams) {
    const body = {};
    for (const [key, value] of searchParams) {
        if (Object.hasOwn(body, key)) throw new ApiError(400, 'VALIDATION_ERROR', 'İstek alanlarını kontrol edin.');
        body[key] = key === 'page' || key === 'page_size' ? (/^\d{1,9}$/.test(value) ? Number(value) : NaN) : value;
    }
    return body;
}

function readOptionalDate(value, label) {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
        || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
        throw new ApiError(400, 'VALIDATION_ERROR', `${label} geçerli bir tarih olmalıdır.`);
    }
    return value;
}

function translateWriteError(error) {
    console.error('Physical intake write failed.', { errorName: error.name });
    if (isTermEntitlementConflict(error)) return createTermEntitlementUsedError();
    if (/UNIQUE constraint|physical_active_passport_conflict/.test(String(error.message))) return new ApiError(409, 'PHYSICAL_ALREADY_EXISTS', 'Bu öğrenci için aktif fiziksel teslim kaydı var. Mevcut kaydı açın.');
    return error;
}

async function lookupReceipt(request, context) {
    requireMethod(request, 'POST');
    const body = await readJsonBody(request);
    requireKeys(body, ['student_number', 'application_type']);
    if (!['initial', 'renewal', 'transition'].includes(body.application_type)) throw new ApiError(400, 'VALIDATION_ERROR', 'Başvuru türünü seçin.');
    const studentNumber = normalizePhysicalStudentNumber(body.student_number);
    const application = await context.repository.lookup(studentNumber, body.application_type);
    return { student_number: studentNumber, application };
}

async function updateReceiptStatus(request, context) {
    requireMethod(request, 'PATCH');
    const body = await readJsonBody(request);
    requireKeys(body, ['lock_version', 'status', 'rejection_reason']);
    const version = requirePhysicalVersion(body.lock_version);
    if (body.status === 'sent_to_migration' && await context.repository.hasOpenMissingCase(context.intake.id)) {
        throw new ApiError(
            409,
            'MISSING_DOCUMENTS_OPEN',
            'Açık eksik evrak kaydı varken kayıt Göç İdaresine gönderilemez. Önce evrakların teslim alındığını işaretleyin.'
        );
    }
    if (!listPhysicalTransitions(context.intake).includes(body.status)) {
        throw new ApiError(409, 'PHYSICAL_STATUS_INVALID', 'Durum değişikliği için kaydı kontrol edin.');
    }
    let changed;
    try {
        changed = await context.repository.update({
            id: context.intake.id,
            version,
            now: context.now,
            status: body.status,
            reason: body.status === 'rejected' ? requirePhysicalRejectionReason(body.rejection_reason) : '',
            staffId: context.staff.id,
            requestId: context.requestId
        });
    } catch (error) {
        throw translateWriteError(error);
    }
    if (!changed) {
        if (body.status === 'sent_to_migration' && await context.repository.hasOpenMissingCase(context.intake.id)) {
            throw new ApiError(
                409,
                'MISSING_DOCUMENTS_OPEN',
                'Açık eksik evrak kaydı varken kayıt Göç İdaresine gönderilemez. Önce evrakların teslim alındığını işaretleyin.'
            );
        }
        throw new ApiError(409, 'PHYSICAL_UPDATE_CONFLICT', 'Kayıt değişti. Yenileyip tekrar deneyin.');
    }
    return readDetail(context.repository, context.intake.id);
}

async function deleteReceipt(request, context, intakeId) {
    if (context.staff.role !== 'admin') {
        throw new ApiError(403, 'FORBIDDEN', 'Kalıcı silme işlemi yalnızca yönetici yetkisindedir.');
    }
    const body = await readJsonBody(request, 1024);
    requireKeys(body, ['lock_version', 'confirmed']);
    if (body.confirmed !== true) {
        throw new ApiError(400, 'CONFIRMATION_REQUIRED', 'Kalıcı silme işlemi için onay gerekli.');
    }
    const expectedLockVersion = requirePhysicalVersion(body.lock_version);
    return purgePhysicalIntakeById({
        environment: context.environment,
        intakeId,
        staff: context.staff,
        requestId: context.requestId,
        expectedLockVersion
    });
}

async function routeReceipt(request, context, pathname) {
    const match = pathname.match(/^\/api\/staff\/physical-intakes\/([0-9a-f-]{36})(?:\/(status|pdf|files\/([0-9a-f-]{36})\/(preview|download)))?$/i);
    if (!match) throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
    if (!match[2] && request.method === 'DELETE') {
        return deleteReceipt(request, context, match[1]);
    }
    const detail = await readDetail(context.repository, match[1]);
    const scoped = { ...context, intake: detail.intake };
    if (!match[2]) {
        requireMethod(request, 'GET');
        return detail;
    }
    if (match[2] === 'status') return updateReceiptStatus(request, scoped);
    if (match[2] === 'pdf') {
        if (request.method === 'DELETE') return removePhysicalPdf(request, scoped);
        requireMethod(request, 'POST');
        return savePhysicalPdf(request, scoped);
    }
    requireMethod(request, 'GET');
    return openPhysicalPdf(scoped, { fileId: match[3], action: match[4] });
}

/** Routes the staff physical-delivery workspace.
 * @param {Request} request Staff request. @param {object} environment Worker bindings. @param {string} requestId Correlation ID.
 * @returns {Promise<object|Response>} Authorized receipt, query or PDF. @throws {ApiError} Invalid authority or state.
 */
export async function handlePhysicalIntakes(request, environment, requestId) {
    if (environment.APP_ENV !== 'production') throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
    const staff = await requirePhysicalStaff(request, environment);
    if (!environment.DB || !environment.DOCUMENTS) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Fiziksel teslim hizmeti kullanılamıyor.');
    if (request.method !== 'GET') requireSameOrigin(request);
    const pathname = new URL(request.url).pathname;
    const context = { repository: createPhysicalIntakeRepository(environment.DB), environment, staff, requestId, now: new Date().toISOString() };
    const receiptResult = await handlePhysicalReceiptRoute(request, context, pathname);
    if (receiptResult !== null) return receiptResult;
    if (pathname === '/api/staff/physical-intakes/register') return readDetail(context.repository, await savePhysicalRegistration(request, context));
    if (pathname === '/api/staff/physical-intakes' && request.method === 'GET') {
        return context.repository.list(readQuery(readQueryString(new URL(request.url).searchParams)));
    }
    if (pathname === '/api/staff/physical-intakes') throw new ApiError(400, 'PDF_REQUIRED', 'Fiziksel Dosya Gir ile PDF ve öğrenci bilgilerini birlikte kaydedin.');
    if (pathname === '/api/staff/physical-intakes/lookup') return lookupReceipt(request, context);
    if (pathname === '/api/staff/physical-intakes/query') {
        requireMethod(request, 'POST');
        return context.repository.list(readQuery(await readJsonBody(request)));
    }
    return routeReceipt(request, context, pathname);
}
