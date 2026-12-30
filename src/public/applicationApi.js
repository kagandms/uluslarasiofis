import { synchronizeClock } from '../shared/clock.js';
import { SUPPORTED_LOCALES } from './i18n/messages.js';

async function requestJson(path, { method = 'GET', body } = {}) {
    let response;
    const startedAt = Date.now();
    try {
        response = await fetch(path, {
            method,
            credentials: 'same-origin',
            headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
    } catch {
        throw Object.assign(new Error('Application request could not reach the service.'), { code: 'NETWORK_ERROR' });
    }
    synchronizeClock(response.headers?.get('Date'), { startedAt, receivedAt: Date.now() });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error('Application request failed.');
        error.code = payload.error?.code || 'REQUEST_FAILED';
        error.status = response.status;
        error.requestId = payload.requestId || response.headers?.get('X-Request-Id') || null;
        throw error;
    }
    return payload;
}

/**
 * Reads the application bound to the current HttpOnly owner session.
 * @returns {Promise<object>} Student-safe application fields.
 * @throws {Error} When the session or API request is unavailable.
 */
export async function readCurrentApplication() {
    const payload = await requestJson('/api/public/applications/current');
    return payload.application;
}

/**
 * Reads the satisfaction rating saved for the current owner's application.
 * @returns {Promise<{rating: {rating: number, feedback: string, updated_at: string}|null}>} Saved rating or null.
 */
export async function readCurrentApplicationRating() {
    return requestJson('/api/public/applications/current/rating');
}

/**
 * Saves or updates the owner's application-system rating after submission.
 * @param {{rating: number, feedback: string}} input Star value in half-star steps and optional feedback.
 * @returns {Promise<{rating: {rating: number, feedback: string, updated_at: string}}>} Saved rating.
 */
export async function saveCurrentApplicationRating({ rating, feedback }) {
    return requestJson('/api/public/applications/current/rating', { method: 'POST', body: { rating, feedback } });
}

/**
 * Reads the institution-approved privacy notice required before starting a new application.
 * @returns {Promise<object>} Current five-language notice or an unavailable marker.
 */
export async function readApplicationPrivacyNotice() {
    return requestJson('/api/public/applications/privacy-notice');
}

/**
 * Creates a draft and starts its owner-only session.
 * @param {object} fields Allowlisted contact and application type fields.
 * @returns {Promise<object>} Student-safe new application.
 * @throws {Error} When validation, rate limit, or active-application checks fail.
 */
export async function createApplicationDraft(fields) {
    const payload = await requestJson('/api/public/applications', { method: 'POST', body: fields });
    return payload.application;
}

/**
 * Erişim kodu kurtarma kanallarının (e-posta ve Telegram) durumunu sunucudan okur.
 * @returns {Promise<{email: boolean, telegram: {enabled: boolean, url: string|null}}>} Kurtarma seçenekleri.
 */
export async function readApplicationRecoveryOptions() {
    return requestJson('/api/application-recovery/options');
}

/**
 * Öğrenci numarası ve etkin arayüz diliyle e-posta üzerinden yeni erişim kodu ister.
 * @param {{student_number: string, language?: string}} payload Kurtarma isteği bilgileri.
 * @returns {Promise<{ok: boolean}>} Sunucu yanıtı.
 */
export async function requestApplicationAccessCodeRecoveryByEmail(payload) {
    return requestJson('/api/application-recovery/email', {
        method: 'POST',
        body: payload
    });
}

/**
 * Accesses an existing application from another device using reference and student number.
 * @param {{reference_number: string, student_number: string}} credentials Access credentials.
 * @returns {Promise<object>} Student-safe application object.
 */
export async function accessApplicationWithReference(credentials) {
    const payload = await requestJson('/api/public/applications/access', {
        method: 'POST',
        body: credentials
    });
    return payload.application;
}

/**
 * Saves allowlisted application details through the current owner session.
 * @param {object} fields Application field changes.
 * @returns {Promise<object>} Student-safe updated application.
 * @throws {Error} When validation, origin, session, or draft-state checks fail.
 */
export async function updateCurrentApplication(fields) {
    const payload = await requestJson('/api/public/applications/current', { method: 'PATCH', body: fields });
    return payload.application;
}

/**
 * Saves incomplete owner draft fields through the dedicated autosave route.
 * @param {object} fields Allowlisted application values currently visible in the form.
 * @returns {Promise<object>} Student-safe saved application.
 */
export async function autosaveCurrentApplication(fields) {
    const payload = await requestJson('/api/public/applications/current/autosave', { method: 'PATCH', body: fields });
    return payload.application;
}

/**
 * Accepts the server's current acknowledgement version without a client timestamp.
 * @param {string} version Version returned in the current application DTO.
 * @returns {Promise<object>} Updated student-safe application.
 */
export async function acceptCurrentApplicationDeclaration(version) {
    const payload = await requestJson('/api/public/applications/current/declaration', {
        method: 'POST', body: { accepted: true, version }
    });
    return payload.application;
}

/**
 * Submits the current application selected by the HttpOnly owner session.
 * @param {object} [prefillLog] Optional residence form prefill effectiveness summary.
 * @returns {Promise<object>} Student-safe submitted application.
 * @throws {Error} When readiness, origin, session, or application state is invalid.
 */
export async function submitCurrentApplication(prefillLog) {
    const options = prefillLog
        ? { method: 'POST', body: { prefill_log: prefillLog } }
        : { method: 'POST' };
    const payload = await requestJson('/api/public/applications/current/submit', options);
    return payload.application;
}

/**
 * Records the student's explicit contact responsibility acknowledgement for the current version.
 * @param {string} version Current acknowledgement version returned by the application API.
 * @param {string} [language] Optional active UI locale; falls back to document.documentElement.lang if supported.
 * @returns {Promise<object>} Updated student-safe application.
 * @throws {Error} When the session, contact fields, or acknowledgement version is invalid.
 */
export async function acceptCurrentContactAcknowledgement(version, language) {
    // İstek gövdesine yalnızca geçerli bir arayüz dili varsa isteğe bağlı language alanı eklenir.
    const candidateLanguage = typeof language === 'string' && SUPPORTED_LOCALES.includes(language)
        ? language
        : (language === undefined && typeof document !== 'undefined' && SUPPORTED_LOCALES.includes(document?.documentElement?.lang)
            ? document.documentElement.lang
            : null);
    const body = candidateLanguage
        ? { accepted: true, version, language: candidateLanguage }
        : { accepted: true, version };
    const payload = await requestJson('/api/public/applications/current/contact-acknowledgement', {
        method: 'POST', body
    });
    return payload.application;
}

/**
 * Reads the server-calculated requirements and current document states.
 * @returns {Promise<object>} Student-safe application flags and document requirements.
 * @throws {Error} When the owner session or API request is unavailable.
 */
export async function readCurrentStudentDocumentRequirements() {
    return requestJson('/api/public/applications/current/documents');
}

/**
 * Reads student-safe tracking data for the application bound to the current owner session.
 * @returns {Promise<object>} Student-safe application summary and current document statuses.
 * @throws {Error} When the session or tracking request is unavailable.
 */
export async function readCurrentApplicationTracking() {
    return requestJson('/api/public/applications/current/tracking');
}

/** Reads server-derived replacement-upload hints through the current owner session. */
export async function readCurrentResubmissionEligibility() {
    return requestJson('/api/public/applications/current/documents/resubmission-eligibility');
}

/**
 * Looks up a privacy-minimized online tracking view by its application reference.
 * @param {string} referenceNumber ITU application reference printed after submission.
 * @returns {Promise<object>} Public-safe tracking result without session authority.
 * @throws {Error} When validation, rate limit, or the lookup request fails.
 */
export async function lookupApplicationTracking(referenceNumber) {
    return requestJson('/api/public/applications/tracking-lookup', {
        method: 'POST', body: { reference_number: referenceNumber }
    });
}

/** Looks up the public status of a physical application receipt reference. */
export async function lookupPhysicalApplicationTracking(referenceNumber) {
    return requestJson('/api/public/physical-intakes/tracking-lookup', {
        method: 'POST', body: { tracking_reference: referenceNumber }
    });
}

/**
 * Requests a short-lived direct R2 upload capability for one eligible document code.
 * @param {string} code Current requirement code returned by the server.
 * @param {File} file Browser-selected document file.
 * @returns {Promise<object>} Opaque intent reference and direct upload capability.
 * @throws {Error} When the document metadata or application requirement is invalid.
 */
export async function createStudentDocumentUploadIntent(code, file) {
    return requestJson('/api/public/applications/current/documents/upload-intent', {
        method: 'POST',
        body: { code, filename: file.name, media_type: file.type, byte_size: file.size }
    });
}

/**
 * Finalizes a verified upload intent for the current application owner.
 * @param {string} intentId Opaque owner-bound upload intent returned by the API.
 * @returns {Promise<object>} Student-safe revision state.
 * @throws {Error} When upload verification or ownership checks fail.
 */
export async function finalizeStudentDocumentUpload(intentId) {
    const payload = await requestJson('/api/public/applications/current/documents/finalize', {
        method: 'POST', body: { intent_id: intentId }
    });
    return payload.document;
}

/** Creates a replacement intent using only a stable document code and file metadata. */
export async function createResubmissionUploadIntent(code, file) {
    return requestJson('/api/public/applications/current/documents/resubmission-upload-intent', {
        method: 'POST', body: { code, filename: file.name, media_type: file.type, byte_size: file.size }
    });
}

/** Finalizes a replacement using only its opaque server-issued intent ID. */
export async function finalizeResubmissionUpload(intentId) {
    const payload = await requestJson('/api/public/applications/current/documents/resubmission-finalize', {
        method: 'POST', body: { intent_id: intentId }
    });
    return payload.document;
}

/**
 * Sends one file directly to its short-lived signed R2 capability and reports byte progress.
 * @param {object} upload Signed direct PUT capability returned by the Worker.
 * @param {File} file In-memory browser-selected file.
 * @param {object} options Progress, cancellation, timeout, and test transport options.
 * @returns {Promise<void>} Resolves only for a successful R2 response.
 */
export function putStudentDocumentDirect(upload, file, {
    onProgress = () => {},
    signal,
    timeoutMs = 120000,
    XMLHttpRequestClass = globalThis.XMLHttpRequest
} = {}) {
    return new Promise((resolve, reject) => {
        if (typeof XMLHttpRequestClass !== 'function') {
            reject(Object.assign(new Error('Direct upload is unavailable.'), { code: 'UPLOAD_UNAVAILABLE' }));
            return;
        }
        const request = new XMLHttpRequestClass();
        let isSettled = false;
        const finish = (callback, value) => {
            if (isSettled) return;
            isSettled = true;
            signal?.removeEventListener('abort', abortRequest);
            callback(value);
        };
        const abortRequest = () => request.abort();
        request.open(upload.method, upload.url, true);
        request.withCredentials = false;
        request.timeout = timeoutMs;
        for (const [name, value] of Object.entries(upload.required_headers || {})) request.setRequestHeader(name, value);
        request.upload.addEventListener('progress', (event) => {
            if (event.lengthComputable && event.total > 0) onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
        });
        request.addEventListener('load', () => {
            if (request.status >= 200 && request.status < 300) {
                onProgress(100);
                finish(resolve);
                return;
            }
            const isExpired = request.status === 401 || request.status === 403
                || Date.parse(upload.capability_expires_at || '') <= Date.now();
            finish(reject, Object.assign(new Error('Direct document upload was rejected.'), {
                code: isExpired ? 'UPLOAD_CAPABILITY_EXPIRED' : 'R2_UPLOAD_FAILED'
            }));
        });
        request.addEventListener('error', () => finish(reject, Object.assign(new Error('Direct upload network error.'), { code: 'UPLOAD_NETWORK_ERROR' })));
        request.addEventListener('timeout', () => finish(reject, Object.assign(new Error('Direct upload timed out.'), { code: 'UPLOAD_TIMEOUT' })));
        request.addEventListener('abort', () => finish(reject, Object.assign(new Error('Direct upload cancelled.'), { code: 'UPLOAD_CANCELLED' })));
        if (signal?.aborted) {
            abortRequest();
            return;
        }
        signal?.addEventListener('abort', abortRequest, { once: true });
        request.send(file);
    });
}

/**
 * Removes the current document for a policy code and returns recoverable cleanup state.
 * @param {string} code Student-safe requirement code.
 * @returns {Promise<object>} Cleanup state only.
 */
export async function deleteStudentDocument(code) {
    return requestJson(`/api/public/applications/current/documents/${encodeURIComponent(code)}`, { method: 'DELETE' });
}

/**
 * Reads notification preferences through the current applicant session.
 * @returns {Promise<object>} Notification preference state.
 */
export async function readCurrentNotificationPreferences() {
    return requestJson('/api/public/applications/current/notification-preferences');
}

/**
 * Updates notification preferences through the current applicant session.
 * @param {object} payload Preference update payload.
 * @returns {Promise<object>} Updated preference state.
 */
export async function updateCurrentNotificationPreferences(payload) {
    return requestJson('/api/public/applications/current/notification-preferences', {
        method: 'PUT',
        body: payload
    });
}
