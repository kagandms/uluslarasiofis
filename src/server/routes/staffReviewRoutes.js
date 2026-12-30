import { requireStaff } from '../auth/staffAuth.js';
import { evaluateApplicationTransition } from '../domain/applicationStateMachine.js';
import { listApplicationDocumentPolicies, readApplicationDocumentPolicy } from '../domain/documentPolicy.js';
import { ApiError } from '../domain/errors.js';
import { createD1Repositories } from '../repositories/d1/index.js';
import { readJsonBody } from '../http/requestBody.js';
import { resolveMailPortalUrl } from '../services/referenceMailService.js';
import { notifyMigrationStatuses } from '../services/migrationMailService.js';
import { sendResubmissionRequestMail } from '../services/resubmissionMailService.js';
import { requireMethod, requireSameOrigin } from './shared.js';

const STAFF_ROLES = Object.freeze(['reviewer', 'admin']);

function requireOnlyKeys(body, allowedKeys) {
    if (Object.keys(body).some((key) => !allowedKeys.includes(key))) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'İşlem bilgilerini kontrol edip tekrar deneyin.');
    }
}

function readExpectedRevisionNumber(value) {
    if (!Number.isSafeInteger(value) || value < 1) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Belge revizyonunu kontrol edip tekrar deneyin.');
    }
    return value;
}

function readResubmissionReason(value) {
    if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', 'Açıklama alanını kontrol edip tekrar deneyin.');
    const reason = value.trim();
    const length = [...reason].length;
    const visibleLength = [...reason.replace(/[\s\p{C}]/gu, '')].length;
    if (visibleLength < 3 || length > 1000) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Açıklama 3 ile 1000 karakter arasında olmalıdır.');
    }
    return reason;
}

function readApplicationRejectionReason(value) {
    if (typeof value !== 'string') throw new ApiError(400, 'VALIDATION_ERROR', 'Resmî ret gerekçesini girin.');
    const reason = value.trim();
    const length = [...reason].length;
    const visibleLength = [...reason.replace(/[\s\p{C}]/gu, '')].length;
    if (visibleLength < 5 || length > 1000) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Ret gerekçesi 5 ile 1000 karakter arasında olmalıdır.');
    }
    return reason;
}

function requireApplication(application) {
    if (!application || application.status === 'draft') {
        throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
    }
}

async function resolveReviewTarget(repositories, applicationId, code, expectedRevisionNumber) {
    const application = await repositories.applications.findById(applicationId);
    requireApplication(application);
    if (!readApplicationDocumentPolicy(code, application)) {
        throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya incelemeye uygun değil.');
    }
    const document = await repositories.documents.findCurrentPrivateFileByApplicationAndCode(applicationId, code);
    if (!document) throw new ApiError(409, 'DOCUMENT_NOT_REVIEWABLE', 'Belge güncel ve güvenli incelemeye uygun değil.');
    if (document.revision_number !== expectedRevisionNumber || document.revision_status !== 'submitted') {
        throw new ApiError(409, 'DOCUMENT_REVIEW_CONFLICT', 'Belge başka bir işlem nedeniyle değişti. Güncel durumu yeniden yükleyin.');
    }
    if (!['pending', 'under_review'].includes(document.review_status)
        || !['under_review', 'resubmission_required'].includes(application.status)
        || document.upload_status !== 'finalized' || document.upload_intent_status !== 'completed'
        || document.scan_status !== 'clean' || document.cleanup_status !== 'none') {
        throw new ApiError(409, 'DOCUMENT_NOT_REVIEWABLE', 'Belge güncel ve güvenli incelemeye uygun değil.');
    }
    const policy = readApplicationDocumentPolicy(code, application);
    if (!policy.accepted_media_types.includes(document.media_type)) {
        throw new ApiError(409, 'DOCUMENT_NOT_REVIEWABLE', 'Belge güncel ve güvenli incelemeye uygun değil.');
    }
    return { application, document };
}

function reviewConflict() {
    return new ApiError(409, 'DOCUMENT_REVIEW_CONFLICT', 'Belge başka bir işlem nedeniyle değişti. Güncel durumu yeniden yükleyin.');
}

async function resolveResubmissionTarget({ repositories, applicationId, code, revisionNumber }) {
    const application = await repositories.applications.findById(applicationId);
    requireApplication(application);
    const policy = readApplicationDocumentPolicy(code, application);
    if (!policy) throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya yenilemeye uygun değil.');
    const document = await repositories.applicationReviews.findCurrentDocumentForResubmission(applicationId, code);
    if (!document) throw new ApiError(409, 'DOCUMENT_NOT_REVIEWABLE', 'Belge güncel ve yenilemeye uygun değil.');
    const isSubmitted = document.revision_status === 'submitted';
    const isApproved = document.revision_status === 'approved';
    if (document.revision_number !== revisionNumber || (!isSubmitted && !isApproved)) {
        throw reviewConflict();
    }
    const isEligibleState = isSubmitted
        ? ['pending', 'under_review'].includes(document.review_status)
        : document.review_status === 'approved' && document.scan_status === 'clean';
    if (!isEligibleState || !policy.accepted_media_types.includes(document.media_type)) {
        throw new ApiError(409, 'DOCUMENT_NOT_REVIEWABLE', 'Belge güncel ve yenilemeye uygun değil.');
    }
    return document;
}

/**
 * Approves a safe, current application document revision for an authenticated reviewer.
 * @param {{request: Request, environment: object, applicationId: string, code: string, requestId: string}} input Staff route context.
 * @returns {Promise<object>} Safe mutation result.
 */
export async function approveStaffApplicationDocument({ request, environment, applicationId, code, requestId }) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const body = await readJsonBody(request);
    requireOnlyKeys(body, ['expected_revision_number']);
    const revisionNumber = readExpectedRevisionNumber(body.expected_revision_number);
    const repositories = createD1Repositories(environment.DB);
    const { document } = await resolveReviewTarget(repositories, applicationId, code, revisionNumber);
    const now = new Date().toISOString();
    const approved = await repositories.applicationReviews.approveCurrentDocument({
        applicationId, documentRecordId: document.document_record_id, revisionId: document.revision_id,
        revisionNumber, code, staffId: staff.id, now, requestId, auditId: crypto.randomUUID()
    });
    if (!approved) throw reviewConflict();
    return { document_status: 'approved', revision_number: revisionNumber };
}

/** Reopens an approved current document for review while retaining its clean scan verdict. */
export async function unapproveStaffApplicationDocument({ request, environment, applicationId, code, requestId }) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const body = await readJsonBody(request);
    requireOnlyKeys(body, ['expected_revision_number']);
    const revisionNumber = readExpectedRevisionNumber(body.expected_revision_number);
    const repositories = createD1Repositories(environment.DB);
    const application = await repositories.applications.findById(applicationId);
    requireApplication(application);
    if (!readApplicationDocumentPolicy(code, application)) {
        throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya incelemeye uygun değil.');
    }
    const document = await repositories.documents.findCurrentPrivateFileByApplicationAndCode(applicationId, code);
    if (!document || document.revision_number !== revisionNumber || document.revision_status !== 'approved'
        || document.review_status !== 'approved' || !['under_review', 'resubmission_required'].includes(application.status)
        || document.upload_status !== 'finalized' || document.upload_intent_status !== 'completed'
        || document.scan_status !== 'clean' || document.cleanup_status !== 'none') throw reviewConflict();
    const updated = await repositories.applicationReviews.unapproveCurrentDocument({
        applicationId, documentRecordId: document.document_record_id, revisionId: document.revision_id,
        revisionNumber, code, staffId: staff.id, now: new Date().toISOString(), requestId, auditId: crypto.randomUUID()
    });
    if (!updated) throw reviewConflict();
    return { document_status: 'under_review', revision_number: revisionNumber };
}

// İstek kaydedildikten sonra çalışır ve hata fırlatmaz; mümkünse personel yanıtını bekletmez.
async function notifyResubmissionRequest({ request, environment, applicationId, executionContext }) {
    const mailTask = sendResubmissionRequestMail(environment, {
        applicationId, portalUrl: resolveMailPortalUrl(environment, request.url)
    });
    if (typeof executionContext?.waitUntil === 'function') executionContext.waitUntil(mailTask);
    else await mailTask;
}

/**
 * Requests a missing document or replacement without opening it; stores the reason atomically.
 * @param {{request: Request, environment: object, applicationId: string, code: string, requestId: string, executionContext?: object|null}} input Staff route context.
 * @returns {Promise<object>} Safe mutation result.
 */
export async function requestStaffDocumentResubmission({ request, environment, applicationId, code, requestId, executionContext = null }) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const body = await readJsonBody(request);
    requireOnlyKeys(body, ['expected_revision_number', 'reason']);
    const revisionNumber = body.expected_revision_number === null
        ? null : readExpectedRevisionNumber(body.expected_revision_number);
    const reason = readResubmissionReason(body.reason);
    const repositories = createD1Repositories(environment.DB);
    if (revisionNumber === null) {
        const application = await repositories.applications.findById(applicationId);
        requireApplication(application);
        if (!readApplicationDocumentPolicy(code, application)) {
            throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya yenilemeye uygun değil.');
        }
        const updated = await repositories.applicationReviews.requestMissingDocumentUpload({
            applicationId, code, staffId: staff.id, reason, now: new Date().toISOString(), requestId,
            documentRecordId: crypto.randomUUID(), auditId: crypto.randomUUID(), noteId: crypto.randomUUID()
        });
        if (!updated) throw reviewConflict();
        await notifyResubmissionRequest({ request, environment, applicationId, executionContext });
        return { application_status: 'resubmission_required', document_status: 'resubmission_required', revision_number: null };
    }
    const document = await resolveResubmissionTarget({ repositories, applicationId, code, revisionNumber });
    const now = new Date().toISOString();
    const updated = await repositories.applicationReviews.requestCurrentDocumentResubmission({
        applicationId, documentRecordId: document.document_record_id, revisionId: document.revision_id,
        revisionNumber, expectedRevisionStatus: document.revision_status, expectedScanStatus: document.scan_status,
        code, staffId: staff.id, reason, now, requestId, auditId: crypto.randomUUID(), noteId: crypto.randomUUID()
    });
    if (!updated) throw reviewConflict();
    await notifyResubmissionRequest({ request, environment, applicationId, executionContext });
    return { application_status: 'resubmission_required', document_status: 'resubmission_required', revision_number: revisionNumber };
}

/**
 * Applies one guarded staff status transition to a non-draft application.
 * @param {{request: Request, environment: object, applicationId: string, requestId: string, executionContext?: object|null}} input Staff route context.
 * @returns {Promise<object>} Safe status result.
 */
export async function transitionStaffApplicationStatus({ request, environment, applicationId, requestId, executionContext = null }) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const body = await readJsonBody(request);
    requireOnlyKeys(body, ['target_status', 'expected_updated_at', 'rejection_reason', 'direct_transfer']);
    if (typeof body.target_status !== 'string' || typeof body.expected_updated_at !== 'string'
        || !body.expected_updated_at.trim() || body.expected_updated_at.length > 64) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Başvuru durumu ve sürümü kontrol edip tekrar deneyin.');
    }
    const repositories = createD1Repositories(environment.DB);
    const application = await repositories.applications.findById(applicationId);
    requireApplication(application);
    const rejectionReason = body.target_status === 'rejected'
        ? readApplicationRejectionReason(body.rejection_reason) : null;
    if (body.target_status !== 'rejected' && Object.hasOwn(body, 'rejection_reason')) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Ret gerekçesi yalnız ret işleminde gönderilebilir.');
    }
    if (body.target_status === 'rejected' && application.status !== 'sent_to_migration') {
        throw new ApiError(409, 'INVALID_APPLICATION_TRANSITION', 'Ret işlemi yalnız Göç İdaresine gönderilmiş başvuruda yapılabilir.');
    }
    if (application.updated_at !== body.expected_updated_at) {
        throw new ApiError(409, 'APPLICATION_STATE_CONFLICT', 'Başvuru başka bir işlem nedeniyle değişti. Güncel durumu yeniden yükleyin.');
    }
    const [storedRequirements, hasOpenMissingDocuments] = await Promise.all([
        repositories.documents.listStudentRequirements(applicationId),
        body.target_status === 'sent_to_migration'
            ? repositories.missingDocuments.hasOpenCase('online', applicationId)
            : Promise.resolve(false)
    ]);
    const requirementsByCode = new Map(storedRequirements.map((requirement) => [requirement.code, requirement]));
    const requirements = listApplicationDocumentPolicies(application).map((policy) => ({
        ...requirementsByCode.get(policy.code), is_required: policy.required ? 1 : 0
    }));
    const transition = evaluateApplicationTransition(application.status, body.target_status, {
        hasOpenMissingDocuments,
        hasResubmissionRequiredDocuments: requirements.some((requirement) =>
            requirement.review_status === 'resubmission_required' || requirement.revision_status === 'resubmission_required'),
        allRequiredDocumentsApproved: requirements.filter((requirement) => requirement.is_required === 1)
            .every((requirement) => requirement.review_status === 'approved'
                && requirement.revision_status === 'approved'
                && requirement.upload_status === 'finalized' && requirement.scan_status === 'clean'
                && requirement.current_cleanup_status === 'none' && requirement.upload_intent_status === 'completed')
    });
    const directTransfer = body.direct_transfer === true && body.target_status === 'sent_to_migration'
        && ['submitted', 'under_review', 'resubmission_required', 'approved_for_processing'].includes(application.status);
    if (body.direct_transfer !== undefined && !directTransfer) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Doğrudan aktarım isteğini kontrol edin.');
    }
    if (body.target_status === 'sent_to_migration' && hasOpenMissingDocuments) {
        throw new ApiError(
            409,
            'MISSING_DOCUMENTS_OPEN',
            'Açık eksik evrak kaydı varken başvuru Göç İdaresine gönderilemez. Önce evrakların teslim alındığını işaretleyin.'
        );
    }
    if (!transition.allowed && !directTransfer) {
        const code = transition.code === 'APPLICATION_NOT_READY_FOR_APPROVAL'
            ? transition.code : transition.code === 'RESUBMISSION_DOCUMENTS_REMAIN'
                ? 'APPLICATION_NOT_READY_FOR_REVIEW' : 'INVALID_APPLICATION_TRANSITION';
        throw new ApiError(409, code, code === 'APPLICATION_NOT_READY_FOR_APPROVAL'
            ? 'İşlem onayı için tüm zorunlu belgeler onaylanmış olmalıdır.'
            : code === 'APPLICATION_NOT_READY_FOR_REVIEW'
                ? 'Yeniden yükleme bekleyen belgeler tamamlanmadan inceleme sürdürülemez.'
                : 'Bu başvuru durum geçişine izin verilmiyor.');
    }
    const now = new Date().toISOString();
    const updated = await repositories.applicationReviews.transitionApplicationStatus({
        applicationId, currentStatus: application.status, expectedUpdatedAt: body.expected_updated_at,
        targetStatus: body.target_status, rejectionReason, rejectionNoteId: rejectionReason ? crypto.randomUUID() : null,
        staffId: staff.id, now, requestId, auditId: crypto.randomUUID()
    });
    if (!updated) {
        if (body.target_status === 'sent_to_migration'
            && await repositories.missingDocuments.hasOpenCase('online', applicationId)) {
            throw new ApiError(
                409,
                'MISSING_DOCUMENTS_OPEN',
                'Açık eksik evrak kaydı varken başvuru Göç İdaresine gönderilemez. Önce evrakların teslim alındığını işaretleyin.'
            );
        }
        throw new ApiError(409, 'APPLICATION_STATE_CONFLICT', 'Başvuru başka bir işlem nedeniyle değişti. Güncel durumu yeniden yükleyin.');
    }
    await notifyMigrationStatuses(environment, [{ applicationId, previousStatus: application.status, status: body.target_status }],
        { requestId, executionContext });
    return { application_status: body.target_status, updated_at: now };
}
