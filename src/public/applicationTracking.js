import { attachReferenceFormatting, parseApplicationReference } from '../shared/applicationReference.js';
import { getRequirementDocumentLabels } from '../shared/missingDocumentMessage.js';
import { formatApplicationTimestamp, hasIntlDateLocale } from '../shared/application-timestamps.js';
import { PUBLIC_MESSAGES, SESSION3_MESSAGES } from './i18n/messages.js';
import { PHYSICAL_RECEIPT_MESSAGES } from './i18n/physical-receipt-messages.js';
import { MISSING_DOCUMENT_MESSAGES } from './i18n/missing-document-messages.js';
import { initializeResubmissionUpload } from './resubmissionUpload.js';
import { PILOT_UX_MESSAGES } from './i18n/pilotUxMessages.js';
import { createApplicationPdfDownloadControl } from '../ui/applicationPdfDownloadControl.js';

function readMessages(locale) {
    const fallback = { ...SESSION3_MESSAGES.tr, ...PUBLIC_MESSAGES.tr, ...PILOT_UX_MESSAGES.tr, ...MISSING_DOCUMENT_MESSAGES.tr };
    const selected = { ...SESSION3_MESSAGES[locale], ...PUBLIC_MESSAGES[locale], ...PILOT_UX_MESSAGES[locale], ...MISSING_DOCUMENT_MESSAGES[locale] };
    return { ...fallback, ...selected };
}

function createTextElement(document, tagName, className, value) {
    const element = document.createElement(tagName);
    if (className) element.className = className;
    element.textContent = value;
    return element;
}

function createLink(document, href, label, className = 'application-button application-button-secondary') {
    const link = document.createElement('a');
    link.href = href;
    link.className = className;
    link.textContent = label;
    return link;
}

function formatDate(value, locale) {
    return formatApplicationTimestamp(value, locale);
}

function formatMigrationDeadlineDdMmYyyy(isoDate) {
    if (typeof isoDate !== 'string') return null;
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}.${match[2]}.${match[1]}` : null;
}

function formatMigrationMissingNotice(withoutDeadline, withDeadline, isoDeadline) {
    const formattedDeadline = formatMigrationDeadlineDdMmYyyy(isoDeadline);
    if (formattedDeadline && typeof withDeadline === 'string') {
        return withDeadline.replace('{deadline}', formattedDeadline);
    }
    return withoutDeadline;
}

function formatMissingDocumentDeadline(isoDate, locale) {
    if (typeof isoDate !== 'string') return '';
    const match = isoDate.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return isoDate.trim();
    const utcDate = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    if (!Number.isFinite(utcDate.valueOf())) return isoDate.trim();
    if (!hasIntlDateLocale(locale || 'tr')) return `${match[3]}.${match[2]}.${match[1]}`;
    try {
        return new Intl.DateTimeFormat(locale || 'tr', {
            dateStyle: 'long',
            timeZone: 'UTC'
        }).format(utcDate);
    } catch {
        return `${match[3]}.${match[2]}.${match[1]}`;
    }
}

function deriveDocumentLabelKey(code) {
    return code === 'passport_identity'
        ? 'documentPassport'
        : `document${code.replace(/(?:^|_)([a-z0-9])/g, (_, ch) => ch.toUpperCase())}`;
}

function resolveMissingDocumentLabel(item, locale, publicMessages) {
    const rawLabel = typeof item?.label === 'string' ? item.label.trim() : '';
    if (locale === 'tr' && rawLabel) return rawLabel;
    if (typeof item?.code === 'string' && item.code.trim()) {
        const key = deriveDocumentLabelKey(item.code.trim());
        if (typeof publicMessages?.[key] === 'string' && publicMessages[key]) {
            return publicMessages[key];
        }
        // Office-only items such as fingerprints have no upload label, but the WhatsApp message names them in 5 languages.
        const sharedLabel = getRequirementDocumentLabels(item.code.trim())?.[locale];
        if (sharedLabel) return sharedLabel;
    }
    return rawLabel || String(item?.code || '');
}

function resolveMissingDocumentStatus(uploadStatus) {
    if (uploadStatus === 'uploaded') {
        return { key: 'missingDocumentsStatusUploaded', tone: 'success', state: 'uploaded' };
    }
    if (uploadStatus === 'pending_scan') {
        return { key: 'missingDocumentsStatusPendingScan', tone: 'pending', state: 'pending_scan' };
    }
    return { key: 'missingDocumentsStatusNotUploaded', tone: 'pending', state: 'not_uploaded' };
}

/**
 * Returns true when a tracking payload contains a renderable `missingDocuments` block.
 * @param {unknown} missingDocuments Missing-documents payload.
 * @returns {boolean}
 */
export function hasMissingDocumentsPayload(missingDocuments) {
    if (!missingDocuments || typeof missingDocuments !== 'object') return false;
    if (!Array.isArray(missingDocuments.documents)) return false;
    return missingDocuments.documents.length > 0 || Boolean(missingDocuments.deadline);
}

/**
 * Returns true when the missing-documents payload contains at least one uploadable online requirement document.
 * @param {unknown} missingDocuments Missing-documents payload.
 * @returns {boolean}
 */
export function hasUploadableMissingDocuments(missingDocuments) {
    if (!hasMissingDocumentsPayload(missingDocuments)) return false;
    return missingDocuments.documents.some(
        (doc) => doc && doc.uploadable === true && typeof doc.code === 'string' && doc.code.trim().length > 0
    );
}

/**
 * Renders the student-portal "Eksik evrak" block for both online and physical tracking views.
 * For authenticated online applications with uploadable requirement documents, mounts the shared
 * resubmission upload control per uploadable code while keeping Göç / Diğer entries office-only.
 * @param {Document} document Owner document.
 * @param {{ documents: Array<{ label: string, code?: string, uploadable?: boolean, uploadStatus?: string }>, deadline?: string|null }} missingDocuments Server payload.
 * @param {string} [locale] Active UI language (`tr`, `en`, `ru`, `tk`, `ar`).
 * @param {object|null} [uploadContext] Owner upload eligibility & callbacks (online owner session only).
 * @returns {HTMLElement}
 */
export function createMissingDocumentsBlock(document, missingDocuments, locale = 'tr', uploadContext = null) {
    const normalizedLocale = Object.hasOwn(MISSING_DOCUMENT_MESSAGES, locale) ? locale : 'tr';
    const msg = MISSING_DOCUMENT_MESSAGES[normalizedLocale] || MISSING_DOCUMENT_MESSAGES.tr;
    const pub = PUBLIC_MESSAGES[normalizedLocale] || PUBLIC_MESSAGES.tr;
    const mergedMessages = uploadContext?.messages
        ? { ...readMessages(normalizedLocale), ...uploadContext.messages }
        : readMessages(normalizedLocale);

    const section = document.createElement('section');
    section.className = 'tracking-feedback tracking-missing-documents-block';
    section.dataset.feedbackType = 'warning';
    section.dataset.missingDocumentsBlock = 'true';
    section.setAttribute('role', 'status');
    section.dir = normalizedLocale === 'ar' ? 'rtl' : 'ltr';
    Object.assign(section.style, { display: 'grid', gap: '0.55rem' });

    const heading = createTextElement(document, 'h3', 'tracking-missing-documents-title', msg.missingDocumentsTitle);
    heading.style.margin = '0';
    const docs = Array.isArray(missingDocuments?.documents) ? missingDocuments.documents : [];
    const findUploadableEligibility = (doc) => {
        if (!doc || doc.uploadable !== true || typeof doc.code !== 'string' || !doc.code.trim()) {
            return null;
        }
        const eligible = uploadContext?.eligibilityByCode?.get(doc.code.trim()) || null;
        if (!eligible || typeof eligible.api?.createResubmissionUploadIntent !== 'function'
            || typeof eligible.api?.finalizeResubmissionUpload !== 'function') {
            return null;
        }
        return eligible;
    };
    const hasAnyUploadable = docs.some((doc) => Boolean(findUploadableEligibility(doc)));

    // With an upload button the student may upload or bring the documents; otherwise they must bring them
    // (owner-approved wording, 2026-12-09).
    const body = createTextElement(document, 'p', 'tracking-missing-documents-body',
        hasAnyUploadable && msg.missingDocumentsBodyWithUpload ? msg.missingDocumentsBodyWithUpload : msg.missingDocumentsBody);
    body.style.margin = '0';
    if (hasAnyUploadable) body.dataset.missingDocReviewNote = 'true';
    section.append(heading, body);

    if (docs.length > 0) {
        const list = document.createElement('ul');
        list.className = 'tracking-missing-documents-list';
        Object.assign(list.style, {
            margin: '0',
            paddingInlineStart: hasAnyUploadable ? '0' : '1.25rem',
            ...(hasAnyUploadable ? { listStyle: 'none', display: 'grid', gap: '0.65rem' } : {})
        });
        docs.forEach((doc) => {
            const eligible = findUploadableEligibility(doc);
            if (eligible) {
                const code = doc.code.trim();
                const statusMeta = resolveMissingDocumentStatus(doc.uploadStatus);
                const itemEl = document.createElement('li');
                itemEl.className = 'tracking-missing-document-item';
                itemEl.dataset.missingDocItem = code;
                itemEl.dataset.missingDocUploadable = 'true';
                itemEl.dataset.missingDocUploadStatus = statusMeta.state;

                const uploadHost = document.createElement('div');
                uploadHost.className = 'tracking-missing-document-upload';
                uploadHost.dataset.missingDocUploadCode = code;

                const existingDoc = uploadContext?.documentsByCode?.get(code) || {};
                const cardRequirement = {
                    ...existingDoc,
                    ...eligible,
                    code,
                    label_key: eligible.label_key || existingDoc.label_key || deriveDocumentLabelKey(code),
                    description_key: eligible.description_key || existingDoc.description_key || '',
                    required: existingDoc.required ?? eligible.required ?? eligible.is_required ?? true
                };
                initializeResubmissionUpload(uploadHost, cardRequirement, eligible.api, {
                    messages: mergedMessages,
                    initialStatusKey: statusMeta.key,
                    initialStatusTone: statusMeta.tone,
                    cardClassName: 'tracking-missing-document-upload-card application-document-card',
                    statusId: `missing-doc-status-${code}`,
                    onComplete: uploadContext.onComplete,
                    onSessionFailure: uploadContext.onSessionFailure,
                    putStudentDocumentDirect: eligible.api.putStudentDocumentDirect
                });
                itemEl.append(uploadHost);
                list.append(itemEl);
                return;
            }
            const label = resolveMissingDocumentLabel(doc, normalizedLocale, pub);
            if (!label) return;
            if (hasAnyUploadable) {
                const itemEl = document.createElement('li');
                itemEl.className = 'tracking-missing-document-item tracking-missing-document-item--office-only';
                itemEl.dataset.missingDocUploadable = 'false';
                itemEl.append(
                    createTextElement(document, 'span', 'tracking-missing-document-label', label),
                    document.createTextNode(' — '),
                    createTextElement(document, 'span', 'tracking-missing-document-office-only', msg.missingDocumentsOfficeOnlyNote)
                );
                itemEl.querySelector('.tracking-missing-document-office-only').dataset.missingDocOfficeOnly = 'true';
                list.append(itemEl);
                return;
            }
            list.append(createTextElement(document, 'li', '', label));
        });
        section.append(list);
    }

    if (typeof missingDocuments?.deadline === 'string' && missingDocuments.deadline.trim()) {
        const deadlineText = formatMissingDocumentDeadline(missingDocuments.deadline, normalizedLocale);
        if (deadlineText) {
            const deadlineEl = document.createElement('p');
            deadlineEl.className = 'tracking-missing-documents-deadline';
            deadlineEl.style.margin = '0';
            const labelEl = createTextElement(document, 'strong', '', `${msg.missingDocumentsDeadlineLabel}: `);
            deadlineEl.append(labelEl, document.createTextNode(deadlineText));
            section.append(deadlineEl);
        }
    }

    const addressEl = document.createElement('p');
    addressEl.className = 'tracking-missing-documents-address';
    addressEl.style.margin = '0';
    const addrLabel = createTextElement(document, 'strong', '', `${msg.missingDocumentsAddressLabel}: `);
    const addrValue = createTextElement(document, 'span', '', msg.missingDocumentsAddressValue);
    addrValue.dir = 'ltr';
    addressEl.append(addrLabel, addrValue);
    section.append(addressEl);

    return section;
}

function appendDetail(document, list, label, value) {
    const term = createTextElement(document, 'dt', '', label);
    const detail = createTextElement(document, 'dd', '', value);
    list.append(term, detail);
}

function createLookupForm(document, state, messages, submitLookup) {
    const form = document.createElement('form');
    const input = document.createElement('input');
    const isSubmitting = state.kind === 'lookupLoading';
    form.className = 'tracking-lookup-form';
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        submitLookup(input.value, studentInput.value);
    });
    input.type = 'text';
    input.disabled = isSubmitting;
    input.name = 'reference_number';
    input.maxLength = 64;
    input.required = true;
    input.autocomplete = 'off';
    input.value = state.referenceNumber;
    input.id = 'tracking-application-reference';
    input.placeholder = 'ITU-26-XXXXXXX';
    attachReferenceFormatting(input);
    input.dir = 'ltr';
    input.setAttribute('aria-label', messages.trackingLookupReferenceLabel);
    input.addEventListener('input', () => {
        if (isSubmitting) return;
        state.referenceNumber = input.value;
        updateStudentField();
    });
    const label = createTextElement(document, 'label', '', messages.trackingLookupReferenceLabel);
    label.htmlFor = input.id;
    const button = document.createElement('button');
    button.type = 'submit';
    button.className = 'application-button application-button-primary';
    button.disabled = isSubmitting;
    button.setAttribute('aria-busy', isSubmitting ? 'true' : 'false');
    button.textContent = isSubmitting ? messages.trackingLoading : messages.trackingLookupSubmit;
    const studentLabel = createTextElement(document, 'label', '', messages.studentNumber);
    const studentInput = document.createElement('input');
    studentInput.type = 'text';
    studentInput.name = 'student_number';
    studentInput.id = 'tracking-student-number';
    studentInput.maxLength = 64;
    studentInput.autocomplete = 'off';
    studentInput.dir = 'ltr';
    studentInput.value = state.studentNumber;
    studentLabel.htmlFor = studentInput.id;
    studentInput.addEventListener('input', () => { if (!isSubmitting) state.studentNumber = studentInput.value; });
    function updateStudentField() {
        // Every lookup needs the student number, including physical receipts.
        const hidden = false;
        studentLabel.hidden = hidden;
        studentInput.hidden = hidden;
        studentInput.required = !hidden;
        studentInput.disabled = hidden || isSubmitting;
    }
    updateStudentField();
    form.append(label, input, studentLabel, studentInput, button);
    return form;
}

function renderLookup(root, state, messages, submitLookup) {
    const document = root.ownerDocument;
    const panel = document.createElement('section');
    panel.className = 'tracking-state tracking-lookup';
    panel.append(
        createTextElement(document, 'h2', '', messages.trackingLookupHeading),
        createTextElement(document, 'p', '', messages.trackingSingleLoginExplanation),
        createLookupForm(document, state, messages, submitLookup)
    );
    const feedbackKey = state.kind === 'notFound' ? 'trackingLookupNotFound'
        : state.kind === 'rateLimited' ? 'trackingLookupRateLimited'
            : state.kind === 'invalidCredentials' ? 'accessInvalidCredentials'
                : state.kind === 'sessionExpired' ? 'resubmissionUploadSessionExpired'
                    : state.kind === 'lookupError' ? 'trackingLookupError' : null;
    if (feedbackKey) {
        const feedback = createTextElement(document, 'p', 'tracking-message tracking-feedback', messages[feedbackKey]);
        feedback.setAttribute('role', 'alert');
        feedback.dataset.feedbackType = state.kind === 'notFound' ? 'warning' : 'error';
        panel.append(feedback);
    }
    root.replaceChildren(panel);
}

function renderDraft(root, messages) {
    const panel = root.ownerDocument.createElement('section');
    panel.className = 'tracking-state';
    panel.append(
        createTextElement(root.ownerDocument, 'h2', '', messages.trackingDraftHeading),
        createTextElement(root.ownerDocument, 'p', '', messages.trackingDraftText),
        createLink(root.ownerDocument, '/basvuru/', messages.trackingReturnToApplication),
        createLink(root.ownerDocument, '/', messages.homeLink)
    );
    root.replaceChildren(panel);
}

function readApplicationStatusLabel(messages, status) {
    return messages[`applicationStatus_${status}`] || messages.trackingStatusUnknown;
}

function createApplicationSummary(document, application, messages, locale) {
    const section = document.createElement('section');
    const details = document.createElement('dl');
    section.className = 'tracking-summary';
    section.append(createTextElement(document, 'h2', '', messages.trackingApplicationDetails));
    details.className = 'tracking-details';
    if (application.reference_number) {
        appendDetail(document, details, messages.trackingLookupReferenceLabel, application.reference_number);
    }
    appendDetail(document, details, messages.studentNumber, application.student_number || '');
    appendDetail(document, details, messages.applicationType, messages[`${application.application_type}Application`] || messages.trackingStatusUnknown);
    appendDetail(document, details, messages.trackingStatusLabel, readApplicationStatusLabel(messages, application.status));
    if (application.rejection_reason) {
        appendDetail(document, details, messages.trackingRejectionReasonLabel, application.rejection_reason);
    }

    const dates = [
        ['created_at', 'trackingCreatedAt'],
        ['updated_at', 'trackingUpdatedAt'],
        ['submitted_at', 'trackingSubmittedAt']
    ];
    dates.forEach(([field, label]) => {
        const value = formatDate(application[field], locale);
        if (!value) return;
        const reason = field === 'updated_at' ? messages[`trackingUpdateReason_${application.update_reason}`] : '';
        appendDetail(document, details, messages[label], reason ? `${value} (${reason})` : value);
    });
    section.append(details);
    return section;
}

/** Tells students whose file is at the Migration Authority to collect the notification the office prints for them. */
function createMigrationPickupNotice(document, status, locale) {
    if (status !== 'sent_to_migration') return null;
    const notice = createTextElement(document, 'p', 'tracking-feedback tracking-migration-pickup-notice',
        readMessages(locale).trackingMigrationPickupNotice);
    notice.dataset.feedbackType = 'info';
    return notice;
}

/** Returns the missing-documents block, or the shorter Göç notice, that must be seen before the application details. */
function createMissingDocumentsAttention(document, application, messages, locale, missingDocUploadContext) {
    if (hasMissingDocumentsPayload(application.missingDocuments)) {
        return createMissingDocumentsBlock(document, application.missingDocuments, locale, missingDocUploadContext);
    }
    if (application.status !== 'sent_to_migration' || application.migration_missing_documents !== true) return null;
    const noticeText = formatMigrationMissingNotice(
        messages.trackingMigrationMissingDocuments,
        messages.trackingMigrationMissingDocumentsWithDeadline,
        application.migration_missing_deadline
    );
    if (!noticeText) return null;
    const notice = createTextElement(document, 'p', 'tracking-feedback tracking-migration-missing-notice', noticeText);
    notice.dataset.feedbackType = 'warning';
    notice.setAttribute('role', 'status');
    return notice;
}

function createDocumentList(document, documents, messages, allowFilename, replacementDocuments, onReplacementComplete, onSessionFailure, replacementCompleted, showOwnerAccessLink, applicationStatus) {
    const section = document.createElement('section');
    const list = document.createElement('ul');
    section.className = 'tracking-documents-section';
    section.append(createTextElement(document, 'h2', '', messages.trackingDocumentsHeading));
    list.className = 'tracking-document-list';

    documents.forEach((item) => {
        const card = document.createElement('li');
        const replacement = replacementDocuments?.find((entry) => entry.code === item.code);
        if (allowFilename && replacement) {
            const cardRequirement = {
                ...item,
                ...replacement,
                required: item.required ?? replacement.required ?? replacement.is_required,
                description_key: replacement.description_key || item.description_key || ''
            };
            initializeResubmissionUpload(card, cardRequirement, replacement.api, {
                messages, onComplete: onReplacementComplete, onSessionFailure,
                putStudentDocumentDirect: replacement.api.putStudentDocumentDirect
            });
            list.append(card);
            return;
        }
        const title = createTextElement(document, 'h3', '', messages[item.label_key] || messages.trackingStatusUnknown);
        // Only checked documents are at the Migration Authority; one uploaded afterwards is still with the office.
        const statusKey = applicationStatus === 'sent_to_migration' && item.status === 'approved'
            ? 'trackingDocumentAtMigration' : `trackingDocumentStatus_${item.status}`;
        const status = createTextElement(document, 'p', 'tracking-document-status', messages[statusKey] || messages.trackingStatusUnknown);
        card.className = 'tracking-document-card';
        card.append(title, status);
        if (item.required) card.append(createTextElement(document, 'span', 'public-document-badge', messages.trackingRequiredBadge));
        if (allowFilename && item.filename) card.append(createTextElement(document, 'p', 'application-document-filename', item.filename));
        if (allowFilename && item.filename && item.code) {
            const preview = createLink(document, `/api/public/applications/current/documents/${encodeURIComponent(item.code)}/preview`, messages.previewDocument || 'Önizle', 'application-button application-button-secondary document-preview-link');
            preview.target = '_blank';
            preview.rel = 'noopener';
            card.append(preview);
        }
        if (item.student_message) {
            card.append(
                createTextElement(document, 'strong', 'tracking-document-message-label', messages.trackingDocumentMessageLabel),
                createTextElement(document, 'p', 'tracking-document-message', item.student_message)
            );
        }
        if (showOwnerAccessLink && item.status === 'resubmission_required') {
            card.append(
                createTextElement(document, 'p', 'tracking-owner-access-note', messages.trackingOwnerAccess),
                createLink(document, '/basvuruya-devam-et/', messages.trackingOwnerAccessLink, 'tracking-owner-access-link')
            );
        }
        const replacementInfo = replacementCompleted?.[item.code];
        if (replacementInfo) {
            const successNotice = document.createElement('div');
            successNotice.className = 'tracking-card-success';
            successNotice.setAttribute('role', 'status');
            successNotice.setAttribute('aria-live', 'polite');
            const successTitle = createTextElement(
                document,
                'p',
                'tracking-card-success-title',
                messages.replacementSuccessUploaded || 'Belge başarıyla yüklendi.'
            );
            const scanStatusLabel = messages.replacementScanStatusLabel || 'Belge durumu';
            const scanStatusWaiting = messages.replacementScanStatusWaiting || 'Yüklendi — ofis tarafından incelenecektir';
            const scanStatusP = createTextElement(
                document,
                'p',
                'tracking-card-scan-status',
                `${scanStatusLabel}: ${scanStatusWaiting}`
            );
            successNotice.append(successTitle, scanStatusP);
            card.append(successNotice);
        }
        list.append(card);
    });
    section.append(list);
    return section;
}

function renderTracking(root, state, locale, submitLookup) {
    const document = root.ownerDocument;
    const messages = readMessages(locale);
    root.className = 'application-tracking';
    if (state.kind === 'loading') {
        root.replaceChildren(createTextElement(document, 'p', 'tracking-message', messages.trackingLoading));
        return;
    }
    if (['lookup', 'lookupLoading', 'notFound', 'rateLimited', 'lookupError', 'invalidCredentials', 'sessionExpired'].includes(state.kind)) {
        renderLookup(root, state, messages, submitLookup);
        return;
    }
    if (state.kind === 'physicalReady') {
        renderPhysicalResult(root, state.payload, locale);
        return;
    }
    if (state.kind === 'error') {
        root.replaceChildren(createTextElement(document, 'p', 'tracking-message', messages.trackingLoadError));
        return;
    }
    if (state.kind === 'draft') {
        renderDraft(root, messages);
        return;
    }
    const missingDocs = state.kind === 'ready' ? state.payload.application.missingDocuments : null;
    const missingDocUploadableCodes = new Set(
        hasUploadableMissingDocuments(missingDocs)
            ? missingDocs.documents
                .filter((doc) => doc?.uploadable === true && typeof doc.code === 'string' && doc.code.trim())
                .map((doc) => doc.code.trim())
            : []
    );
    const missingDocEligibilityByCode = new Map(
        (state.replacementDocuments || [])
            .filter((entry) => entry?.code && missingDocUploadableCodes.has(entry.code))
            .map((entry) => [entry.code, entry])
    );
    const missingDocUploadContext = state.kind === 'ready' && missingDocEligibilityByCode.size > 0
        ? {
            eligibilityByCode: missingDocEligibilityByCode,
            documentsByCode: new Map(
                (state.payload.documents || []).filter((doc) => doc?.code).map((doc) => [doc.code, doc])
            ),
            messages,
            onComplete: state.onReplacementComplete,
            onSessionFailure: state.onSessionFailure
        }
        : null;
    const lowerReplacementDocuments = (state.replacementDocuments || []).filter(
        (entry) => entry?.mode !== 'missing_document_case' && !missingDocUploadableCodes.has(entry?.code)
    );
    // Re-requested documents are asked for above everything else; those already uploadable inside the
    // missing-documents block stay only there, so no document can be uploaded from two places.
    const requestedDocuments = (state.payload.documents || []).filter((item) => !missingDocEligibilityByCode.has(item.code)
        && (item.status === 'resubmission_required' || lowerReplacementDocuments.some((entry) => entry.code === item.code)));
    const remainingDocuments = (state.payload.documents || []).filter((item) => !requestedDocuments.includes(item));
    const summary = createApplicationSummary(document, state.payload.application, messages, locale);
    const applicationPdf = state.kind === 'ready' && state.payload.application.status !== 'draft'
        && typeof state.readPdfApplication === 'function'
        ? createApplicationPdfDownloadControl(document, state.payload.application, messages, '', {
            resolveApplication: state.readPdfApplication
        }) : null;
    const createList = (documents) => createDocumentList(document, documents, messages, state.kind === 'ready',
        lowerReplacementDocuments, state.onReplacementComplete, state.onSessionFailure, state.replacementCompleted,
        state.kind === 'publicReady', state.payload.application.status);
    const content = [];
    if (requestedDocuments.length > 0) {
        const requestedSection = createList(requestedDocuments);
        requestedSection.classList.add('tracking-requested-documents');
        requestedSection.dataset.requestedDocuments = 'true';
        requestedSection.querySelector('h2').textContent = messages.applicationStatus_resubmission_required;
        content.push(requestedSection);
    }
    const missingDocumentsAttention = createMissingDocumentsAttention(
        document, state.payload.application, messages, locale, missingDocUploadContext
    );
    if (missingDocumentsAttention) content.push(missingDocumentsAttention);
    const pickupNotice = createMigrationPickupNotice(document, state.payload.application.status, locale);
    if (pickupNotice) content.push(pickupNotice);
    content.push(summary);
    if (applicationPdf) content.push(applicationPdf);
    if (remainingDocuments.length > 0 || requestedDocuments.length === 0) content.push(createList(remainingDocuments));
    if (state.replacementSuccess) {
        const successNotice = document.createElement('div');
        successNotice.className = 'tracking-success-banner';
        successNotice.setAttribute('role', 'status');
        successNotice.setAttribute('aria-live', 'polite');
        const successText = createTextElement(document, 'p', 'tracking-message tracking-message-success', messages.resubmissionUploadComplete);
        successNotice.append(successText);
        content.unshift(successNotice);
    }
    root.replaceChildren(...content);
}

/**
 * Loads and renders tracking data for the current applicant session.
 * @param {HTMLElement} root Tracking-page mount element.
 * @param {object} api Same-origin credential access, owner tracking, and public status API helpers.
 * @returns {Promise<{kind: string}>} Initial tracking view state.
 */
export async function initializeApplicationTracking(root, api) {
    const document = root.ownerDocument;
    const state = { kind: 'lookup', payload: null, referenceNumber: '', studentNumber: '', replacementDocuments: [], replacementSuccess: false, replacementCompleted: {} };
    const render = () => renderTracking(root, state, document.documentElement.lang || 'tr', submitLookup);
    async function submitLookup(referenceNumber, studentNumber) {
        if (state.kind === 'lookupLoading') return;
        state.studentNumber = studentNumber.trim();
        if (!state.studentNumber) return;
        const submittedReference = normalizeReferenceNumber(referenceNumber);
        const submittedStudentNumber = state.studentNumber;
        state.referenceNumber = submittedReference;
        state.payload = null;
        state.replacementDocuments = [];
        state.replacementSuccess = false;
        state.replacementCompleted = {};
        state.onReplacementComplete = null;
        state.onSessionFailure = null;
        state.kind = 'lookupLoading';
        render();
        try {
            // Both record kinds use ITU-YY-XXXXXXX. The in-person lookup goes first because a miss there is free, while a
            // failed online access counts towards the wrong-attempt limit.
            const inPerson = await findInPersonRecord(api, submittedReference);
            if (inPerson.record) {
                state.payload = inPerson.record;
                state.kind = 'physicalReady';
                render();
                return;
            }
            try {
                await api.accessApplicationWithReference({ reference_number: submittedReference, student_number: submittedStudentNumber });
            } catch (error) {
                // With the in-person lookup down, "wrong number" could be untrue for an in-person code.
                throw inPerson.error && lookupFailureKind(error) === 'invalidCredentials' ? inPerson.error : error;
            }
            await attachMatchingOwnerSession(state, api, submittedReference, render);
            state.studentNumber = '';
            render();
            return;
            state.kind = state.payload.found ? 'publicReady' : 'notFound';
        } catch (error) {
            state.payload = null;
            state.replacementDocuments = [];
            state.kind = lookupFailureKind(error);
        }
        render();
    }
    document.addEventListener('public:locale-changed', render);
    if (new URL(document.defaultView.location.href).searchParams.get('view') === 'current') {
        state.kind = 'loading';
        render();
        try {
            await attachMatchingOwnerSession(state, api, null, render);
        } catch (error) {
            state.payload = null;
            state.replacementDocuments = [];
            state.kind = lookupFailureKind(error);
        }
    }
    render();
    return { get kind() { return state.kind; } };
}

async function findInPersonRecord(api, referenceNumber) {
    if (parseApplicationReference(referenceNumber)?.kind !== 'dated') return { record: null, error: null };
    try {
        const result = await api.lookupPhysicalApplicationTracking(referenceNumber);
        return { record: result.found ? result : null, error: null };
    } catch (error) {
        return { record: null, error };
    }
}

function renderPhysicalResult(root, payload, locale) {
    const document = root.ownerDocument;
    const messages = PHYSICAL_RECEIPT_MESSAGES[locale] || PHYSICAL_RECEIPT_MESSAGES.tr;
    const panel = document.createElement('section');
    panel.className = 'tracking-state physical-tracking-panel';
    const heading = createTextElement(document, 'h2', '', messages.heading);
    panel.append(
        heading,
        createTextElement(document, 'p', '', payload.tracking_reference),
        createTextElement(document, 'p', '', messages[payload.office_status] || messages.error),
        createTextElement(document, 'p', '', payload.application_date)
    );
    const pickupNotice = createMigrationPickupNotice(document, payload.office_status, locale);
    if (pickupNotice) panel.append(pickupNotice);
    if (typeof payload.rejection_reason === 'string' && payload.rejection_reason.trim()) {
        panel.append(createTextElement(document, 'strong', '', messages.rejectionReasonLabel),
            createTextElement(document, 'p', '', payload.rejection_reason));
    }
    if (hasMissingDocumentsPayload(payload.missingDocuments)) {
        heading.after(createMissingDocumentsBlock(document, payload.missingDocuments, locale));
    } else if (payload.office_status === 'sent_to_migration' && payload.migration_missing_documents === true) {
        const noticeText = formatMigrationMissingNotice(
            messages.migrationMissingDocuments,
            messages.migrationMissingDocumentsWithDeadline,
            payload.migration_missing_deadline
        );
        if (noticeText) {
            const notice = createTextElement(document, 'p', 'tracking-feedback tracking-migration-missing-notice', noticeText);
            notice.dataset.feedbackType = 'warning';
            notice.setAttribute('role', 'status');
            heading.after(notice);
        }
    }
    root.replaceChildren(panel);
}

async function attachMatchingOwnerSession(state, api, referenceNumber, render) {
    const ownerPayload = await api.readCurrentApplicationTracking();
    if (referenceNumber && normalizeReferenceNumber(ownerPayload.application?.reference_number) !== normalizeReferenceNumber(referenceNumber)) {
        throw Object.assign(new Error('Application session does not match'), { status: 401 });
    }
    state.payload = ownerPayload;
    state.kind = ownerPayload.application.status === 'draft' ? 'draft' : 'ready';
    state.readPdfApplication = typeof api.readCurrentApplication === 'function'
        ? () => readOwnerApplicationPdfData(api, ownerPayload.application.reference_number)
        : null;
    const shouldLoadEligibility = ownerPayload.application.status === 'resubmission_required'
        || hasUploadableMissingDocuments(ownerPayload.application.missingDocuments);
    if (!shouldLoadEligibility
        || typeof api.readCurrentResubmissionEligibility !== 'function') return;
    const eligibility = await api.readCurrentResubmissionEligibility();
    state.replacementDocuments = (eligibility.documents || []).map((requirement) => ({ ...requirement, api }));
    state.onReplacementComplete = async (code, meta) => {
        state.replacementCompleted = state.replacementCompleted || {};
        const targetCode = code || (state.replacementDocuments?.length === 1 ? state.replacementDocuments[0].code : null);
        if (targetCode) {
            state.replacementCompleted[targetCode] = { scan_status: meta?.scan_status || 'pending' };
        }
        state.payload = await api.readCurrentApplicationTracking();
        state.replacementDocuments = [];
        state.replacementSuccess = true;
        const shouldRefreshEligibility = state.payload.application.status === 'resubmission_required'
            || hasUploadableMissingDocuments(state.payload.application.missingDocuments);
        if (shouldRefreshEligibility) {
            const refreshed = await api.readCurrentResubmissionEligibility();
            state.replacementDocuments = (refreshed.documents || []).map((requirement) => ({ ...requirement, api }));
        }
        render();
    };
    state.onSessionFailure = () => {
        state.kind = 'sessionExpired';
        state.payload = null;
        state.replacementDocuments = [];
        state.replacementCompleted = {};
        state.replacementSuccess = false;
        state.onReplacementComplete = null;
        state.onSessionFailure = null;
        render();
    };
}

function lookupFailureKind(error) {
    if (error?.status === 429 || error?.code === 'RATE_LIMITED') return 'rateLimited';
    if (error?.code === 'INVALID_CREDENTIALS' || error?.code === 'INVALID_ACCESS_CREDENTIALS') return 'invalidCredentials';
    if (error?.status === 401 || error?.code === 'APPLICATION_SESSION_REQUIRED') return 'sessionExpired';
    return 'lookupError';
}

function normalizeReferenceNumber(value) {
    if (typeof value !== 'string') return '';
    return parseApplicationReference(value)?.reference ?? value.trim().toLocaleUpperCase('en-US');
}

/** Reads only the fields required for an owner-authenticated application cover PDF. */
export async function readOwnerApplicationPdfData(api, expectedReference) {
    if (typeof api?.readCurrentApplication !== 'function') {
        throw Object.assign(new Error('Application owner session is unavailable.'), { code: 'APPLICATION_SESSION_REQUIRED' });
    }
    const application = await api.readCurrentApplication();
    if (!application || normalizeReferenceNumber(application.reference_number)
        !== normalizeReferenceNumber(expectedReference)) {
        throw Object.assign(new Error('Application session does not match.'), { code: 'APPLICATION_SESSION_MISMATCH', status: 401 });
    }
    return {
        reference_number: application.reference_number,
        first_name: typeof application.first_name === 'string' ? application.first_name : '',
        last_name: typeof application.last_name === 'string' ? application.last_name : '',
        submitted_at: application.submitted_at ?? null,
        created_at: application.created_at ?? null
    };
}
