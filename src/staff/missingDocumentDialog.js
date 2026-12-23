import {
    buildMissingDocumentMessage,
    resolveDocumentLabelForLanguage
} from '../shared/missingDocumentMessage.js';

const MISSING_DOCUMENTS_BASE = '/api/staff/missing-documents';
const WHATSAPP_WINDOW_NAME = 'itu-whatsapp-web';
const MAX_DOCUMENTS_COUNT = 25;
const MAX_OTHER_TEXT_LENGTH = 500;
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const MISSING_DOCUMENTS_OPEN_ERROR = "Bu kayıtta açık eksik evrak var. Evrak teslim alındı olarak işaretlenmeden Göç'e gönderilemez.";

export const INELIGIBLE_MISSING_DOC_STATUSES = new Set([
    'draft',
    'closed',
    'completed',
    'cancelled',
    'rejected'
]);

const LANGUAGE_OPTIONS = Object.freeze([
    ['tr', 'Türkçe'],
    ['en', 'English'],
    ['ru', 'Русский'],
    ['tk', 'Türkmençe'],
    ['ar', 'العربية']
]);

const LANGUAGE_LABEL_BY_CODE = Object.freeze(Object.fromEntries(LANGUAGE_OPTIONS));

/**
 * Returns true if an online application or physical intake record can open the missing-document dialog.
 * @param {object|null|undefined} record Online application or physical intake object.
 * @returns {boolean}
 */
export function isMissingDocumentsEligible(record) {
    if (!record || typeof record !== 'object') return false;
    if (record.deletion_state || record.deleted_at || record.is_deleted) return false;
    if (record.processing_closed_at || record.legacy_status === 'completed') return false;
    if (INELIGIBLE_MISSING_DOC_STATUSES.has(record.status)) return false;
    return true;
}

/**
 * Formats an ISO or SQLite UTC timestamp as `dd.MM.yyyy HH:mm` in Europe/Istanbul.
 * @param {string|null|undefined} value Timestamp string.
 * @returns {string}
 */
export function formatIstanbulDateTime(value) {
    if (typeof value !== 'string' || !value.trim()) return '—';
    const raw = value.trim();
    const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(raw)
        ? `${raw.replace(' ', 'T')}Z`
        : raw;
    const date = new Date(normalized);
    if (!Number.isFinite(date.valueOf())) return '—';
    const parts = new Intl.DateTimeFormat('tr-TR', {
        timeZone: 'Europe/Istanbul',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
    }).formatToParts(date);
    const read = (type) => parts.find((part) => part.type === type)?.value || '';
    const hour = read('hour') === '24' ? '00' : read('hour');
    return `${read('day')}.${read('month')}.${read('year')} ${hour}:${read('minute')}`;
}

/**
 * Formats a `YYYY-MM-DD` date string as `dd.MM.yyyy`.
 * @param {string|null|undefined} isoDate ISO date string.
 * @returns {string}
 */
export function formatMissingDocDate(isoDate) {
    if (typeof isoDate !== 'string') return '';
    const trimmed = isoDate.trim();
    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? `${match[3]}.${match[2]}.${match[1]}` : trimmed;
}

/**
 * Maps missing-documents API or network errors to clear Turkish staff messages.
 * @param {Error & { status?: number, code?: string }} error Error object.
 * @returns {string}
 */
export function formatMissingDocumentsError(error) {
    const status = error?.status;
    const code = String(error?.code || '');
    if (status === 0 || code === 'NETWORK_ERROR') {
        return 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.';
    }
    if (status === 401 || code === 'UNAUTHORIZED') {
        return 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.';
    }
    if (status === 403 || code === 'CROSS_ORIGIN_REQUEST') {
        return 'Güvenlik doğrulaması başarısız oldu. Sayfayı yenileyip tekrar deneyin.';
    }
    if (code === 'VALIDATION_ERROR') {
        return 'Gönderilen bilgiler geçersiz. Evrak seçimini, dili ve son tarihi kontrol edin.';
    }
    if (code === 'RECORD_NOT_ELIGIBLE') {
        return 'Bu kayıt durumu eksik evrak mesajı için uygun değil.';
    }
    if (code === 'RECORD_NOT_FOUND') {
        return 'Kayıt bulunamadı veya silinmiş.';
    }
    if (code === 'MISSING_DOCUMENTS_UNAVAILABLE' || status === 503) {
        return 'Eksik evrak servisi şu anda kullanılamıyor. Lütfen daha sonra tekrar deneyin.';
    }
    return 'İşlem tamamlanamadı. Lütfen tekrar deneyin.';
}

function resolveFetcher(document, customFetcher) {
    if (typeof customFetcher === 'function') return customFetcher;
    const view = document?.defaultView;
    if (typeof view?.fetch === 'function') return view.fetch.bind(view);
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    return null;
}

async function requestMissingDocumentsJson(fetcher, url, init = {}) {
    if (typeof fetcher !== 'function') {
        throw Object.assign(new Error('Network unavailable'), { status: 0, code: 'NETWORK_ERROR' });
    }
    let response;
    try {
        response = await fetcher(url, { credentials: 'same-origin', ...init });
    } catch {
        throw Object.assign(new Error('Network request failed'), { status: 0, code: 'NETWORK_ERROR' });
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
        throw Object.assign(new Error(payload?.error?.message || 'Request failed'), {
            status: response.status,
            code: payload?.error?.code
        });
    }
    return payload;
}

function createEl(document, tag, className = '', textValue = null) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textValue !== null && textValue !== undefined) node.textContent = String(textValue);
    return node;
}

function formatGocDocumentLabel(doc) {
    if (typeof doc?.label === 'string' && doc.label.trim()) return doc.label.trim();
    const name = String(doc?.name || '').trim();
    const note = String(doc?.note || '').trim();
    const lowerName = name.toLocaleLowerCase('tr-TR');
    if (note && (!name || lowerName === 'diğer belge' || lowerName === 'diğer')) {
        return note;
    }
    if (name && note) return `${name} (${note})`;
    return name || note || 'Belge';
}

function sortHistoryNewestFirst(history) {
    if (!Array.isArray(history)) return [];
    return [...history].sort((a, b) => {
        const tsA = Date.parse(a?.createdAt || '');
        const tsB = Date.parse(b?.createdAt || '');
        const validA = Number.isFinite(tsA) ? tsA : -Infinity;
        const validB = Number.isFinite(tsB) ? tsB : -Infinity;
        return validB - validA;
    });
}

function getPhoneWarningText(phoneStatus) {
    if (!phoneStatus || phoneStatus.ok !== false) return '';
    if (phoneStatus.issue === 'missing') return 'Telefon numarası yok';
    if (phoneStatus.issue === 'no_country_code') return 'Numarada ülke kodu yok — numarayı düzenleyin';
    return 'Telefon numarası geçersiz';
}

function getRecentSendWarning(data, nowMs) {
    const sorted = sortHistoryNewestFirst(data?.history);
    const latest = sorted[0] || null;
    const latestTs = latest ? Date.parse(latest.createdAt) : NaN;
    const recentByTime = Number.isFinite(latestTs)
        && (nowMs - latestTs) < TWENTY_FOUR_HOURS_MS
        && (nowMs - latestTs) >= -60_000;
    if (!data?.recentlySent && !recentByTime) return '';
    const staffName = String(latest?.staffName || data?.openCase?.openedByStaffName || 'bir görevli').trim() || 'bir görevli';
    return `Son 24 saatte ${staffName} mesaj gönderdi`;
}

function getFocusableElements(container) {
    return [...container.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
    )].filter((el) => !el.hidden && !el.closest('[hidden]'));
}

async function copyText(document, text) {
    const view = document?.defaultView;
    const clipboard = view?.navigator?.clipboard || globalThis.navigator?.clipboard;
    if (typeof clipboard?.writeText === 'function') {
        try {
            await clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to execCommand fallback.
        }
    }
    if (typeof document?.execCommand === 'function' && document.body) {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.append(textarea);
        textarea.select();
        try {
            return Boolean(document.execCommand('copy'));
        } catch {
            return false;
        } finally {
            textarea.remove();
        }
    }
    return false;
}

function formatStudentUploadLabel(uploadedAt) {
    if (typeof uploadedAt !== 'string' || !uploadedAt.trim()) return '';
    return `Öğrenci yükledi · ${formatIstanbulDateTime(uploadedAt)}`;
}

function readOpenCaseUploadsByCode(openCase) {
    const map = new Map();
    if (!openCase || !Array.isArray(openCase.documents)) return map;
    for (const doc of openCase.documents) {
        if (doc?.source === 'requirement' && typeof doc.code === 'string' && doc.code.trim()) {
            map.set(doc.code.trim(), doc);
        }
    }
    return map;
}

function listOpenCaseRequirementDocuments(openCase) {
    if (!openCase || !Array.isArray(openCase.documents)) return [];
    const isOnline = openCase.recordKind === 'online';
    return openCase.documents.filter((doc) => (
        doc && typeof doc === 'object'
        && doc.source === 'requirement'
        && typeof doc.code === 'string' && doc.code.trim()
        && (isOnline || Object.prototype.hasOwnProperty.call(doc, 'uploadedAt'))
    ));
}

function createOpenCaseUploadStatusList(document, trackedReqDocs) {
    const list = createEl(document, 'ul', 'staff-missing-doc-uploads');
    list.dataset.missingDocUploads = 'true';
    Object.assign(list.style, { margin: '0', paddingLeft: '1.15rem', flexBasis: '100%' });
    for (const doc of trackedReqDocs) {
        const uploadedText = formatStudentUploadLabel(doc.uploadedAt);
        const item = createEl(
            document,
            'li',
            'staff-missing-doc-upload-item',
            `${doc.label || doc.code} — ${uploadedText || 'Henüz yüklenmedi'}`
        );
        item.dataset.missingDocUploadCode = doc.code;
        item.dataset.missingDocUploaded = uploadedText ? 'true' : 'false';
        list.append(item);
    }
    return list;
}

/**
 * "Evrak teslim alındı" on the record detail: asks once in place, then closes the open case without the message dialog.
 */
function createDetailReceiveControl(document, { recordKind, recordId, fetcher: customFetcher, onUpdated }, history) {
    const wrap = createEl(document, 'div', 'staff-missing-doc-detail-receive');
    const createButton = (label, className, action, onClick) => {
        const node = createEl(document, 'button', className, label);
        node.type = 'button';
        node.dataset.action = action;
        node.addEventListener('click', onClick);
        return node;
    };

    function showInitial(errorText = '') {
        const receiveBtn = createButton(
            'Evrak teslim alındı', 'btn btn-secondary missing-doc-receive-btn', 'detail-receive-missing-documents', showConfirm
        );
        wrap.replaceChildren(receiveBtn);
        if (errorText) {
            const error = createEl(document, 'span', 'staff-missing-doc-detail-receive-error', errorText);
            error.setAttribute('role', 'alert');
            wrap.append(error);
        }
        return receiveBtn;
    }

    function showConfirm() {
        const cancelBtn = createButton('Vazgeç', 'btn btn-secondary', 'cancel-detail-receive-missing-documents', () => showInitial().focus());
        const confirmBtn = createButton('Evet, teslim alındı', 'btn btn-primary', 'confirm-detail-receive-missing-documents', async () => {
            cancelBtn.disabled = true;
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'İşleniyor…';
            let payload;
            try {
                payload = await requestMissingDocumentsJson(
                    resolveFetcher(document, customFetcher),
                    `${MISSING_DOCUMENTS_BASE}/receive`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ recordKind, recordId })
                    }
                );
            } catch (error) {
                showInitial(formatMissingDocumentsError(error)).focus();
                return;
            }
            await onUpdated?.({
                openCase: null,
                lastReceived: payload?.closedAt ? { receivedAt: payload.closedAt, staffName: null } : null,
                history,
                reminder: { dueMark: null, nextMark: null, daysSince: null },
                closed: true
            });
        });
        wrap.replaceChildren(
            createEl(document, 'span', '', 'Eksik evraklar teslim alındı mı? Göç’e gönderim engeli kalkar.'),
            confirmBtn,
            cancelBtn
        );
        cancelBtn.focus();
    }

    showInitial();
    return wrap;
}

/**
 * Builds the record detail banner showing open missing-document state and the latest sent message line.
 * Returns null when there is neither an open case nor message history.
 * @param {Document} document Owner document.
 * @param {object|null|undefined} summaryData Payload from GET /api/staff/missing-documents or detail overlay.
 * @param {{ record?: object|null, queueItem?: object|null, receive?: { recordKind: 'online'|'physical', recordId: string,
 *   fetcher?: typeof fetch, onUpdated?: (data: object) => void|Promise<void> }|null }} [options] Fallback flags from
 *   record/queue row, and the target of the "Evrak teslim alındı" button (no button without it).
 * @returns {HTMLDivElement|null}
 */
export function createMissingDocumentDetailBanner(document, summaryData, options = {}) {
    const openCase = summaryData?.openCase || null;
    const history = sortHistoryNewestFirst(summaryData?.history);
    const latestMessage = history[0] || summaryData?.lastMessage || null;
    // A fresh missing-documents summary (it carries `openCase`, null once received) is authoritative; the queue row and
    // record flags are only a fallback before it loads. Otherwise a stale queue row kept the "Eksik evrak açık" banner
    // after "Evrak teslim alındı" (seen locally on 2026-12-09).
    const hasFreshSummary = Boolean(summaryData) && Object.prototype.hasOwnProperty.call(summaryData, 'openCase');
    const isOpen = hasFreshSummary
        ? Boolean(openCase)
        : Boolean(
            summaryData?.missingDocumentOpen
            || options.record?.missingDocumentOpen
            || options.queueItem?.missingDocumentOpen
        );
    const reminder = hasFreshSummary
        ? (summaryData.reminder?.dueMark != null ? summaryData.reminder : null)
        : (options.queueItem?.missingDocumentReminder || options.record?.missingDocumentReminder || null);

    // While a new request is open, the earlier receipt would read as if the current one had arrived.
    const lastReceived = !isOpen && summaryData?.lastReceived?.receivedAt ? summaryData.lastReceived : null;

    if (!isOpen && !latestMessage && !reminder && !lastReceived) {
        return null;
    }

    const banner = createEl(document, 'div', 'staff-missing-doc-detail-banner');
    banner.dataset.missingDocDetailBanner = 'true';

    const trackedReqDocs = isOpen ? listOpenCaseRequirementDocuments(openCase) : [];
    const hasStudentUploads = trackedReqDocs.some((doc) => typeof doc.uploadedAt === 'string' && doc.uploadedAt.trim());

    if (isOpen) {
        const openBadge = createEl(
            document,
            'span',
            'staff-missing-doc-badge staff-missing-doc-badge--open',
            'Eksik evrak açık'
        );
        openBadge.dataset.missingDocState = 'open';
        banner.append(openBadge);
    }

    if (hasStudentUploads) {
        const uploadedBadge = createEl(
            document,
            'span',
            'staff-missing-doc-badge staff-missing-doc-badge--uploaded',
            'Öğrenci yükledi'
        );
        uploadedBadge.dataset.missingDocStudentUploaded = 'true';
        banner.append(uploadedBadge);
    }

    if (reminder?.dueMark != null) {
        const remBadge = createEl(
            document,
            'span',
            'staff-missing-doc-badge staff-missing-doc-badge--reminder',
            `Hatırlat · ${reminder.dueMark}. gün`
        );
        remBadge.dataset.missingDocBadge = 'reminder';
        banner.append(remBadge);
    }

    if (lastReceived) {
        const receivedBadge = createEl(
            document,
            'span',
            'staff-missing-doc-badge staff-missing-doc-badge--uploaded',
            ['Eksik evrak teslim alındı', formatIstanbulDateTime(lastReceived.receivedAt), lastReceived.staffName]
                .filter(Boolean).join(' · ')
        );
        receivedBadge.dataset.missingDocState = 'received';
        banner.append(receivedBadge);
    }

    if (latestMessage) {
        const formattedTime = formatIstanbulDateTime(latestMessage.createdAt);
        const staffName = String(latestMessage.staffName || '—').trim() || '—';
        const docCount = Number.isFinite(Number(latestMessage.documentCount))
            ? Number(latestMessage.documentCount)
            : (Array.isArray(latestMessage.documents) ? latestMessage.documents.length : 0);
        const line = createEl(
            document,
            'p',
            'staff-missing-doc-last-message',
            `Son eksik evrak mesajı: ${formattedTime} · ${staffName} · ${docCount} evrak`
        );
        line.dataset.missingDocLastMessage = 'true';
        banner.append(line);
    }

    if (trackedReqDocs.length > 0) {
        banner.append(createOpenCaseUploadStatusList(document, trackedReqDocs));
    }

    if (isOpen && options.receive) {
        banner.append(createDetailReceiveControl(document, options.receive, history));
    }

    return banner;
}

/**
 * Opens the accessible "Eksik evrak mesajı gönder" dialog for an online or physical record.
 * @param {Document} document Owner document.
 * @param {{
 *   recordKind: 'online'|'physical',
 *   recordId: string,
 *   trigger?: HTMLElement|null,
 *   fetcher?: typeof fetch,
 *   nowMs?: number,
 *   onEditPhone?: (() => void)|null,
 *   onUpdated?: ((data: object) => void|Promise<void>)|null
 * }} options Dialog configuration and callbacks.
 * @returns {{ dialog: HTMLDialogElement, ready: Promise<void>, close: () => void }}
 */
export function openMissingDocumentDialog(document, options) {
    const {
        recordKind,
        recordId,
        trigger = null,
        fetcher: customFetcher,
        nowMs = Date.now(),
        onEditPhone = null,
        onUpdated = null
    } = options;

    const fetcher = resolveFetcher(document, customFetcher);
    const win = document.defaultView || (typeof window !== 'undefined' ? window : null);

    document.querySelectorAll('.missing-doc-dialog').forEach((existing) => {
        if (existing.open && typeof existing.close === 'function') existing.close();
        existing.remove();
    });

    const returnFocusTo = (trigger && typeof trigger.focus === 'function')
        ? trigger
        : (document.activeElement && typeof document.activeElement.focus === 'function' ? document.activeElement : null);

    const dialog = createEl(document, 'dialog', 'missing-doc-dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'missing-doc-dialog-title');

    const card = createEl(document, 'div', 'missing-doc-card');
    const header = createEl(document, 'div', 'missing-doc-header');
    const headerMain = createEl(document, 'div', 'missing-doc-header-main');
    const title = createEl(document, 'h3', 'missing-doc-title', 'Eksik evrak mesajı gönder');
    title.id = 'missing-doc-dialog-title';
    const subtitle = createEl(document, 'p', 'missing-doc-subtitle', '');
    subtitle.dataset.missingDocRecordHeader = 'true';
    headerMain.append(title, subtitle);

    const topCloseBtn = createEl(document, 'button', 'btn btn-outline missing-doc-close-icon', '×');
    topCloseBtn.type = 'button';
    topCloseBtn.dataset.action = 'close-missing-documents-dialog';
    topCloseBtn.setAttribute('aria-label', 'Pencereyi kapat');
    header.append(headerMain, topCloseBtn);

    const body = createEl(document, 'div', 'missing-doc-body');
    const footer = createEl(document, 'div', 'missing-doc-footer');
    const footerActions = createEl(document, 'div', 'missing-doc-footer-actions');
    footer.append(footerActions);

    card.append(header, body, footer);
    dialog.append(card);
    document.body.append(dialog);

    const state = {
        loading: true,
        loadError: '',
        data: null,
        sending: false,
        receiving: false,
        confirmingReceive: false,
        closed: false,
        actionError: '',
        actionSuccess: '',
        sentResult: null,
        selectedGocIndices: new Set(),
        selectedReqCodes: new Set(),
        otherChecked: false,
        otherText: '',
        deadline: '',
        language: 'tr'
    };

    function isBusy() {
        return state.sending || state.receiving;
    }

    function close(restoreFocus = true) {
        if (state.closed || isBusy()) return;
        state.closed = true;
        dialog.removeEventListener('keydown', onKeydown);
        dialog.removeEventListener('cancel', onCancel);
        dialog.removeEventListener('click', onBackdropClick);
        if (dialog.open && typeof dialog.close === 'function') {
            dialog.close();
        } else {
            dialog.removeAttribute('open');
        }
        dialog.remove();
        if (restoreFocus && returnFocusTo && returnFocusTo.isConnected && typeof returnFocusTo.focus === 'function') {
            returnFocusTo.focus();
        }
    }

    function onCancel(event) {
        event.preventDefault();
        close(true);
    }

    function onBackdropClick(event) {
        if (event.target === dialog) {
            close(true);
        }
    }

    function onKeydown(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close(true);
            return;
        }
        if (event.key === 'Tab') {
            const focusables = getFocusableElements(dialog);
            if (focusables.length === 0) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (event.shiftKey) {
                if (document.activeElement === first || !dialog.contains(document.activeElement)) {
                    event.preventDefault();
                    last.focus();
                }
            } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    function buildSelectedDocuments() {
        const docs = [];
        const gocList = Array.isArray(state.data?.gocDocuments) ? state.data.gocDocuments : [];
        gocList.forEach((doc, index) => {
            if (state.selectedGocIndices.has(index)) {
                docs.push({ source: 'goc', label: formatGocDocumentLabel(doc) });
            }
        });
        const reqList = Array.isArray(state.data?.requirementDocuments) ? state.data.requirementDocuments : [];
        reqList.forEach((doc) => {
            if (doc?.code && state.selectedReqCodes.has(doc.code)) {
                docs.push({
                    source: 'requirement',
                    code: doc.code,
                    label: doc.labels?.tr || doc.code
                });
            }
        });
        return docs;
    }

    function buildPreviewBulletLabels() {
        const docs = buildSelectedDocuments();
        const otherText = state.otherChecked
            ? state.otherText.replace(/\r\n/g, '\n').trim()
            : '';
        if (otherText) {
            const alreadyIncluded = docs.some((item) => item.source === 'other' && item.label === otherText);
            if (!alreadyIncluded) {
                docs.push({ source: 'other', label: otherText });
            }
        }
        return docs
            .map((doc) => resolveDocumentLabelForLanguage(doc, state.language))
            .filter(Boolean);
    }

    function updatePreviewElement(previewEl) {
        if (!previewEl) return;
        previewEl.replaceChildren();
        previewEl.append(createEl(document, 'h4', '', 'Mesaj önizlemesi'));

        const langLabel = LANGUAGE_LABEL_BY_CODE[state.language] || state.language;
        const deadlineLabel = state.deadline ? formatMissingDocDate(state.deadline) : 'Belirtilmedi (en kısa sürede)';
        previewEl.append(createEl(
            document,
            'p',
            'missing-doc-preview-meta',
            `Dil: ${langLabel} · Son tarih: ${deadlineLabel}`
        ));

        const bulletLabels = buildPreviewBulletLabels();
        if (bulletLabels.length === 0) {
            previewEl.append(createEl(document, 'p', 'missing-doc-preview-note', 'Henüz evrak seçilmedi.'));
            return;
        }

        const previewText = buildMissingDocumentMessage({
            language: state.language,
            fullName: state.data?.record?.fullName || '',
            documents: bulletLabels,
            deadline: state.deadline ? state.deadline : null,
            applicationCode: state.data?.record?.applicationCode || ''
        });
        const previewPre = createEl(document, 'pre', 'missing-doc-preview-text', previewText);
        previewPre.dataset.missingDocPreviewText = 'true';
        previewPre.dir = state.language === 'ar' ? 'rtl' : 'auto';
        previewEl.append(previewPre);
    }

    function renderHistorySection() {
        const section = createEl(document, 'section', 'missing-doc-history');
        section.dataset.missingDocHistory = 'true';
        section.append(createEl(document, 'h4', '', 'Gönderim geçmişi'));
        const items = sortHistoryNewestFirst(state.data?.history);
        if (items.length === 0) {
            section.append(createEl(document, 'p', 'missing-doc-preview-note', 'Henüz eksik evrak mesajı gönderilmedi.'));
            return section;
        }
        const openCase = state.data?.openCase || null;
        const openUploadsByCode = readOpenCaseUploadsByCode(openCase);
        const list = createEl(document, 'ul', 'missing-doc-history-list');
        for (const item of items) {
            const li = createEl(document, 'li', 'missing-doc-history-item');
            const timeText = formatIstanbulDateTime(item.createdAt);
            const staffName = item.staffName || '—';
            const langLabel = LANGUAGE_LABEL_BY_CODE[item.language] || item.language || '—';
            const docCount = Number.isFinite(Number(item.documentCount))
                ? Number(item.documentCount)
                : (Array.isArray(item.documents) ? item.documents.length : 0);

            li.append(createEl(
                document,
                'div',
                'missing-doc-history-meta',
                `${timeText} · ${staffName} · ${langLabel} · ${docCount} evrak`
            ));

            const isOpenCaseItem = Boolean(openCase?.id && item.caseId === openCase.id);
            const docLabels = Array.isArray(item.documents)
                ? item.documents.map((doc) => {
                    if (!doc?.label) return '';
                    if (isOpenCaseItem && doc.source === 'requirement' && doc.code) {
                        const uploadedText = formatStudentUploadLabel(openUploadsByCode.get(doc.code)?.uploadedAt);
                        if (uploadedText) return `${doc.label} (${uploadedText})`;
                    }
                    return doc.label;
                }).filter(Boolean)
                : [];
            if (typeof item.otherText === 'string' && item.otherText.trim()) {
                docLabels.push(`Diğer: ${item.otherText.trim()}`);
            }
            if (item.deadline) {
                docLabels.push(`Son tarih: ${formatMissingDocDate(item.deadline)}`);
            }
            if (docLabels.length > 0) {
                li.append(createEl(document, 'div', 'missing-doc-history-docs', docLabels.join(', ')));
            }
            list.append(li);
        }
        section.append(list);
        return section;
    }

    function render() {
        body.replaceChildren();
        footerActions.replaceChildren();
        topCloseBtn.disabled = isBusy();

        const record = state.data?.record;
        subtitle.textContent = record
            ? [record.fullName, record.applicationCode].filter(Boolean).join(' · ')
            : '';

        const closeBtn = createEl(document, 'button', 'btn btn-secondary', 'Kapat');
        closeBtn.type = 'button';
        closeBtn.dataset.action = 'close-missing-documents-dialog';
        closeBtn.disabled = isBusy();
        closeBtn.addEventListener('click', () => close(true));

        if (state.loading) {
            body.append(createEl(document, 'p', '', 'Eksik evrak bilgileri yükleniyor…'));
            footerActions.append(closeBtn);
            return;
        }

        if (state.loadError && !state.data) {
            const errBox = createEl(document, 'p', 'missing-doc-banner missing-doc-banner--error', state.loadError);
            errBox.setAttribute('role', 'alert');
            body.append(errBox);
            const retryBtn = createEl(document, 'button', 'btn btn-primary', 'Tekrar dene');
            retryBtn.type = 'button';
            retryBtn.dataset.action = 'retry-missing-documents-load';
            retryBtn.addEventListener('click', () => { void loadData(); });
            footerActions.append(closeBtn, retryBtn);
            return;
        }

        const data = state.data;
        if (!data) {
            footerActions.append(closeBtn);
            return;
        }

        const openUploadsByCode = readOpenCaseUploadsByCode(data.openCase);
        if (data.openCase) {
            const openRow = createEl(document, 'div', 'staff-missing-doc-name-wrap');
            const openBadge = createEl(document, 'span', 'staff-missing-doc-badge staff-missing-doc-badge--open', 'Eksik evrak açık');
            openBadge.dataset.missingDocState = 'open';
            openRow.append(openBadge);
            if (data.reminder?.dueMark != null) {
                const remBadge = createEl(
                    document,
                    'span',
                    'staff-missing-doc-badge staff-missing-doc-badge--reminder',
                    `Hatırlat · ${data.reminder.dueMark}. gün`
                );
                openRow.append(remBadge);
            }
            body.append(openRow);

            const openReqDocs = listOpenCaseRequirementDocuments(data.openCase);
            if (openReqDocs.length > 0) {
                const summaryBox = createEl(document, 'section', 'missing-doc-preview');
                summaryBox.dataset.missingDocOpenSummary = 'true';
                summaryBox.append(
                    createEl(document, 'h4', '', 'Açık eksik evrak yükleme durumu'),
                    createOpenCaseUploadStatusList(document, openReqDocs)
                );
                body.append(summaryBox);
            }
        }

        const phoneWarningText = getPhoneWarningText(data.phoneStatus);
        if (phoneWarningText) {
            const phoneBanner = createEl(document, 'div', 'missing-doc-banner missing-doc-banner--error');
            phoneBanner.setAttribute('role', 'alert');
            phoneBanner.dataset.missingDocPhoneWarning = 'true';
            phoneBanner.append(createEl(document, 'span', '', phoneWarningText));
            if (typeof onEditPhone === 'function') {
                const editPhoneBtn = createEl(document, 'button', 'btn btn-secondary', 'Telefonu düzenle');
                editPhoneBtn.type = 'button';
                editPhoneBtn.dataset.action = 'missing-doc-edit-phone';
                editPhoneBtn.disabled = isBusy();
                editPhoneBtn.addEventListener('click', () => {
                    close(false);
                    onEditPhone();
                });
                phoneBanner.append(editPhoneBtn);
            }
            body.append(phoneBanner);
        }

        const recentWarning = getRecentSendWarning(data, nowMs);
        if (recentWarning) {
            const recentBanner = createEl(document, 'p', 'missing-doc-banner missing-doc-banner--warning', recentWarning);
            recentBanner.setAttribute('role', 'status');
            recentBanner.dataset.missingDocRecentWarning = 'true';
            body.append(recentBanner);
        }

        const previewBox = createEl(document, 'div', 'missing-doc-preview');
        previewBox.dataset.missingDocPreview = 'true';

        // Group 1: Göç'ün istediği
        const gocGroup = createEl(document, 'fieldset', 'missing-doc-group');
        gocGroup.dataset.missingDocGroup = 'goc';
        gocGroup.append(createEl(document, 'legend', '', "Göç'ün istediği"));
        if (typeof data.gocNote === 'string' && data.gocNote.trim()) {
            const noteInfo = createEl(document, 'p', 'missing-doc-info', `Göç notu: ${data.gocNote.trim()}`);
            noteInfo.dataset.missingDocGocNote = 'true';
            gocGroup.append(noteInfo);
        }
        if (typeof data.gocDeadline === 'string' && data.gocDeadline.trim()) {
            const deadlineInfo = createEl(
                document,
                'p',
                'missing-doc-info',
                `Göç son tarihi: ${formatMissingDocDate(data.gocDeadline)}`
            );
            deadlineInfo.dataset.missingDocGocDeadline = 'true';
            gocGroup.append(deadlineInfo);
        }
        const gocDocs = Array.isArray(data.gocDocuments) ? data.gocDocuments : [];
        if (gocDocs.length === 0) {
            gocGroup.append(createEl(document, 'p', 'missing-doc-preview-note', 'Göç İdaresi tarafından kayıtlı eksik belge yok.'));
        } else {
            const gocList = createEl(document, 'div', 'missing-doc-checkbox-list');
            gocDocs.forEach((doc, index) => {
                const labelText = formatGocDocumentLabel(doc);
                const label = createEl(document, 'label', 'missing-doc-checkbox-item');
                const checkbox = createEl(document, 'input');
                checkbox.type = 'checkbox';
                checkbox.checked = state.selectedGocIndices.has(index);
                checkbox.disabled = isBusy();
                checkbox.dataset.source = 'goc';
                checkbox.dataset.gocIndex = String(index);
                checkbox.value = labelText;
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) state.selectedGocIndices.add(index);
                    else state.selectedGocIndices.delete(index);
                    updatePreviewElement(previewBox);
                });
                label.append(checkbox, createEl(document, 'span', '', labelText));
                gocList.append(label);
            });
            gocGroup.append(gocList);
        }
        body.append(gocGroup);

        // Group 2: Öğrencinin evrakları
        const reqGroup = createEl(document, 'fieldset', 'missing-doc-group');
        reqGroup.dataset.missingDocGroup = 'requirement';
        reqGroup.append(createEl(document, 'legend', '', 'Öğrencinin evrakları'));
        const reqDocs = Array.isArray(data.requirementDocuments) ? data.requirementDocuments : [];
        if (reqDocs.length === 0) {
            reqGroup.append(createEl(document, 'p', 'missing-doc-preview-note', 'Listelenecek öğrenci evrağı yok.'));
        } else {
            const reqList = createEl(document, 'div', 'missing-doc-checkbox-list');
            reqDocs.forEach((doc) => {
                const labelText = doc.labels?.tr || doc.code;
                const label = createEl(document, 'label', 'missing-doc-checkbox-item');
                const checkbox = createEl(document, 'input');
                checkbox.type = 'checkbox';
                checkbox.checked = state.selectedReqCodes.has(doc.code);
                checkbox.disabled = isBusy();
                checkbox.dataset.source = 'requirement';
                checkbox.dataset.docCode = doc.code;
                checkbox.value = doc.code;
                checkbox.addEventListener('change', () => {
                    if (checkbox.checked) state.selectedReqCodes.add(doc.code);
                    else state.selectedReqCodes.delete(doc.code);
                    updatePreviewElement(previewBox);
                });
                label.append(checkbox, createEl(document, 'span', '', labelText));
                const uploadedText = formatStudentUploadLabel(openUploadsByCode.get(doc.code)?.uploadedAt);
                if (uploadedText) {
                    const badge = createEl(
                        document,
                        'span',
                        'staff-missing-doc-badge staff-missing-doc-badge--uploaded',
                        uploadedText
                    );
                    badge.dataset.missingDocUploadedBadge = doc.code;
                    label.append(badge);
                }
                reqList.append(label);
            });
            reqGroup.append(reqList);
        }
        body.append(reqGroup);

        // Group 3: Diğer
        const otherGroup = createEl(document, 'fieldset', 'missing-doc-group');
        otherGroup.dataset.missingDocGroup = 'other';
        otherGroup.append(createEl(document, 'legend', '', 'Diğer'));

        const otherCheckLabel = createEl(document, 'label', 'missing-doc-checkbox-item');
        const otherCheckbox = createEl(document, 'input');
        otherCheckbox.type = 'checkbox';
        otherCheckbox.checked = state.otherChecked;
        otherCheckbox.disabled = isBusy();
        otherCheckbox.dataset.action = 'toggle-missing-doc-other';
        otherCheckLabel.append(otherCheckbox, createEl(document, 'span', '', 'Diğer'));

        const otherWrap = createEl(document, 'div', 'missing-doc-other-wrap');
        const otherTextarea = createEl(document, 'textarea', 'glass-input');
        otherTextarea.rows = 3;
        otherTextarea.maxLength = MAX_OTHER_TEXT_LENGTH;
        otherTextarea.placeholder = 'İsteğe bağlı serbest metin (en fazla 500 karakter)';
        otherTextarea.value = state.otherText;
        otherTextarea.disabled = isBusy();
        otherTextarea.dataset.missingDocOtherText = 'true';
        otherTextarea.setAttribute('aria-label', 'Diğer eksik evrak açıklaması');

        const counter = createEl(
            document,
            'span',
            'missing-doc-counter',
            `${state.otherText.length}/${MAX_OTHER_TEXT_LENGTH}`
        );
        counter.dataset.missingDocOtherCounter = 'true';

        otherCheckbox.addEventListener('change', () => {
            state.otherChecked = otherCheckbox.checked;
            if (state.otherChecked) otherTextarea.focus();
            updatePreviewElement(previewBox);
        });
        otherTextarea.addEventListener('input', () => {
            state.otherText = otherTextarea.value;
            counter.textContent = `${state.otherText.length}/${MAX_OTHER_TEXT_LENGTH}`;
            if (state.otherText.trim() && !state.otherChecked) {
                state.otherChecked = true;
                otherCheckbox.checked = true;
            }
            updatePreviewElement(previewBox);
        });

        otherWrap.append(otherCheckLabel, otherTextarea, counter);
        otherGroup.append(otherWrap);
        body.append(otherGroup);

        // Deadline & Language
        const controlsRow = createEl(document, 'div', 'missing-doc-controls-row');

        const deadlineField = createEl(document, 'div', 'missing-doc-field');
        const deadlineLabel = createEl(document, 'label', '', 'Son teslim tarihi');
        deadlineLabel.htmlFor = 'missing-doc-deadline';
        const deadlineInput = createEl(document, 'input', 'glass-input');
        deadlineInput.type = 'date';
        deadlineInput.id = 'missing-doc-deadline';
        deadlineInput.value = state.deadline;
        deadlineInput.disabled = isBusy();
        deadlineInput.dataset.missingDocDeadline = 'true';
        const onDeadlineChange = () => {
            state.deadline = deadlineInput.value;
            updatePreviewElement(previewBox);
        };
        deadlineInput.addEventListener('input', onDeadlineChange);
        deadlineInput.addEventListener('change', onDeadlineChange);
        deadlineField.append(deadlineLabel, deadlineInput);

        const langField = createEl(document, 'div', 'missing-doc-field');
        const langLabel = createEl(document, 'label', '', 'Mesaj dili');
        langLabel.htmlFor = 'missing-doc-language';
        const langSelect = createEl(document, 'select', 'glass-input');
        langSelect.id = 'missing-doc-language';
        langSelect.disabled = isBusy();
        langSelect.dataset.missingDocLanguage = 'true';
        for (const [code, label] of LANGUAGE_OPTIONS) {
            const opt = createEl(document, 'option', '', label);
            opt.value = code;
            opt.selected = code === state.language;
            langSelect.append(opt);
        }
        langSelect.addEventListener('change', () => {
            state.language = langSelect.value;
            updatePreviewElement(previewBox);
        });
        langField.append(langLabel, langSelect);

        controlsRow.append(deadlineField, langField);
        body.append(controlsRow);

        // Preview
        updatePreviewElement(previewBox);
        body.append(previewBox);

        // Sent message result (if just sent)
        if (state.sentResult) {
            const sentBox = createEl(document, 'div', 'missing-doc-sent-result');
            sentBox.dataset.missingDocSentResult = 'true';
            sentBox.setAttribute('role', 'status');
            sentBox.append(createEl(document, 'h4', '', 'Oluşturulan mesaj metni'));
            const sentPre = createEl(document, 'pre', 'missing-doc-sent-text', state.sentResult.text || '');
            sentPre.dataset.missingDocSentText = 'true';
            sentBox.append(sentPre);

            const sentActions = createEl(document, 'div', 'missing-doc-sent-actions');
            const copyBtn = createEl(document, 'button', 'btn btn-secondary', 'Metni kopyala');
            copyBtn.type = 'button';
            copyBtn.dataset.action = 'copy-missing-doc-text';
            copyBtn.addEventListener('click', async () => {
                const ok = await copyText(document, state.sentResult?.text || '');
                copyBtn.textContent = ok ? 'Kopyalandı' : 'Kopyalanamadı';
            });
            sentActions.append(copyBtn);

            if (state.sentResult.whatsappHref) {
                const waLink = createEl(document, 'a', 'btn btn-secondary', 'WhatsApp’ta tekrar aç');
                waLink.href = state.sentResult.whatsappHref;
                waLink.target = '_blank';
                waLink.rel = 'noopener noreferrer';
                waLink.dataset.action = 'open-whatsapp-link';
                sentActions.append(waLink);
            }
            sentBox.append(sentActions);
            body.append(sentBox);
        }

        if (state.actionError) {
            const errEl = createEl(document, 'p', 'missing-doc-banner missing-doc-banner--error', state.actionError);
            errEl.setAttribute('role', 'alert');
            errEl.dataset.missingDocError = 'true';
            body.append(errEl);
        }

        if (state.actionSuccess) {
            const okEl = createEl(document, 'p', 'missing-doc-banner missing-doc-banner--success', state.actionSuccess);
            okEl.setAttribute('role', 'status');
            okEl.dataset.missingDocSuccess = 'true';
            body.append(okEl);
        }

        if (state.confirmingReceive && data.openCase) {
            const confirmBox = createEl(document, 'div', 'missing-doc-receive-confirm');
            confirmBox.dataset.missingDocReceiveConfirm = 'true';
            confirmBox.append(createEl(
                document,
                'span',
                '',
                'Eksik evraklar teslim alındı olarak işaretlensin mi? Göç’e gönderim engeli kaldırılacaktır.'
            ));
            const confirmActions = createEl(document, 'div', 'missing-doc-receive-confirm-actions');
            const cancelReceiveBtn = createEl(document, 'button', 'btn btn-secondary', 'Vazgeç');
            cancelReceiveBtn.type = 'button';
            cancelReceiveBtn.dataset.action = 'cancel-receive-missing-documents';
            cancelReceiveBtn.disabled = isBusy();
            cancelReceiveBtn.addEventListener('click', () => {
                state.confirmingReceive = false;
                render();
            });
            const confirmReceiveBtn = createEl(document, 'button', 'btn btn-primary', state.receiving ? 'İşleniyor…' : 'Evet, teslim alındı');
            confirmReceiveBtn.type = 'button';
            confirmReceiveBtn.dataset.action = 'confirm-receive-missing-documents';
            confirmReceiveBtn.disabled = isBusy();
            confirmReceiveBtn.addEventListener('click', () => { void handleReceiveConfirm(); });
            confirmActions.append(cancelReceiveBtn, confirmReceiveBtn);
            confirmBox.append(confirmActions);
            body.append(confirmBox);
        }

        // History list
        body.append(renderHistorySection());

        // Footer buttons
        let receiveBtn = null;
        if (data.openCase && !state.confirmingReceive) {
            // Sits right beside "Gönder"; the separate class keeps the two visibly apart against mis-clicks.
            receiveBtn = createEl(document, 'button', 'btn btn-secondary missing-doc-receive-btn', 'Evrak teslim alındı');
            receiveBtn.type = 'button';
            receiveBtn.dataset.action = 'receive-missing-documents';
            receiveBtn.disabled = isBusy();
            receiveBtn.addEventListener('click', () => {
                state.confirmingReceive = true;
                state.actionError = '';
                render();
                dialog.querySelector('[data-action="cancel-receive-missing-documents"]')?.focus();
            });
        }

        const sendDisabled = isBusy() || data.phoneStatus?.ok === false;
        const sendBtn = createEl(
            document,
            'button',
            'btn btn-primary',
            state.sending ? 'Gönderiliyor…' : 'Gönder'
        );
        sendBtn.type = 'button';
        sendBtn.dataset.action = 'send-missing-documents';
        sendBtn.disabled = sendDisabled;
        sendBtn.addEventListener('click', () => { void handleSend(); });

        footerActions.append(closeBtn, ...(receiveBtn ? [receiveBtn] : []), sendBtn);
    }

    async function loadData() {
        state.loading = true;
        state.loadError = '';
        render();
        try {
            const url = `${MISSING_DOCUMENTS_BASE}?recordKind=${encodeURIComponent(recordKind)}&recordId=${encodeURIComponent(recordId)}`;
            const payload = await requestMissingDocumentsJson(fetcher, url, { method: 'GET' });
            if (state.closed) return;
            state.data = payload;
            const gocDocs = Array.isArray(payload.gocDocuments) ? payload.gocDocuments : [];
            const reqDocs = Array.isArray(payload.requirementDocuments) ? payload.requirementDocuments : [];
            const reqCodes = new Set(reqDocs.map((doc) => doc?.code).filter(Boolean));
            const openCase = payload.openCase && typeof payload.openCase === 'object' ? payload.openCase : null;

            if (openCase) {
                const openDocs = Array.isArray(openCase.documents) ? openCase.documents : [];
                const gocLabels = new Set();
                const selectedReqs = new Set();
                const otherLabels = [];
                for (const doc of openDocs) {
                    if (!doc || typeof doc !== 'object') continue;
                    if (doc.source === 'requirement' && typeof doc.code === 'string' && reqCodes.has(doc.code)) {
                        selectedReqs.add(doc.code);
                    } else if (doc.source === 'goc' && typeof doc.label === 'string' && doc.label.trim()) {
                        gocLabels.add(doc.label.trim());
                    } else if (doc.source === 'other' && typeof doc.label === 'string' && doc.label.trim()) {
                        otherLabels.push(doc.label.trim());
                    }
                }
                state.selectedGocIndices = new Set(
                    gocDocs
                        .map((doc, idx) => (gocLabels.has(formatGocDocumentLabel(doc).trim()) ? idx : -1))
                        .filter((idx) => idx >= 0)
                );
                state.selectedReqCodes = selectedReqs;
                state.otherText = otherLabels.join('\n');
                state.otherChecked = otherLabels.length > 0;
                state.deadline = typeof openCase.deadline === 'string' ? openCase.deadline : '';
            } else {
                state.selectedGocIndices = new Set(gocDocs.map((_, idx) => idx));
                state.selectedReqCodes = new Set();
                state.otherChecked = false;
                state.otherText = '';
                state.deadline = payload.gocDeadline || '';
            }
            state.language = LANGUAGE_LABEL_BY_CODE[payload.suggestedLanguage] ? payload.suggestedLanguage : 'tr';
            state.loading = false;
            render();
        } catch (error) {
            if (state.closed) return;
            state.loading = false;
            state.loadError = formatMissingDocumentsError(error);
            render();
        }
    }

    async function handleSend() {
        if (isBusy() || !state.data || state.data.phoneStatus?.ok === false) return;
        state.actionError = '';
        state.actionSuccess = '';

        const documents = buildSelectedDocuments();
        const otherText = state.otherChecked ? state.otherText.trim() : '';

        if (documents.length === 0 && !otherText) {
            state.actionError = 'En az bir evrak seçin veya Diğer alanına metin girin.';
            render();
            return;
        }
        if (documents.length > MAX_DOCUMENTS_COUNT) {
            state.actionError = `En fazla ${MAX_DOCUMENTS_COUNT} evrak seçilebilir.`;
            render();
            return;
        }
        if (otherText.length > MAX_OTHER_TEXT_LENGTH) {
            state.actionError = `Diğer metni en fazla ${MAX_OTHER_TEXT_LENGTH} karakter olabilir.`;
            render();
            return;
        }

        // Pre-open the window synchronously in the click handler to satisfy browser popup blockers. A fixed window name
        // reuses one WhatsApp Web tab for every message: WhatsApp Web runs in a single tab at a time.
        let popup = null;
        if (typeof win?.open === 'function') {
            popup = win.open('', WHATSAPP_WINDOW_NAME);
            if (popup) {
                try { popup.opener = null; } catch {}
                try {
                    if (popup.document?.body) {
                        popup.document.title = 'WhatsApp açılıyor…';
                        popup.document.body.textContent = 'WhatsApp mesajı hazırlanıyor…';
                    }
                } catch {}
            }
        }

        state.sending = true;
        render();

        try {
            const payload = await requestMissingDocumentsJson(fetcher, `${MISSING_DOCUMENTS_BASE}/messages`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    recordKind,
                    recordId,
                    language: state.language,
                    documents,
                    otherText,
                    deadline: state.deadline ? state.deadline : null
                })
            });

            if (state.closed) return;

            const waHref = payload?.whatsapp?.href || '';
            if (waHref) {
                if (popup && !popup.closed) {
                    try {
                        if (typeof popup.location?.replace === 'function') {
                            popup.location.replace(waHref);
                        } else if (popup.location) {
                            popup.location.href = waHref;
                        }
                    } catch {
                        if (popup.location) popup.location.href = waHref;
                    }
                } else if (typeof win?.open === 'function') {
                    win.open(waHref, WHATSAPP_WINDOW_NAME);
                }
            } else if (popup && !popup.closed && typeof popup.close === 'function') {
                try { popup.close(); } catch {}
            }

            const prevHistory = Array.isArray(state.data.history) ? state.data.history : [];
            const nextHistory = payload.message
                ? [payload.message, ...prevHistory.filter((item) => item?.id !== payload.message.id)]
                : prevHistory;

            state.data = {
                ...state.data,
                openCase: payload.case || state.data.openCase,
                history: nextHistory,
                recentlySent: payload.recentlySent ?? true
            };
            state.sentResult = {
                text: payload.text || '',
                whatsappHref: waHref
            };
            state.actionSuccess = 'Eksik evrak mesajı oluşturuldu ve kaydedildi.';
            state.sending = false;
            render();

            if (typeof onUpdated === 'function') {
                await onUpdated({
                    openCase: state.data.openCase,
                    history: state.data.history,
                    reminder: state.data.reminder
                });
            }
        } catch (error) {
            if (popup && !popup.closed && typeof popup.close === 'function') {
                try { popup.close(); } catch {}
            }
            if (state.closed) return;
            state.sending = false;
            state.actionError = formatMissingDocumentsError(error);
            render();
        }
    }

    async function handleReceiveConfirm() {
        if (isBusy() || !state.data?.openCase) return;
        state.receiving = true;
        state.actionError = '';
        state.actionSuccess = '';
        render();

        try {
            const payload = await requestMissingDocumentsJson(fetcher, `${MISSING_DOCUMENTS_BASE}/receive`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ recordKind, recordId })
            });
            if (state.closed) return;

            state.data = {
                ...state.data,
                openCase: null,
                reminder: { dueMark: null, nextMark: null, daysSince: null }
            };
            state.confirmingReceive = false;
            state.receiving = false;
            state.actionSuccess = payload?.alreadyClosed
                ? 'Eksik evrak durumu zaten kapalıydı.'
                : 'Eksik evrak teslim alındı olarak işaretlendi.';
            render();

            if (typeof onUpdated === 'function') {
                await onUpdated({
                    openCase: null,
                    lastReceived: payload?.closedAt ? { receivedAt: payload.closedAt, staffName: null } : null,
                    history: state.data.history,
                    reminder: state.data.reminder,
                    closed: true
                });
            }
        } catch (error) {
            if (state.closed) return;
            state.receiving = false;
            state.confirmingReceive = false;
            state.actionError = formatMissingDocumentsError(error);
            render();
        }
    }

    topCloseBtn.addEventListener('click', () => close(true));
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onBackdropClick);
    dialog.addEventListener('keydown', onKeydown);

    if (typeof dialog.showModal === 'function') {
        dialog.showModal();
    } else {
        dialog.setAttribute('open', '');
    }
    topCloseBtn.focus();

    const ready = loadData();
    return { dialog, ready, close: () => close(true) };
}
