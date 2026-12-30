import { lookupPhysicalTracking } from './routes/physical-tracking-routes.js';
import { cleanupPhysicalReceipts } from './services/physical-receipt-cleanup.js';
import { readPhysicalAccess } from './routes/physical-access-routes.js';
import { handlePhysicalIntakes } from './routes/physical-intake-routes.js';
import { handleMobileTransfer, cleanupMobileTransfers } from './routes/mobile-transfer-routes.js';
import { requirePrintRequestAccess } from './services/print-access.js';
import { readStaffPrintUatStatus, uploadPrintUatDocument } from './routes/print-uat-routes.js';
import { handleStaffOfficePcCommand } from './routes/staffOfficePcRoutes.js';
import { handleScannerRequest, handleStaffScannerRequest, prioritizeStaffDocumentScan } from './routes/scanner-routes.js';
import { createScannerRepository } from './repositories/d1/scanner-repository.js';
import { ApiError, RepositoryConfigurationError } from './domain/errors.js';
import { resolvePortalRedirect } from './domain/portal-redirect.js';
import { createRequestId, errorResponse, jsonResponse } from './http/apiResponse.js';
import { isRouteResult } from './http/routeResult.js';
import { createCurrentStudentDocumentUploadIntent, deleteCurrentStudentDocument, previewCurrentStudentDocument, finalizeCurrentStudentDocument, readCurrentStudentDocumentRequirements, uploadLocalStudentDocument } from './routes/applicationDocumentRoutes.js';
import { acceptCurrentApplicationDeclaration, acceptCurrentContactAcknowledgement, accessApplicationWithReference, autosaveCurrentApplication, createApplicationDraft, logoutApplication, readApplicationPrivacyNotice, readCurrentApplication, readCurrentApplicationStatus, regenerateCurrentAccessCode, resetStaffApplicationAccessCode, submitCurrentApplication, updateCurrentApplication } from './routes/applicationRoutes.js';
import { readApplicationRecoveryOptions, requestEmailAccessRecovery } from './routes/applicationRecoveryRoutes.js';
import { lookupApplicationTracking, readCurrentApplicationTracking } from './routes/applicationTrackingRoutes.js';
import { readPrivateDocument } from './routes/documentRoutes.js';
import { createCurrentResubmissionUploadIntent, finalizeCurrentResubmissionUpload, readCurrentResubmissionEligibility } from './routes/resubmissionUploadRoutes.js';
import { createStaffDocumentPreview, createStaffApplicationArchiveManifest, downloadStaffApplicationDocument,
    streamStaffApplicationArchiveFile } from './routes/staffDocumentAccessRoutes.js';
import { queryStaffApplications, readStaffApplicationDetail, saveStaffApplicationPreReview, updateStaffApplicationFields } from './routes/staffApplicationRoutes.js';
import { createStaffApplicationGocnetAttempt, recordStaffApplicationGocnetEvent } from './routes/staffApplicationGocnetRoutes.js';
import { handleStaffApplicationSpreadsheet } from './routes/staffApplicationSpreadsheetRoutes.js';
import { approveStaffApplicationDocument, unapproveStaffApplicationDocument, requestStaffDocumentResubmission, transitionStaffApplicationStatus } from './routes/staffReviewRoutes.js';
import { recognizeDocument } from './routes/ocrRoute.js';
import { handleResidenceFormRead } from './routes/residenceFormReadRoutes.js';
import { bootstrapStaff, loginStaff, logoutStaff, readStaffSession } from './routes/staffRoutes.js';
import { handleTebligatRequest } from './routes/tebligatRoutes.js';
import { readCurrentNotificationPreferences, updateCurrentNotificationPreferences } from './routes/applicantNotificationPreferenceRoutes.js';
import { readCurrentApplicationRating, readStaffApplicationRatings, saveCurrentApplicationRating } from './routes/applicationRatingRoutes.js';
import { enqueueStaffNotification, previewStaffNotification, readStaffNotificationHistory,
    retryStaffNotification } from './routes/staffNotificationRoutes.js';
import { handleMetaWhatsAppWebhook } from './services/metaWhatsAppWebhook.js';
import { handleTelegramWebhook } from './routes/telegramWebhookRoutes.js';
import { createMetaWhatsAppProvider } from './services/metaWhatsAppProvider.js';
import { readMailQueueStatus } from './services/mailQueueStatus.js';
import { runMigrationMailBatch } from './services/migrationMailService.js';
import { runNotificationDispatchBatch } from './services/notificationDispatcher.js';
import { handleStaffApplicationDeletion } from './routes/staffApplicationDeletionRoutes.js';
import { backupD1ToR2, backupD1ToR2IfStale, getLatestBackupMetadata } from './services/d1BackupService.js';
import { requireStaff } from './auth/staffAuth.js';
import { requireMethod } from './routes/shared.js';
import { createPublicPrintUploadIntent, finalizePublicPrintUpload, readPublicPrintJobStatus,
    readPublicPrintStatus, uploadPublicPrintDocument } from './routes/printRoutes.js';
import { handleStaffPrintRequest } from './routes/staffPrintRoutes.js';
import { handlePrinterRequest, readStaffPrintStatus } from './routes/printerRoutes.js';
import { runPrintCleanup } from './services/printCleanupService.js';
import { getScheduledWork } from './services/scheduled-work.js';
import { readCloudflareUsage } from './services/cloudflare-usage-metrics.js';
import { handleStaffWorkHours } from './routes/staffWorkHoursRoutes.js';
import { handleStaffAssistant } from './routes/staffAssistantRoutes.js';
import { handleStaffYoksisDocumentAudit } from './routes/staffYoksisDocumentAuditRoutes.js';
import { handleStaffMissingDocuments } from './routes/staffMissingDocumentsRoutes.js';
import { handleStaffTebligatEvents } from './routes/staffTebligatEventsRoutes.js';
import { handleStaffRecordNotes } from './routes/staffRecordNoteRoutes.js';
import { createPublicInquiry } from './routes/inquiryRoutes.js';
import { handlePublicChat } from './routes/chatbotRoutes.js';
import { handlePublicChatFeedback } from './routes/chatFeedbackRoutes.js';
import { handleStaffInquiries } from './routes/staffInquiryRoutes.js';
import { handleStaffChatLogs } from './routes/staffChatLogRoutes.js';

function apiErrorFromUnknown(error) {
    if (error instanceof ApiError) return error;
    if (error instanceof RepositoryConfigurationError) {
        return new ApiError(503, 'SERVICE_UNAVAILABLE', 'Hizmet şu anda kullanılamıyor. Lütfen daha sonra tekrar deneyin.', true);
    }
    return new ApiError(500, 'INTERNAL_ERROR', 'İşlem tamamlanamadı. Lütfen daha sonra tekrar deneyin.', true);
}

/** @param {Response} response Routed response. @returns {Response} Stream-preserving security defaults. */
function withSecurityHeaders(response) {
    const headers = new Headers(response.headers);
    headers.set('X-Content-Type-Options', 'nosniff');
    if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function safeRouteResponse(result, requestId) {
    if (result instanceof Response) {
        const headers = new Headers(result.headers);
        headers.set('X-Request-Id', requestId);
        if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
        return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
    }
    if (isRouteResult(result)) {
        const headers = result.cookie ? { 'Set-Cookie': result.cookie } : {};
        return jsonResponse(result.body, result.status, requestId, headers);
    }
    return jsonResponse(result ?? {}, 200, requestId);
}

function recoveryModeResponse(request, requestId) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
        return errorResponse(requestId, 503, 'SERVICE_MAINTENANCE',
            'Portal kısa süreli bakımda. Lütfen daha sonra tekrar deneyin.', true);
    }
    return new Response('<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bakım çalışması</title><main><h1>Bakım çalışması</h1><p>Başvuru portalı kısa süreli bakımda. Lütfen birkaç dakika sonra tekrar deneyin.</p></main></html>', {
        status: 503,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Retry-After': '120',
            'X-Content-Type-Options': 'nosniff',
            'X-Request-Id': requestId
        }
    });
}

function withMetaWhatsAppProvider(environment) {
    if (environment.NOTIFICATION_PROVIDERS?.whatsapp) return environment;
    return { ...environment, NOTIFICATION_PROVIDERS: {
        ...environment.NOTIFICATION_PROVIDERS,
        whatsapp: createMetaWhatsAppProvider(environment)
    } };
}

async function routeApi(request, environment, requestId, cache, executionContext = null) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/staff/admin/usage') {
        requireMethod(request, 'GET');
        await requireStaff(request, environment);
        const [usage, mail] = await Promise.all([readCloudflareUsage({ environment, cache }), readMailQueueStatus(environment.DB)]);
        return { ...usage, mail };
    }
    if (pathname === '/api/staff/work-hours' || pathname.startsWith('/api/staff/work-hours/')) return handleStaffWorkHours(request, environment, requestId);
    if (pathname === '/api/staff/assistant') return handleStaffAssistant(request, environment, requestId);
    if (pathname.startsWith('/api/staff/yoksis-document-audit/')) {
        return handleStaffYoksisDocumentAudit(request, environment, requestId, executionContext);
    }
    if (['/api/staff/physical-access', '/api/staff/physical-access/session'].includes(pathname)) return readPhysicalAccess(request, environment);
    if (pathname === '/api/public/physical-intakes/tracking-lookup') return lookupPhysicalTracking(request, environment);
    if (pathname.startsWith('/api/staff/physical-intakes')) return handlePhysicalIntakes(request, environment, requestId);
    if (pathname.startsWith('/api/staff/mobile-transfers') || pathname.startsWith('/api/mobile-transfer/')) return handleMobileTransfer(request, environment);
    await requirePrintRequestAccess(request, environment);
    if (pathname.startsWith('/api/printer/')) return handlePrinterRequest(request, environment);
    if (pathname === '/api/public/print/status') return readPublicPrintStatus(request, environment);
    if (pathname === '/api/staff/print/uat/status') return readStaffPrintUatStatus(request, environment);
    const uatUploadMatch = pathname.match(/^\/api\/public\/print\/jobs\/([A-Za-z0-9_-]{1,64})\/upload$/);
    if (uatUploadMatch) return uploadPrintUatDocument(request, environment, uatUploadMatch[1]);
    const printContentMatch = pathname.match(/^\/api\/public\/print\/jobs\/([0-9a-f-]{36})\/content$/i);
    if (printContentMatch) return uploadPublicPrintDocument(request, environment, printContentMatch[1]);
    if (pathname === '/api/public/print/upload-intents') return createPublicPrintUploadIntent(request, environment);
    if (pathname === '/api/public/print/jobs/status') return readPublicPrintJobStatus(request, environment);
    const printFinalizeMatch = pathname.match(/^\/api\/public\/print\/jobs\/([A-Za-z0-9_-]{1,64})\/finalize$/);
    if (printFinalizeMatch) return finalizePublicPrintUpload(request, environment, printFinalizeMatch[1]);
    if (pathname === '/api/staff/print/status') return readStaffPrintStatus(request, environment);
    if (pathname.startsWith('/api/staff/print/')) return handleStaffPrintRequest(request, environment);
    if (pathname.startsWith('/api/scanner/')) return handleScannerRequest(request, environment);
    const documentScanMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/documents\/([^/]+)\/scan$/);
    if (documentScanMatch) {
        let applicationId;
        let documentCode;
        try {
            applicationId = decodeURIComponent(documentScanMatch[1]);
            documentCode = decodeURIComponent(documentScanMatch[2]);
        } catch {
            throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya erişilemiyor.');
        }
        return prioritizeStaffDocumentScan(request, environment, applicationId, documentCode, requestId);
    }
    if (['/api/staff/scanner/status', '/api/staff/scanner/retry'].includes(pathname)) return handleStaffScannerRequest(request, environment, requestId);
    if (pathname === '/api/staff/office-pcs/command') return handleStaffOfficePcCommand(request, environment, requestId);
    const deletionMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/delete$/);
    if (deletionMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(deletionMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return handleStaffApplicationDeletion(request, environment, applicationId, requestId);
    }
    if (pathname === '/api/webhooks/whatsapp') {
        return handleMetaWhatsAppWebhook(request, environment, requestId);
    }
    if (pathname === '/api/webhooks/telegram') {
        return handleTelegramWebhook(request, environment, requestId);
    }
    const archiveManifestMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/documents\/archive-manifest$/);
    if (archiveManifestMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(archiveManifestMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return createStaffApplicationArchiveManifest({ request, environment, applicationId, requestId });
    }
    const archiveFileMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/documents\/([^/]+)\/archive-file$/);
    if (archiveFileMatch) {
        let applicationId;
        let documentCode;
        try {
            applicationId = decodeURIComponent(archiveFileMatch[1]);
            documentCode = decodeURIComponent(archiveFileMatch[2]);
        } catch { throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya erişilemiyor.'); }
        return streamStaffApplicationArchiveFile({ request, environment, applicationId, code: documentCode, requestId });
    }
    const notificationRetryMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/notifications\/([^/]+)\/retry$/);
    if (notificationRetryMatch) {
        let applicationId;
        let notificationId;
        try {
            applicationId = decodeURIComponent(notificationRetryMatch[1]);
            notificationId = decodeURIComponent(notificationRetryMatch[2]);
        } catch { throw new ApiError(404, 'NOTIFICATION_NOT_FOUND', 'Bildirim kaydı bulunamadı.'); }
        return retryStaffNotification({ request, environment, applicationId, notificationId, requestId });
    }
    const staffNotificationMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/notifications(?:\/(preview))?$/);
    if (staffNotificationMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(staffNotificationMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        if (staffNotificationMatch[2]) {
            return previewStaffNotification({ request, environment: withMetaWhatsAppProvider(environment), applicationId, requestId });
        }
        if (request.method === 'GET') return readStaffNotificationHistory({ request, environment, applicationId });
        return enqueueStaffNotification({ request, environment: withMetaWhatsAppProvider(environment), applicationId, requestId });
    }
    if (pathname === '/api/staff/auth/login' || pathname === '/api/login') return loginStaff(request, environment, requestId);
    if (pathname === '/api/staff/auth/session' || pathname === '/api/session') return readStaffSession(request, environment);
    if (pathname === '/api/staff/auth/logout' || pathname === '/api/logout') return logoutStaff(request, environment, requestId);
    if (pathname === '/api/staff/auth/bootstrap') return bootstrapStaff(request, environment, requestId);
    if (pathname === '/api/staff/applications/query') return queryStaffApplications(request, environment);
    if (pathname === '/api/staff/application-ratings') return readStaffApplicationRatings(request, environment);
    if (pathname === '/api/staff/record-notes' || pathname.startsWith('/api/staff/record-notes/')) {
        return handleStaffRecordNotes(request, environment, requestId);
    }
    if (pathname === '/api/staff/missing-documents' || pathname.startsWith('/api/staff/missing-documents/')) {
        return handleStaffMissingDocuments(request, environment, requestId);
    }
    if (pathname === '/api/staff/tebligat-events') return handleStaffTebligatEvents(request, environment);
    if (pathname === '/api/staff/inquiries' || pathname.startsWith('/api/staff/inquiries/')) {
        return handleStaffInquiries(request, environment, requestId);
    }
    if (
        pathname === '/api/staff/chat-stats'
        || pathname === '/api/staff/chat-sessions'
        || pathname.startsWith('/api/staff/chat-sessions/')
    ) {
        return handleStaffChatLogs(request, environment, requestId);
    }
    const gocnetEventMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/gocnet-attempts\/([^/]+)\/events$/);
    if (gocnetEventMatch) {
        let applicationId;
        let attemptId;
        try {
            applicationId = decodeURIComponent(gocnetEventMatch[1]);
            attemptId = decodeURIComponent(gocnetEventMatch[2]);
        } catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return recordStaffApplicationGocnetEvent(request, environment, applicationId, attemptId, requestId);
    }
    const gocnetAttemptMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/gocnet-attempts$/);
    if (gocnetAttemptMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(gocnetAttemptMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return createStaffApplicationGocnetAttempt(request, environment, applicationId, requestId);
    }
    const preReviewMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/pre-review$/);
    if (preReviewMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(preReviewMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return saveStaffApplicationPreReview({ request, environment, applicationId });
    }
    const spreadsheetMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/spreadsheet$/);
    if (spreadsheetMatch) {
        let applicationId;
        try { applicationId = decodeURIComponent(spreadsheetMatch[1]); }
        catch { throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.'); }
        return handleStaffApplicationSpreadsheet(request, environment, applicationId);
    }
    const staffStatusMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/status$/);
    if (staffStatusMatch) {
        let applicationId;
        try {
            applicationId = decodeURIComponent(staffStatusMatch[1]);
        } catch {
            throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
        }
        return transitionStaffApplicationStatus({ request, environment, applicationId, requestId, executionContext });
    }
    const staffDocumentMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/documents\/([^/]+)\/(preview|download|approve|unapprove|request-resubmission)$/);
    if (staffDocumentMatch) {
        let applicationId;
        let documentCode;
        try {
            applicationId = decodeURIComponent(staffDocumentMatch[1]);
            documentCode = decodeURIComponent(staffDocumentMatch[2]);
        } catch {
            throw new ApiError(404, 'DOCUMENT_NOT_AVAILABLE', 'Belge mevcut değil veya erişilemiyor.');
        }
        if (staffDocumentMatch[3] === 'preview') {
            return createStaffDocumentPreview({ request, environment, applicationId, code: documentCode, requestId });
        }
        if (staffDocumentMatch[3] === 'download') {
            return downloadStaffApplicationDocument({ request, environment, applicationId, code: documentCode, requestId });
        }
        if (staffDocumentMatch[3] === 'approve') {
            return approveStaffApplicationDocument({ request, environment, applicationId, code: documentCode, requestId });
        }
        if (staffDocumentMatch[3] === 'unapprove') {
            return unapproveStaffApplicationDocument({ request, environment, applicationId, code: documentCode, requestId });
        }
        return requestStaffDocumentResubmission({ request, environment, applicationId, code: documentCode, requestId, executionContext });
    }
    const staffResetMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)\/reset-access-code$/);
    if (staffResetMatch) {
        let applicationId;
        try {
            applicationId = decodeURIComponent(staffResetMatch[1]);
        } catch {
            throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
        }
        return resetStaffApplicationAccessCode({ request, environment, applicationId, requestId });
    }
    const staffApplicationMatch = pathname.match(/^\/api\/staff\/applications\/([^/]+)$/);
    if (staffApplicationMatch) {
        let applicationId;
        try {
            applicationId = decodeURIComponent(staffApplicationMatch[1]);
        } catch {
            throw new ApiError(404, 'APPLICATION_NOT_FOUND', 'Başvuru bulunamadı.');
        }
        if (request.method === 'PATCH') {
            return updateStaffApplicationFields(request, environment, applicationId, requestId);
        }
        return readStaffApplicationDetail(request, environment, applicationId);
    }
    if (pathname === '/api/public/applications/access') return accessApplicationWithReference(request, environment, requestId);
    if (pathname === '/api/application-recovery/options') return readApplicationRecoveryOptions(request, environment);
    if (pathname === '/api/application-recovery/email') return requestEmailAccessRecovery(request, environment, requestId);
    if (pathname === '/api/public/applications/privacy-notice') return readApplicationPrivacyNotice(request, environment);
    if (pathname === '/api/public/applications/current/regenerate-access-code') return regenerateCurrentAccessCode(request, environment, requestId);
    if (pathname === '/api/public/applications') return createApplicationDraft(request, environment, requestId);
    if (pathname === '/api/public/applications/current/status') return readCurrentApplicationStatus(request, environment);
    if (pathname === '/api/public/applications/current/rating') {
        if (request.method === 'POST') return saveCurrentApplicationRating(request, environment);
        return readCurrentApplicationRating(request, environment);
    }
    if (pathname === '/api/public/applications/current/tracking') return readCurrentApplicationTracking(request, environment);
    if (pathname === '/api/public/applications/current/notification-preferences') {
        if (request.method === 'PUT') return updateCurrentNotificationPreferences(request, environment, requestId);
        return readCurrentNotificationPreferences(request, environment);
    }
    if (pathname === '/api/public/applications/tracking-lookup') return lookupApplicationTracking(request, environment);
    if (pathname === '/api/public/residence-form-reads' || pathname.startsWith('/api/public/residence-form-reads/')) {
        return handleResidenceFormRead(request, environment);
    }
    if (pathname === '/api/public/inquiries') return createPublicInquiry(request, environment, requestId);
    if (pathname === '/api/public/chat') return handlePublicChat(request, environment, requestId);
    if (pathname === '/api/public/chat/feedback') return handlePublicChatFeedback(request, environment, requestId);
    if (pathname === '/api/public/applications/current/submit') return submitCurrentApplication(request, environment, requestId);
    if (pathname === '/api/public/applications/current/declaration') return acceptCurrentApplicationDeclaration(request, environment, requestId);
    if (pathname === '/api/public/applications/current/contact-acknowledgement') {
        return acceptCurrentContactAcknowledgement(request, environment, requestId, executionContext);
    }
    if (pathname === '/api/public/applications/current/documents') return readCurrentStudentDocumentRequirements(request, environment);
    if (pathname === '/api/public/applications/current/documents/resubmission-eligibility') {
        return readCurrentResubmissionEligibility(request, environment);
    }
    if (pathname === '/api/public/applications/current/documents/resubmission-upload-intent') {
        return createCurrentResubmissionUploadIntent(request, environment, requestId);
    }
    if (pathname === '/api/public/applications/current/documents/resubmission-finalize') {
        return finalizeCurrentResubmissionUpload(request, environment, requestId);
    }
    if (pathname === '/api/public/applications/current/documents/upload-intent') return createCurrentStudentDocumentUploadIntent(request, environment);
    if (pathname === '/api/public/applications/current/documents/finalize') return finalizeCurrentStudentDocument(request, environment);
    const localStudentUploadMatch = pathname.match(/^\/api\/public\/applications\/current\/documents\/local-upload\/([^/]+)$/);
    if (localStudentUploadMatch) return uploadLocalStudentDocument(request, environment, decodeURIComponent(localStudentUploadMatch[1]));
    const studentPreviewMatch = pathname.match(/^\/api\/public\/applications\/current\/documents\/([^/]+)\/preview$/);
    if (studentPreviewMatch) return previewCurrentStudentDocument(request, environment, decodeURIComponent(studentPreviewMatch[1]));
    const studentDocumentMatch = pathname.match(/^\/api\/public\/applications\/current\/documents\/([^/]+)$/);
    if (studentDocumentMatch) return deleteCurrentStudentDocument(request, environment, decodeURIComponent(studentDocumentMatch[1]));
    if (pathname === '/api/public/applications/current/autosave') return autosaveCurrentApplication(request, environment, requestId);
    if (pathname === '/api/public/applications/current') {
        if (request.method === 'PATCH') return updateCurrentApplication(request, environment, requestId);
        return readCurrentApplication(request, environment);
    }
    if (pathname === '/api/public/applications/logout') return logoutApplication(request, environment);
    const documentMatch = pathname.match(/^\/api\/staff\/documents\/([^/]+)\/content$/);
    if (documentMatch) return readPrivateDocument(request, environment, decodeURIComponent(documentMatch[1]));
    if (pathname === '/api/ocr') return recognizeDocument(request, environment);
    if (pathname.startsWith('/api/') && [
        '/api/get-all-tebligat', '/api/search-tebligat', '/api/add-tebligat',
        '/api/update-tebligat', '/api/unmark-tebligat', '/api/remove-tebligat'
    ].includes(pathname)) return handleTebligatRequest(request, environment, pathname);
    if (pathname === '/api/staff/admin/backup') {
        await requireStaff(request, environment);
        requireMethod(request, 'POST');
        // A backup reads every table row by row; skip it when a snapshot is recent unless ?force=true is passed.
        return backupD1ToR2IfStale({
            database: environment.DB,
            storage: environment.DOCUMENTS,
            environmentName: environment.APP_ENV || 'production',
            force: new URL(request.url).searchParams.get('force') === 'true'
        });
    }
    if (pathname === '/api/staff/admin/backup/latest') {
        await requireStaff(request, environment);
        requireMethod(request, 'GET');
        const latest = await getLatestBackupMetadata(environment.DOCUMENTS, environment.APP_ENV || 'production');
        return { latest };
    }
    throw new ApiError(404, 'NOT_FOUND', 'İstenen kaynak bulunamadı.');
}

const worker = {
    async fetch(request, environment, executionContext) {
        const redirectResponse = resolvePortalRedirect(request, environment);
        if (redirectResponse) return withSecurityHeaders(redirectResponse);
        const requestId = createRequestId();
        if (environment.RECOVERY_MODE === 'maintenance') return withSecurityHeaders(recoveryModeResponse(request, requestId));
        const { pathname } = new URL(request.url);
        if (!pathname.startsWith('/api/')) {
            if (environment.ASSETS) return withSecurityHeaders(await environment.ASSETS.fetch(request));
            return withSecurityHeaders(new Response('Not Found', { status: 404 }));
        }

        try {
            return withSecurityHeaders(safeRouteResponse(await routeApi(request, environment, requestId, globalThis.caches?.default, executionContext), requestId));
        } catch (error) {
            const apiError = apiErrorFromUnknown(error);
            if (apiError.status >= 500) {
                console.error('Worker request failed.', {
                    requestId,
                    errorName: error?.name || 'UnknownError',
                    errorCode: apiError.code
                });
            }
            return withSecurityHeaders(errorResponse(requestId, apiError.status, apiError.code, apiError.message, apiError.retryable));
        }
    },
    async scheduled(controller, environment, executionContext) {
        if (!['*/5 * * * *', '* * * * *', '*/15 * * * *', '0 0 * * *', '0 1 1 * *'].includes(controller.cron)) return;
        const scheduledWork = getScheduledWork(controller.scheduledTime ?? Date.now());
        if (scheduledWork.shouldRunReceiptCleanup || scheduledWork.shouldSweepReceiptOrphans) {
            const cleanup = runReceiptCleanupSafely(environment, { includeOrphanSweep: scheduledWork.shouldSweepReceiptOrphans });
            if (executionContext?.waitUntil) executionContext.waitUntil(cleanup);
            else await cleanup;
        }
        if (scheduledWork.shouldRunPrintCleanup) {
            if (environment.DB && environment.PRINT_FILES) {
                try {
                    await runPrintCleanup(environment);
                } catch (cleanupError) {
                    console.error('[Scheduled] Print cleanup failed.', { errorName: cleanupError?.name || 'UnknownError' });
                    throw cleanupError;
                }
            }
        }
        if (scheduledWork.shouldRunScannerMaintenance) {
            if (environment.APP_ENV === 'production' && environment.DB) {
                try {
                    await createScannerRepository(environment.DB).reconcile(new Date().toISOString());
                } catch (scannerError) {
                    console.error('[Scheduled] Scanner queue maintenance failed.', { errorName: scannerError?.name || 'UnknownError' });
                    throw scannerError;
                }
            }
            try { await cleanupMobileTransfers(environment); }
            catch (error) { console.error('Temporary photo cleanup failed.', { errorName: error.name }); }
        }
        // Mails that a daily limit or a refused send left in the queue.
        await runMigrationMailBatch(environment);
        if (!scheduledWork.shouldRunDailyMaintenance) return;
        if (environment.DB && environment.DOCUMENTS && typeof environment.DOCUMENTS.put === 'function') {
            try {
                await backupD1ToR2({
                    database: environment.DB,
                    storage: environment.DOCUMENTS,
                    environmentName: environment.APP_ENV || 'production'
                });
            } catch (backupError) {
                console.error('[Scheduled] D1 automated backup failed:', backupError);
            }
        }
        const provider = createMetaWhatsAppProvider(environment);
        return runNotificationDispatchBatch({ database: environment.DB, provider,
            isEnabled: environment.NOTIFICATION_DISPATCH_ENABLED === 'true' });
    }
};

async function runReceiptCleanupSafely(environment, options) {
    try { await cleanupPhysicalReceipts(environment, new Date().toISOString(), options); }
    catch (error) { console.error('Receipt cleanup failed.', { errorName: error.name }); }
}

export default worker;
