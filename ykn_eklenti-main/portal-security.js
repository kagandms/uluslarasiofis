(function registerPortalSecurity(global) {
    const PORTAL_ACTIONS = new Set([
        'SEARCH_STUDENT',
        'READ_APPLY_DOCUMENT',
        'TRANSFER_TO_YOKSIS',
        'COPY_APPLY_DATA',
        'copyData',
        'EXTRACT_KABUL_CODE',
        'SAVE_CROPPED_PHOTO',
        'FILL_YOKSIS_FORM',
        'CHECK_YOKSIS_DOCUMENT_AUDIT',
        'START_YOKSIS_DOCUMENT_AUDIT',
        'STOP_YOKSIS_DOCUMENT_AUDIT',
        'CHECK_GOCNET_TRANSFER',
        'LOOKUP_GOCNET_RECORD',
        'SAVE_GOCNET_RECORD',
        'YOKSIS_GOCNET_AUTO_SAVE_UPLOAD',
        'UPLOAD_GOCNET_DOCUMENT',
        'ACK_GOCNET_SAVE',
        'ACK_GOCNET_UPLOAD'
    ]);
    const YOKSIS_AUDIT_EVENTS = new Set([
        'YOKSIS_DOCUMENT_AUDIT_PROGRESS',
        'YOKSIS_DOCUMENT_AUDIT_RECORD',
        'YOKSIS_DOCUMENT_AUDIT_COMPLETE'
    ]);
    const APPLY_EVENTS = new Set([
        'OPEN_STUDENT_PROFILE',
        'STUDENT_DOCUMENTS_FOUND',
        'STUDENT_FOUND',
        'STUDENT_NOT_FOUND',
        'DOCUMENTS_NOT_FOUND'
    ]);
    const LOCAL_DEVELOPMENT_PORTS = new Set(['4173', '5173']);

    function isRequestId(value) {
        return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
    }

    function isPastOrTodayIsoDate(value) {
        const match = typeof value === 'string' ? value.match(/^(\d{4})-(\d{2})-(\d{2})$/) : null;
        if (!match) return false;
        const [year, month, day] = match.slice(1).map(Number);
        const date = new Date(year, month - 1, day);
        return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
            && date.getTime() <= Date.now();
    }

    function isScanId(value) {
        return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
    }

    function isAuditTargetEntries(entries) {
        if (!Array.isArray(entries) || entries.length < 1 || entries.length > 1000) return false;
        const applications = new Set();
        return entries.every((entry) => {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)
                || Object.keys(entry).length !== 2
                || !/^\d{4}-\d{2}-\d{7}$/.test(entry.applicationNumber)
                || !/^\d{8,14}$/.test(entry.studentNumber)
                || applications.has(entry.applicationNumber)) return false;
            applications.add(entry.applicationNumber);
            return true;
        });
    }

    function isBoundedText(value, maxLength = 300) {
        return typeof value === 'string' && value.length <= maxLength;
    }

    function isCount(value) {
        return Number.isInteger(value) && value >= 0 && value <= 10_000;
    }


    function matchesExactPortalOrigin(url, matchPattern) {
        const pattern = /^(https?):\/\/([^/*]+)\/\*$/.exec(matchPattern);
        if (!pattern) return false;

        const [, scheme, hostname] = pattern;
        if (url.protocol !== `${scheme}:` || url.hostname.toLowerCase() !== hostname.toLowerCase()) return false;

        const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1';
        if (!isLoopback) return scheme === 'https' && (!url.port || url.port === '443');
        return scheme === 'http' && LOCAL_DEVELOPMENT_PORTS.has(url.port);
    }

    function isAllowedPortalUrl(rawUrl, matchPatterns) {
        try {
            const url = new URL(rawUrl);
            const isStaffPath = url.pathname === '/yetkili' || url.pathname.startsWith('/yetkili/');
            if (!isStaffPath || url.username || url.password) return false;
            return Array.isArray(matchPatterns) && matchPatterns.some((pattern) => matchesExactPortalOrigin(url, pattern));
        } catch {
            return false;
        }
    }

    function isAllowedApplySender(rawUrl) {
        try {
            const url = new URL(rawUrl);
            return url.protocol === 'https:'
                && url.hostname === 'apply.topkapi.edu.tr'
                && (!url.port || url.port === '443')
                && (url.pathname === '/panel/applications' || url.pathname.startsWith('/panel/applications/'));
        } catch {
            return false;
        }
    }

    function isAllowedApplyDocumentUrl(rawUrl) {
        try {
            const url = new URL(rawUrl);
            return url.protocol === 'https:'
                && url.hostname === 'apply.topkapi.edu.tr'
                && (!url.port || url.port === '443')
                && !url.username
                && !url.password;
        } catch {
            return false;
        }
    }

    const LOOKUP_GOCNET_ALLOWED_KEYS = new Set([
        'action',
        'requestId',
        'applicationNumber',
        'studentNumber',
        'source',
        'screenArea',
        'yknViewOpen'
    ]);

    /** Validates optional bridge-injected transport metadata and rejects any unexpected keys. */
    function hasOnlyLookupGocnetKeys(request) {
        if ('source' in request && request.source !== 'IKAMET_PORTAL') return false;
        if ('yknViewOpen' in request && typeof request.yknViewOpen !== 'boolean') return false;
        if ('screenArea' in request) {
            const area = request.screenArea;
            if (!area || typeof area !== 'object' || Array.isArray(area)) return false;
            if (Object.keys(area).length !== 4
                || !['availLeft', 'availTop', 'availWidth', 'availHeight'].every((key) => Number.isFinite(area[key]))) {
                return false;
            }
        }
        return Object.keys(request).every((key) => LOOKUP_GOCNET_ALLOWED_KEYS.has(key));
    }

    function isValidPortalMessage(request) {
        if (!request || typeof request !== 'object' || Array.isArray(request) || !PORTAL_ACTIONS.has(request.action) || !isRequestId(request.requestId)) {
            return false;
        }

        if (request.action === 'SEARCH_STUDENT') {
            return typeof request.passportNo === 'string' && request.passportNo.trim().length > 0 && request.passportNo.length <= 64;
        }

        if (request.action === 'READ_APPLY_DOCUMENT') {
            return typeof request.documentKind === 'string'
                && request.documentKind.length <= 40
                && isAllowedApplyDocumentUrl(request.documentUrl);
        }

        if (request.action === 'SAVE_CROPPED_PHOTO') {
            return typeof request.photoBase64 === 'string'
                && request.photoBase64.length <= 15_000_000
                && /^data:image\/(?:jpeg|png);base64,/i.test(request.photoBase64)
                && (request.fileName === undefined || (typeof request.fileName === 'string' && request.fileName.length <= 120));
        }

        if (['CHECK_YOKSIS_DOCUMENT_AUDIT', 'START_YOKSIS_DOCUMENT_AUDIT'].includes(request.action)) {
            return isScanId(request.scanId)
                && (request.action !== 'START_YOKSIS_DOCUMENT_AUDIT'
                    || request.entries === undefined || isAuditTargetEntries(request.entries));
        }
        if (request.action === 'STOP_YOKSIS_DOCUMENT_AUDIT') {
            return isScanId(request.scanId) && Number.isInteger(request.targetTabId) && request.targetTabId >= 0;
        }
        if (request.action === 'CHECK_GOCNET_TRANSFER') {
            return typeof request.applicationNumber === 'string' && /^20\d{2}-\d{2}-\d{5,8}$/.test(request.applicationNumber)
                && (request.phase === undefined || ['history', 'form'].includes(request.phase))
                && (request.attemptId === undefined || /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.attemptId));
        }
        if (request.action === 'LOOKUP_GOCNET_RECORD') {
            if (!hasOnlyLookupGocnetKeys(request)) return false;
            const hasApplicationNumber = 'applicationNumber' in request;
            const hasStudentNumber = 'studentNumber' in request;
            if (!hasApplicationNumber && !hasStudentNumber) return false;
            if (hasApplicationNumber
                && (typeof request.applicationNumber !== 'string' || !/^20\d{2}-\d{2}-\d{5,8}$/.test(request.applicationNumber))) {
                return false;
            }
            if (hasStudentNumber
                && (typeof request.studentNumber !== 'string' || !/^[A-Za-z0-9_-]{4,32}$/.test(request.studentNumber))) {
                return false;
            }
            return true;
        }
        if (request.action === 'YOKSIS_GOCNET_AUTO_SAVE_UPLOAD') {
            return Number.isInteger(request.targetTabId) && request.targetTabId >= 0
                && typeof request.attemptId === 'string'
                && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.attemptId)
                && typeof request.applicationNumber === 'string' && /^20\d{2}-\d{2}-\d{5,8}$/.test(request.applicationNumber)
                && typeof request.pdfSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.pdfSha256)
                && typeof request.pdfBase64 === 'string' && request.pdfBase64.length > 0
                && request.pdfBase64.length <= 12_582_912
                && (request.phoneNational === undefined
                    || (typeof request.phoneNational === 'string' && /^\d{7,10}$/.test(request.phoneNational)))
                && (request.pdfFileName === undefined
                    || (typeof request.pdfFileName === 'string' && request.pdfFileName.length <= 255))
                && (request.existingRecord === undefined || typeof request.existingRecord === 'boolean');
        }
        if (['SAVE_GOCNET_RECORD', 'UPLOAD_GOCNET_DOCUMENT', 'ACK_GOCNET_SAVE', 'ACK_GOCNET_UPLOAD'].includes(request.action)) {
            if (!Number.isInteger(request.targetTabId) || request.targetTabId < 0
                || typeof request.attemptId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.attemptId)) return false;
            if (['ACK_GOCNET_SAVE', 'ACK_GOCNET_UPLOAD'].includes(request.action)) return true;
            if (typeof request.applicationNumber !== 'string' || !/^20\d{2}-\d{2}-\d{5,8}$/.test(request.applicationNumber)) return false;
            if (request.action === 'SAVE_GOCNET_RECORD') return typeof request.studentNumber === 'string' && request.studentNumber.length <= 32
                && typeof request.passportNumber === 'string' && request.passportNumber.length <= 64
                && typeof request.firstName === 'string' && request.firstName.length <= 120
                && typeof request.lastName === 'string' && request.lastName.length <= 120
                && typeof request.phoneNational === 'string' && /^\d{7,10}$/.test(request.phoneNational);
            return typeof request.recordId === 'string' && /^\d{1,12}$/.test(request.recordId)
                && typeof request.pdfSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.pdfSha256)
                && typeof request.pdfBase64 === 'string' && request.pdfBase64.length > 0
                && request.pdfBase64.length <= 12_582_912;
        }

        if (request.action === 'TRANSFER_TO_YOKSIS' && request.lastEntryDate !== undefined
            && !isPastOrTodayIsoDate(request.lastEntryDate)) return false;
        if (request.action === 'FILL_YOKSIS_FORM' || request.action === 'TRANSFER_TO_YOKSIS') {
            return Boolean(request.data) && typeof request.data === 'object' && !Array.isArray(request.data);
        }

        return true;
    }

    function isValidApplyEvent(request) {
        if (!request || typeof request !== 'object' || !APPLY_EVENTS.has(request.action) || !isRequestId(request.requestId)) {
            return false;
        }
        if (request.action === 'OPEN_STUDENT_PROFILE') return isAllowedApplySender(request.profileUrl);
        return true;
    }

    function isValidYoksisAuditEvent(request) {
        if (!request || request.source !== 'YOKSIS_DOCUMENT_AUDIT'
            || !YOKSIS_AUDIT_EVENTS.has(request.action)
            || !isRequestId(request.requestId) || !isScanId(request.scanId)
            || !Number.isInteger(request.portalTabId) || request.portalTabId < 0
            || !request.data || typeof request.data !== 'object' || Array.isArray(request.data)) return false;

        const data = request.data;
        if (request.action === 'YOKSIS_DOCUMENT_AUDIT_PROGRESS') {
            return data.type === 'progress' && isCount(data.completed) && isCount(data.total)
                && isCount(data.remaining) && ['running', 'queue-incomplete'].includes(data.status);
        }
        if (request.action === 'YOKSIS_DOCUMENT_AUDIT_COMPLETE') {
            return data.type === 'complete' && isCount(data.completed) && isCount(data.remaining)
                && ['complete', 'stopped', 'incomplete', 'failed', 'rejected'].includes(data.status)
                && (data.reason === undefined || isBoundedText(data.reason, 80));
        }

        if (data.type !== 'record' || !isCount(data.index) || !isCount(data.total)
            || !data.entry || typeof data.entry !== 'object'
            || !/^\d{4}-\d{2}-\d{7}$/.test(data.entry.applicationNumber || '')
            || !/^\d{8,14}$/.test(data.entry.studentNumber || '')
            || !data.result || typeof data.result !== 'object'
            || !['verified', 'unreadable', 'identity-mismatch'].includes(data.result.status)) return false;

        if (data.result.status !== 'verified') {
            return data.result.status === 'identity-mismatch'
                || (data.result.reason === undefined || isBoundedText(data.result.reason, 80));
        }

        const { identity, applicationStatus, documents } = data.result;
        return identity?.applicationNumber === data.entry.applicationNumber
            && identity?.studentNumber === data.entry.studentNumber
            && isBoundedText(identity?.firstName)
            && isBoundedText(identity?.lastName)
            && isBoundedText(identity?.phone, 40)
            && (identity?.passportNumber === undefined || isBoundedText(identity.passportNumber, 64))
            && isBoundedText(applicationStatus)
            && Array.isArray(documents) && documents.length <= 100
            && documents.every((document) => document && typeof document === 'object'
                && isBoundedText(document.code, 80)
                && isBoundedText(document.name)
                && typeof document.required === 'boolean'
                && isBoundedText(document.note)
                && isBoundedText(document.uploadStatus, 80));
    }

    global.YKN_PORTAL_SECURITY = Object.freeze({
        isAllowedPortalUrl,
        isAllowedApplySender,
        isAllowedApplyDocumentUrl,
        isValidPortalMessage,
        isValidApplyEvent,
        isValidYoksisAuditEvent
    });
})(globalThis);
