import { formatApplicationTimestamp } from '../shared/application-timestamps.js';
import {
    extractInquiryDraftBody,
    hasEmptyInquiryDraftBody,
    isManualInquiryFallbackBody,
    replaceInquiryDraftBody
} from '../shared/inquiryManualFallback.js';
import { buildInquiryDraft, buildWhatsAppHref } from './inquiryWhatsAppDraft.js';

const STAFF_INQUIRIES_URL = '/api/staff/inquiries';
const INQUIRIES_TITLE = 'Gelen Sorular';
const INQUIRY_NOTE_MAX_LENGTH = 1000;
const EMAIL_PATTERN = /^[^\s@?#&%\/\\:;,<>"'()\[\]]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

function countNoteCharacters(value) {
    return [...String(value || '').replace(/\r\n/g, '\n').trim()].length;
}

function buildMailtoHref(email) {
    if (typeof email !== 'string') return '';
    const trimmed = email.trim();
    if (!EMAIL_PATTERN.test(trimmed)) return '';
    const atIndex = trimmed.indexOf('@');
    const localPart = trimmed.slice(0, atIndex);
    const domain = trimmed.slice(atIndex + 1);
    return `mailto:${encodeURIComponent(localPart)}@${domain}`;
}

function resolveFetcher(document, customFetcher) {
    if (typeof customFetcher === 'function') return customFetcher;
    const view = document?.defaultView;
    if (typeof view?.fetch === 'function') return view.fetch.bind(view);
    if (typeof globalThis.fetch === 'function') return globalThis.fetch.bind(globalThis);
    return null;
}

function normalizePhoneNumber(phone) {
    const raw = String(phone || '').trim();
    const hasLeadingPlus = raw.startsWith('+');
    const digits = raw.replace(/\D/gu, '');
    if (!digits) return '';
    return `${hasLeadingPlus ? '+' : ''}${digits}`;
}

function buildTelHref(phone) {
    const normalized = normalizePhoneNumber(phone);
    return normalized ? `tel:${normalized}` : '';
}

async function copyTextToClipboard(document, text) {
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
    if (typeof document?.execCommand !== 'function' || !document.body) {
        return false;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.append(textarea);
    textarea.select();
    let copied = false;
    try {
        copied = Boolean(document.execCommand('copy'));
    } catch {
        copied = false;
    } finally {
        textarea.remove();
    }
    return copied;
}

function notifyToast(document, message, type) {
    const view = document?.defaultView;
    const showToast = typeof view?.showToast === 'function'
        ? view.showToast
        : (typeof globalThis.window?.showToast === 'function' ? globalThis.window.showToast : null);
    if (showToast) {
        showToast(message, type);
    }
}

function normalizeCounts(counts) {
    return {
        new: Number.isFinite(Number(counts?.new)) ? Math.max(0, Number(counts.new)) : 0,
        answered: Number.isFinite(Number(counts?.answered)) ? Math.max(0, Number(counts.answered)) : 0
    };
}

function formatLanguageCode(language) {
    const value = String(language || '').trim().toUpperCase();
    return ['TR', 'EN', 'RU', 'TK', 'AR'].includes(value) ? value : '';
}

function findInquiryActionButton(rootElement, inquiryId, action) {
    for (const card of rootElement.querySelectorAll('.staff-inquiry-card')) {
        if (card.dataset.inquiryId === String(inquiryId)) {
            return card.querySelector(`[data-action="${action}"]`);
        }
    }
    return null;
}

function findInquiryNoteInput(rootElement, inquiryId) {
    for (const card of rootElement.querySelectorAll('.staff-inquiry-card')) {
        if (card.dataset.inquiryId === String(inquiryId)) {
            return card.querySelector('.staff-inquiry-note-input');
        }
    }
    return null;
}

/**
 * Mounts the staff "Gelen Sorular" inbox manager and fetches the initial "new" count once.
 * @param {HTMLElement} rootElement Container element (`#staff-inquiries-manager`).
 * @param {{fetcher?: typeof fetch}} [options] Optional fetch override for tests.
 * @returns {{refresh: (status?: 'new'|'answered') => Promise<void>, destroy: () => void}|null} Controller handle.
 */
export function mountInquiryManager(rootElement, { fetcher } = {}) {
    if (!rootElement) return null;

    const document = rootElement.ownerDocument;
    const state = {
        activeTab: 'new',
        items: [],
        counts: { new: 0, answered: 0 },
        loading: false,
        errorMessage: '',
        statusMessage: '',
        confirmDeleteId: null,
        editingNoteIds: new Set(),
        noteDrafts: new Map(),
        noteErrors: new Map(),
        staleNoteIds: new Set(),
        orphanedNoteDraft: null,
        pendingIds: new Set(),
        replyEdits: new Map(),
        userEditedReplyIds: new Set(),
        manualDraftAiAppliedIds: new Set(),
        aiSuggestions: new Map(),
        aiSuggestionLoadingIds: new Set(),
        aiSuggestionErrors: new Map(),
        draftRetries: 0,
        draftRetryTimer: null,
        requestSeq: 0
    };

    const REPLY_DRAFT_KIND_LABELS = {
        ready: 'Taslak hazır',
        partial: 'Taslak kısmi',
        manual: 'Elle bakılacak'
    };
    const REPLY_DRAFT_REASON_LABELS = {
        status_migration: 'Başvuru Göç İdaresi\'ne gönderilmiş; süre Göç İdaresi\'ne bağlı metni hazır.',
        status_review: 'Başvuru ofiste inceleniyor; durum metni hazır.',
        status_resubmission: 'Başvuruda yeniden yüklenecek belge var; yönerge hazır.',
        topic_cancel_active: 'İptal talebi; başvuru Göç İdaresi\'nde aktif, silmeye gerek olmadığı metni hazır.',
        topic_police: 'Polise/yetkililere gösterilecek belge sorusu; tebligat belgesi metni hazır.',
        topic_immigration_sms: 'Göç İdaresi eksik evrak bildirimi; ofise gelme metni hazır.',
        topic_type_immutable: 'Başvuru türü değişikliği talebi; türün sonradan değiştirilemeyeceği metni hazır.',
        topic_payment: 'Ödeme / harç sorusu; Muhasebe birimine yönlendirme metni hazır.',
        topic_upload: 'Belge yükleme / oturum sorunu; yönerge hazır.',
        draft_application: 'Başvuru gönderilmemiş taslak halinde; devam etme yönergesi hazır.',
        status_needs_staff: 'Başvuru bulundu ama bu durum için hazır metin yok; devamını siz yazın.',
        needs_staff_topic: 'Bu konu için hazır metin yok (süre/tarih düzeltme vb.); devamını siz yazın.',
        status_migration_approved: 'Başvuru Göç İdaresi tarafından onaylanmış; PTT kart teslimat metni hazır.',
        forgot_wrong_contact: 'E-posta/telefon hatası nedeniyle başvuru numarasına ulaşılamıyor; kimlik teyidiyle elle yanıtlayın.',
        application_not_found: 'Mesajdaki numarayla başvuru bulunamadı; numara isteniyor.',
        no_identifier: 'Telefon, ad-soyad ve mesajdaki numarayla kayıt bulunamadı; numara isteniyor.',
        ambiguous_match: 'Birden fazla kayıt eşleşti; yanıtı elle tamamlayın.',
        application_found: 'Başvuru bulundu.'
    };
    const REPLY_DRAFT_SOURCE_LABELS = {
        reference: 'Başvuru numarasıyla bulundu',
        student_number: 'Öğrenci numarasıyla bulundu',
        passport: 'Pasaport numarasıyla bulundu',
        phone: 'Telefonla bulundu',
        name: 'Ad-soyad ile bulundu; kişiyi doğrulayın'
    };

    function currentReplyText(item) {
        if (state.replyEdits.has(item.id)) return state.replyEdits.get(item.id);
        return String(item.reply_draft?.text || '');
    }

    function applyAiSuggestionToDraftText(currentText, suggestion) {
        const cleanSuggestion = String(suggestion || '').trim();
        if (!cleanSuggestion) return currentText;
        const text = String(currentText || '');
        if (text.includes('\n\n\n\n')) {
            return text.replace('\n\n\n\n', () => `\n\n${cleanSuggestion}\n\n`);
        }
        const lastBreak = text.lastIndexOf('\n\n');
        if (lastBreak > 0) {
            return `${text.slice(0, lastBreak)}\n\n${cleanSuggestion}${text.slice(lastBreak)}`;
        }
        return text ? `${text}\n\n${cleanSuggestion}` : cleanSuggestion;
    }

    async function handleRequestAiSuggestion(item) {
        if (!item?.id || state.aiSuggestionLoadingIds.has(item.id)) return;
        state.aiSuggestionLoadingIds.add(item.id);
        state.aiSuggestionErrors.delete(item.id);
        render();
        try {
            const payload = await requestJson(
                `${STAFF_INQUIRIES_URL}/${encodeURIComponent(item.id)}/ai-suggestion`,
                { method: 'POST' }
            );
            if (typeof payload?.suggestion === 'string' && payload.suggestion.trim()) {
                const cleanSuggestion = payload.suggestion.trim();
                if (item.reply_draft?.kind === 'manual' && !state.userEditedReplyIds.has(item.id)) {
                    const updated = replaceInquiryDraftBody(currentReplyText(item), cleanSuggestion);
                    state.replyEdits.set(item.id, updated);
                    state.aiSuggestions.delete(item.id);
                    state.manualDraftAiAppliedIds.add(item.id);
                } else {
                    state.aiSuggestions.set(item.id, {
                        suggestion: cleanSuggestion,
                        language: String(payload.language || item.language || 'tr')
                    });
                }
            } else {
                state.aiSuggestionErrors.set(
                    item.id,
                    'Topi (AI) bu soru için öneri üretemedi; yanıtı elle yazabilirsiniz.'
                );
            }
        } catch (error) {
            state.aiSuggestionErrors.set(
                item.id,
                error?.message || 'Topi (AI) önerisi şu anda alınamıyor; yanıtı elle yazabilirsiniz.'
            );
        } finally {
            state.aiSuggestionLoadingIds.delete(item.id);
            render();
        }
    }

    function openWhatsAppWeb(phone, text) {
        const digits = String(phone || '').replace(/\D/gu, '');
        if (!digits) return;
        const url = `https://web.whatsapp.com/send?phone=${digits}&text=${encodeURIComponent(text)}`;
        // Aynı adlı sekme yeniden kullanılır: WhatsApp Web açıksa o sekmeye geçilir.
        const opened = document.defaultView?.open(url, 'whatsapp-web');
        opened?.focus?.();
    }

    function createReplyDraftBlock(item) {
        const draft = item.reply_draft;
        const block = document.createElement('div');
        block.className = 'staff-inquiry-draft';
        if (!draft) {
            const waiting = document.createElement('p');
            waiting.className = 'staff-inquiry-draft-waiting';
            waiting.textContent = 'Yanıt taslağı hazırlanıyor…';
            block.append(waiting);
            return block;
        }
        block.dataset.draftKind = String(draft.kind || '');

        const head = document.createElement('div');
        head.className = 'staff-inquiry-draft-head';
        const badge = document.createElement('span');
        badge.className = `staff-inquiry-draft-badge is-${String(draft.kind || 'manual')}`;
        badge.textContent = REPLY_DRAFT_KIND_LABELS[draft.kind] || 'Taslak';
        const reason = document.createElement('span');
        reason.className = 'staff-inquiry-draft-reason';
        reason.textContent = REPLY_DRAFT_REASON_LABELS[draft.reason] || '';
        head.append(badge, reason);
        block.append(head);

        if (draft.match_source && REPLY_DRAFT_SOURCE_LABELS[draft.match_source]) {
            const source = document.createElement('p');
            source.className = draft.match_source === 'name'
                ? 'staff-inquiry-draft-warning'
                : 'staff-inquiry-draft-reason';
            source.textContent = REPLY_DRAFT_SOURCE_LABELS[draft.match_source];
            block.append(source);
        }

        const replyText = currentReplyText(item);
        const isManual = draft.kind === 'manual';
        const hasEmptyManualBody = isManual && hasEmptyInquiryDraftBody(replyText);
        const manualBody = isManual && !hasEmptyManualBody ? extractInquiryDraftBody(replyText) : '';
        const isManualFallback = isManual
            && !hasEmptyManualBody
            && !state.manualDraftAiAppliedIds.has(item.id)
            && isManualInquiryFallbackBody(manualBody);

        if (isManual) {
            const warn = document.createElement('p');
            warn.className = 'staff-inquiry-draft-warning';
            if (hasEmptyManualBody) {
                warn.textContent = 'Topi bu soru için güvenli bir yanıt hazırlayamadı. Yalnızca selamlama ve soru alıntısı var; devamını siz yazın.';
            } else if (isManualFallback) {
                warn.textContent = 'Topi (AI) şu anda öneri üretemedi; genel bir yönlendirme taslağa eklendi. Göndermeden önce kontrol edin.';
            } else {
                warn.textContent = 'Topi bu soru için kural dışı bir yanıt önerisi hazırlayıp taslağa ekledi; göndermeden önce kontrol edin.';
            }
            block.append(warn);
        }
        if (draft.phone_match === 'mismatch' && draft.match_source !== 'student_number') {
            const warn = document.createElement('p');
            warn.className = 'staff-inquiry-draft-warning';
            warn.textContent = 'Dikkat: formdaki telefon, başvuruda kayıtlı telefonla uyuşmuyor. Göndermeden önce başvurudaki numarayı kontrol edin.';
            block.append(warn);
        }

        const textarea = document.createElement('textarea');
        textarea.className = 'staff-inquiry-draft-text';
        textarea.rows = 8;
        textarea.maxLength = 4000;
        textarea.dataset.inquiryId = String(item.id || '');
        textarea.setAttribute('aria-label', 'WhatsApp yanıt taslağı');
        textarea.value = replyText;
        textarea.addEventListener('input', () => {
            state.replyEdits.set(item.id, textarea.value);
            state.userEditedReplyIds.add(item.id);
        });
        block.append(textarea);

        const draftActions = document.createElement('div');
        draftActions.className = 'staff-inquiry-draft-actions';

        const sendButton = document.createElement('button');
        sendButton.type = 'button';
        sendButton.className = 'btn btn-primary staff-inquiry-draft-send';
        sendButton.dataset.action = 'open-whatsapp-web-draft';
        sendButton.textContent = "WhatsApp Web'de aç";
        sendButton.addEventListener('click', () => {
            openWhatsAppWeb(item.phone, textarea.value);
        });
        draftActions.append(sendButton);

        if (typeof draft.application_id === 'string' && draft.application_id.trim()) {
            const openApplicationButton = document.createElement('button');
            openApplicationButton.type = 'button';
            openApplicationButton.className = 'btn btn-outline staff-inquiry-open-app-btn';
            openApplicationButton.dataset.action = 'open-matched-application';
            openApplicationButton.textContent = 'Başvuruyu aç';
            openApplicationButton.addEventListener('click', () => {
                const EventCtor = document.defaultView?.CustomEvent || CustomEvent;
                document.dispatchEvent(new EventCtor('staff-inquiries:open-application', {
                    detail: { applicationId: String(draft.application_id) },
                    bubbles: true
                }));
            });
            draftActions.append(openApplicationButton);
        }

        const canRequestAi = draft.kind === 'manual' || draft.kind === 'partial';
        if (canRequestAi) {
            const aiLoading = state.aiSuggestionLoadingIds.has(item.id);
            const hasSuggestion = state.aiSuggestions.has(item.id);
            const hasFilledManualDraft = isManual && !hasEmptyManualBody;
            const aiButton = document.createElement('button');
            aiButton.type = 'button';
            aiButton.className = 'btn btn-outline staff-inquiry-ai-btn';
            aiButton.dataset.action = 'request-ai-suggestion';
            aiButton.dataset.inquiryId = String(item.id || '');
            aiButton.disabled = aiLoading;
            aiButton.textContent = aiLoading
                ? 'Topi önerisi hazırlanıyor…'
                : (hasSuggestion || hasFilledManualDraft ? 'Yeni Topi önerisi al' : 'Topi (AI) önerisi al');
            aiButton.addEventListener('click', () => {
                void handleRequestAiSuggestion(item);
            });
            draftActions.append(aiButton);
        }
        block.append(draftActions);

        const aiError = state.aiSuggestionErrors.get(item.id);
        if (aiError) {
            const aiErrorEl = document.createElement('p');
            aiErrorEl.className = 'staff-inquiry-ai-error';
            aiErrorEl.setAttribute('role', 'alert');
            aiErrorEl.textContent = aiError;
            block.append(aiErrorEl);
        }

        const aiEntry = state.aiSuggestions.get(item.id);
        if (canRequestAi && aiEntry?.suggestion) {
            const aiBox = document.createElement('div');
            aiBox.className = 'staff-inquiry-ai-suggestion';
            aiBox.dataset.aiSuggestionBox = 'true';

            const aiHead = document.createElement('div');
            aiHead.className = 'staff-inquiry-ai-head';
            const aiBadge = document.createElement('span');
            aiBadge.className = 'staff-inquiry-ai-badge';
            aiBadge.textContent = 'Topi (AI) Önerisi';
            const aiHint = document.createElement('span');
            aiHint.className = 'staff-inquiry-ai-hint';
            aiHint.textContent = 'Kural dışı yapay zekâ önerisidir; göndermeden önce kontrol edin.';
            aiHead.append(aiBadge, aiHint);

            const aiText = document.createElement('p');
            aiText.className = 'staff-inquiry-ai-text';
            aiText.textContent = aiEntry.suggestion;

            const applyButton = document.createElement('button');
            applyButton.type = 'button';
            applyButton.className = 'btn btn-outline staff-inquiry-ai-apply';
            applyButton.dataset.action = 'apply-ai-suggestion';
            applyButton.dataset.inquiryId = String(item.id || '');
            applyButton.textContent = 'Taslağa ekle';
            applyButton.addEventListener('click', () => {
                const updated = applyAiSuggestionToDraftText(textarea.value, aiEntry.suggestion);
                textarea.value = updated;
                state.replyEdits.set(item.id, updated);
                textarea.focus();
            });

            aiBox.append(aiHead, aiText, applyButton);
            block.append(aiBox);
        }
        return block;
    }

    function scheduleDraftRetry() {
        const waiting = state.activeTab === 'new' && state.items.some((item) => item.status === 'new' && !item.reply_draft);
        if (!waiting || state.draftRetries >= 3 || state.draftRetryTimer) return;
        state.draftRetries += 1;
        state.draftRetryTimer = setTimeout(() => {
            state.draftRetryTimer = null;
            void loadInquiries(state.activeTab, { silentError: true });
        }, 2500);
    }

    function updateHomeBadges() {
        const newCount = state.counts.new;
        document.querySelectorAll('[data-inquiries-badge]').forEach((badge) => {
            badge.textContent = String(newCount);
            badge.hidden = newCount <= 0;
            if (newCount > 0) {
                badge.setAttribute('aria-label', `${newCount} yeni soru`);
            } else {
                badge.removeAttribute('aria-label');
            }
        });
    }

    async function requestJson(url, init = {}) {
        const fetchFn = resolveFetcher(document, fetcher);
        if (!fetchFn) {
            throw Object.assign(new Error('Bağlantı kurulamadı. Lütfen tekrar deneyin.'), { status: 0 });
        }
        let response;
        try {
            response = await fetchFn(url, { credentials: 'same-origin', ...init });
        } catch {
            throw Object.assign(new Error('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.'), { status: 0 });
        }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            const fallbackMessage = response.status === 401
                ? 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.'
                : (response.status === 404
                    ? 'Soru kaydı bulunamadı. Listeyi yenileyebilirsiniz.'
                    : 'İşlem tamamlanamadı. Lütfen tekrar deneyin.');
            throw Object.assign(new Error(payload?.error?.message || fallbackMessage), {
                status: response.status,
                code: payload?.error?.code
            });
        }
        return payload;
    }

    function createInquiryCard(item) {
        const card = document.createElement('article');
        card.className = 'staff-inquiry-card';
        card.dataset.inquiryId = String(item.id || '');

        const header = document.createElement('div');
        header.className = 'staff-inquiry-header';

        const identity = document.createElement('div');
        identity.className = 'staff-inquiry-identity';

        const name = document.createElement('h4');
        name.className = 'staff-inquiry-name';
        const fullName = [item.first_name, item.last_name]
            .map((part) => String(part || '').trim())
            .filter(Boolean)
            .join(' ');
        name.textContent = fullName || 'İsimsiz';
        identity.append(name);

        const langCode = formatLanguageCode(item.language);
        if (langCode) {
            const langBadge = document.createElement('span');
            langBadge.className = 'staff-inquiry-lang';
            langBadge.textContent = langCode;
            identity.append(langBadge);
        }

        const time = document.createElement('time');
        time.className = 'staff-inquiry-time';
        if (item.created_at) time.dateTime = String(item.created_at);
        time.textContent = formatApplicationTimestamp(item.created_at) || '—';

        header.append(identity, time);

        const message = document.createElement('p');
        message.className = 'staff-inquiry-message';
        message.textContent = String(item.message || '');

        const contacts = document.createElement('div');
        contacts.className = 'staff-inquiry-contacts';

        const phoneText = String(item.phone || '').trim();
        const normalizedPhone = normalizePhoneNumber(phoneText);
        const telHref = buildTelHref(phoneText);
        if (telHref) {
            const telLink = document.createElement('a');
            telLink.className = 'staff-inquiry-link staff-inquiry-tel';
            telLink.href = telHref;
            telLink.textContent = phoneText;
            contacts.append(telLink);
        }

        const draftText = currentReplyText(item) || buildInquiryDraft({
            language: item.language,
            message: item.message
        });
        const waHref = buildWhatsAppHref(phoneText, draftText);
        if (waHref) {
            const waLink = document.createElement('a');
            waLink.className = 'staff-inquiry-link staff-inquiry-whatsapp';
            waLink.href = waHref;
            waLink.target = '_blank';
            waLink.rel = 'noopener noreferrer';
            waLink.textContent = 'WhatsApp';
            contacts.append(waLink);
        }

        if (normalizedPhone) {
            const copyButton = document.createElement('button');
            copyButton.type = 'button';
            copyButton.className = 'staff-inquiry-copy-phone';
            copyButton.textContent = 'Numarayı kopyala';
            copyButton.setAttribute(
                'aria-label',
                fullName ? `${fullName} numarasını kopyala` : 'Numarayı kopyala'
            );

            const copyStatus = document.createElement('span');
            copyStatus.className = 'staff-inquiry-copy-status';
            copyStatus.setAttribute('aria-live', 'polite');

            let resetTimerId = null;
            copyButton.addEventListener('click', async (event) => {
                event.stopPropagation();
                if (resetTimerId !== null) {
                    clearTimeout(resetTimerId);
                    resetTimerId = null;
                }
                const copied = await copyTextToClipboard(document, normalizedPhone);
                copyButton.classList.toggle('is-copied', copied);
                copyButton.classList.toggle('is-copy-failed', !copied);
                copyButton.textContent = copied ? 'Kopyalandı' : 'Kopyalanamadı';
                copyStatus.textContent = copied ? 'Numara kopyalandı.' : 'Numara kopyalanamadı.';
                notifyToast(
                    document,
                    copied ? 'Numara kopyalandı.' : 'Numara kopyalanamadı.',
                    copied ? 'success' : 'error'
                );
                resetTimerId = setTimeout(() => {
                    resetTimerId = null;
                    copyButton.classList.remove('is-copied', 'is-copy-failed');
                    copyButton.textContent = 'Numarayı kopyala';
                    copyStatus.textContent = '';
                }, 2000);
            });

            contacts.append(copyButton, copyStatus);
        }

        const emailText = typeof item.email === 'string' ? item.email.trim() : '';
        if (emailText) {
            const mailtoHref = buildMailtoHref(emailText);
            if (mailtoHref) {
                const mailLink = document.createElement('a');
                mailLink.className = 'staff-inquiry-link staff-inquiry-email';
                mailLink.href = mailtoHref;
                mailLink.textContent = emailText;
                contacts.append(mailLink);
            } else {
                const mailText = document.createElement('span');
                mailText.className = 'staff-inquiry-email';
                mailText.textContent = emailText;
                contacts.append(mailText);
            }
        }

        card.append(header, message, contacts);
        if (item.status === 'new') {
            card.append(createReplyDraftBlock(item));
        }

        if (item.status === 'answered' && (item.handled_by_name || item.handled_at)) {
            const handled = document.createElement('p');
            handled.className = 'staff-inquiry-handled';
            const parts = [
                item.handled_by_name ? String(item.handled_by_name).trim() : '',
                formatApplicationTimestamp(item.handled_at) || ''
            ].filter(Boolean);
            handled.textContent = `Cevaplandı: ${parts.join(' · ')}`;
            card.append(handled);
        }

        const isPending = state.pendingIds.has(item.id);

        if (item.staff_note) {
            const noteBox = document.createElement('div');
            noteBox.className = 'staff-inquiry-note-box';

            const noteLabel = document.createElement('span');
            noteLabel.className = 'staff-inquiry-note-label';
            noteLabel.textContent = 'Personel Notu';

            const noteText = document.createElement('p');
            noteText.className = 'staff-inquiry-note-text';
            noteText.textContent = String(item.staff_note);

            noteBox.append(noteLabel, noteText);

            if (item.staff_note_updated_by_name || item.staff_note_updated_at) {
                const noteMeta = document.createElement('p');
                noteMeta.className = 'staff-inquiry-note-meta';
                const metaParts = [
                    item.staff_note_updated_by_name ? String(item.staff_note_updated_by_name).trim() : '',
                    formatApplicationTimestamp(item.staff_note_updated_at) || ''
                ].filter(Boolean);
                noteMeta.textContent = `Son düzenleyen: ${metaParts.join(' · ')}`;
                noteBox.append(noteMeta);
            }

            card.append(noteBox);
        }

        if (state.editingNoteIds.has(item.id)) {
            const noteEditor = document.createElement('div');
            noteEditor.className = 'staff-inquiry-note-editor';

            const noteInputId = `staff-inquiry-note-input-${String(item.id || '')}`;
            const editorLabel = document.createElement('label');
            editorLabel.className = 'staff-inquiry-note-editor-label';
            editorLabel.setAttribute('for', noteInputId);
            editorLabel.textContent = item.staff_note ? 'Notu düzenle' : 'Not ekle';

            const noteInput = document.createElement('textarea');
            noteInput.id = noteInputId;
            noteInput.className = 'staff-inquiry-note-input';
            noteInput.dataset.inquiryNoteInput = String(item.id || '');
            noteInput.rows = 3;
            noteInput.placeholder = 'Personel içi not yazın (silmek için boş bırakın)…';
            noteInput.disabled = isPending;
            noteInput.value = state.noteDrafts.has(item.id)
                ? state.noteDrafts.get(item.id)
                : String(item.staff_note || '');

            const noteFooter = document.createElement('div');
            noteFooter.className = 'staff-inquiry-note-footer';

            const noteCounter = document.createElement('span');
            noteCounter.className = 'staff-inquiry-note-counter';
            noteCounter.dataset.inquiryNoteCounter = String(item.id || '');
            const initialCount = countNoteCharacters(noteInput.value);
            noteCounter.textContent = `${initialCount} / ${INQUIRY_NOTE_MAX_LENGTH}`;
            noteCounter.classList.toggle('is-over-limit', initialCount > INQUIRY_NOTE_MAX_LENGTH);

            noteInput.addEventListener('input', () => {
                state.noteDrafts.set(item.id, noteInput.value);
                const charCount = countNoteCharacters(noteInput.value);
                noteCounter.textContent = `${charCount} / ${INQUIRY_NOTE_MAX_LENGTH}`;
                noteCounter.classList.toggle('is-over-limit', charCount > INQUIRY_NOTE_MAX_LENGTH);
            });

            const editorActions = document.createElement('div');
            editorActions.className = 'staff-inquiry-note-editor-actions';

            const saveNoteButton = document.createElement('button');
            saveNoteButton.type = 'button';
            saveNoteButton.className = 'btn btn-primary';
            saveNoteButton.dataset.action = 'save-inquiry-note';
            saveNoteButton.dataset.inquiryId = String(item.id || '');
            saveNoteButton.disabled = isPending;
            saveNoteButton.textContent = isPending ? 'Kaydediliyor…' : 'Kaydet';
            saveNoteButton.addEventListener('click', () => {
                void handleSaveNote(item);
            });

            const cancelNoteButton = document.createElement('button');
            cancelNoteButton.type = 'button';
            cancelNoteButton.className = 'btn btn-outline';
            cancelNoteButton.dataset.action = 'cancel-inquiry-note';
            cancelNoteButton.dataset.inquiryId = String(item.id || '');
            cancelNoteButton.disabled = isPending;
            cancelNoteButton.textContent = 'Vazgeç';
            cancelNoteButton.addEventListener('click', () => {
                state.editingNoteIds.delete(item.id);
                state.noteDrafts.delete(item.id);
                state.noteErrors.delete(item.id);
                state.staleNoteIds.delete(item.id);
                render();
                findInquiryActionButton(rootElement, item.id, 'edit-inquiry-note')?.focus();
            });

            editorActions.append(saveNoteButton, cancelNoteButton);
            noteFooter.append(noteCounter, editorActions);
            noteEditor.append(editorLabel, noteInput, noteFooter);

            const noteError = state.noteErrors.get(item.id);
            if (noteError) {
                const noteErrorEl = document.createElement('p');
                noteErrorEl.className = 'staff-inquiry-note-error';
                noteErrorEl.setAttribute('role', 'alert');
                noteErrorEl.textContent = noteError;
                noteEditor.append(noteErrorEl);
            }

            card.append(noteEditor);
        }

        const actions = document.createElement('div');
        actions.className = 'staff-inquiry-actions';

        const targetStatus = item.status === 'answered' ? 'new' : 'answered';
        const statusButton = document.createElement('button');
        statusButton.type = 'button';
        statusButton.className = item.status === 'answered' ? 'btn btn-outline' : 'btn btn-primary';
        statusButton.dataset.action = 'toggle-inquiry-status';
        statusButton.dataset.inquiryId = String(item.id || '');
        statusButton.dataset.targetStatus = targetStatus;
        statusButton.disabled = isPending;
        statusButton.textContent = item.status === 'answered' ? 'Yeniye al' : 'Cevaplandı';
        statusButton.addEventListener('click', () => {
            void handleStatusChange(item, targetStatus);
        });
        actions.append(statusButton);

        if (!state.editingNoteIds.has(item.id)) {
            const noteButton = document.createElement('button');
            noteButton.type = 'button';
            noteButton.className = 'btn btn-outline';
            noteButton.dataset.action = 'edit-inquiry-note';
            noteButton.dataset.inquiryId = String(item.id || '');
            noteButton.disabled = isPending;
            noteButton.textContent = item.staff_note ? 'Notu düzenle' : 'Not ekle';
            noteButton.addEventListener('click', () => {
                state.editingNoteIds.add(item.id);
                if (!state.noteDrafts.has(item.id)) {
                    state.noteDrafts.set(item.id, String(item.staff_note || ''));
                }
                state.noteErrors.delete(item.id);
                render();
                findInquiryNoteInput(rootElement, item.id)?.focus();
            });
            actions.append(noteButton);
        }

        if (state.confirmDeleteId === item.id) {
            const confirmWrap = document.createElement('div');
            confirmWrap.className = 'staff-inquiry-delete-confirm';

            const prompt = document.createElement('span');
            prompt.className = 'staff-inquiry-confirm-text';
            prompt.textContent = 'Silinsin mi?';

            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.className = 'btn btn-danger';
            confirmButton.dataset.action = 'confirm-delete-inquiry';
            confirmButton.dataset.inquiryId = String(item.id || '');
            confirmButton.disabled = isPending;
            confirmButton.textContent = isPending ? 'Siliniyor…' : 'Silmeyi onayla';
            confirmButton.addEventListener('click', () => {
                void handleDeleteInquiry(item);
            });

            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.className = 'btn btn-outline';
            cancelButton.dataset.action = 'cancel-delete-inquiry';
            cancelButton.dataset.inquiryId = String(item.id || '');
            cancelButton.disabled = isPending;
            cancelButton.textContent = 'Vazgeç';
            cancelButton.addEventListener('click', () => {
                state.confirmDeleteId = null;
                render();
                findInquiryActionButton(rootElement, item.id, 'request-delete-inquiry')?.focus();
            });

            confirmWrap.append(prompt, confirmButton, cancelButton);
            actions.append(confirmWrap);
        } else {
            const deleteButton = document.createElement('button');
            deleteButton.type = 'button';
            deleteButton.className = 'btn btn-outline staff-inquiry-delete-btn';
            deleteButton.dataset.action = 'request-delete-inquiry';
            deleteButton.dataset.inquiryId = String(item.id || '');
            deleteButton.disabled = isPending;
            deleteButton.textContent = 'Sil';
            deleteButton.addEventListener('click', () => {
                state.confirmDeleteId = item.id;
                render();
                findInquiryActionButton(rootElement, item.id, 'cancel-delete-inquiry')?.focus();
            });
            actions.append(deleteButton);
        }

        card.append(actions);
        return card;
    }

    function render() {
        const panel = document.createElement('div');
        panel.className = 'staff-inquiries-panel';

        const topbar = document.createElement('div');
        topbar.className = 'staff-inquiries-topbar';

        const headingGroup = document.createElement('div');
        headingGroup.className = 'staff-inquiries-heading';
        const title = document.createElement('h3');
        title.textContent = INQUIRIES_TITLE;
        const subtitle = document.createElement('p');
        subtitle.textContent = 'Ana sayfa formundan gelen sorular. Yanıtlar telefon veya WhatsApp üzerinden verilir.';
        headingGroup.append(title, subtitle);

        const refreshButton = document.createElement('button');
        refreshButton.type = 'button';
        refreshButton.className = 'btn btn-outline';
        refreshButton.dataset.action = 'refresh-inquiries';
        refreshButton.disabled = state.loading;
        refreshButton.textContent = state.loading ? 'Yükleniyor…' : 'Yenile';
        refreshButton.addEventListener('click', () => {
            void loadInquiries(state.activeTab);
        });

        topbar.append(headingGroup, refreshButton);

        const tabs = document.createElement('div');
        tabs.className = 'staff-inquiries-tabs';
        tabs.setAttribute('role', 'tablist');
        tabs.setAttribute('aria-label', 'Soru durumları');

        for (const [tabStatus, label] of [['new', 'Yeni'], ['answered', 'Cevaplandı']]) {
            const tabButton = document.createElement('button');
            tabButton.type = 'button';
            tabButton.className = 'staff-inquiries-tab';
            tabButton.setAttribute('role', 'tab');
            tabButton.dataset.inquiryTab = tabStatus;
            const isSelected = state.activeTab === tabStatus;
            tabButton.setAttribute('aria-selected', String(isSelected));
            tabButton.classList.toggle('is-active', isSelected);

            const tabText = document.createElement('span');
            tabText.textContent = `${label} `;

            const countSpan = document.createElement('span');
            countSpan.className = 'staff-inquiries-tab-count';
            countSpan.dataset.tabCount = tabStatus;
            countSpan.textContent = String(state.counts[tabStatus] ?? 0);

            tabButton.append(tabText, countSpan);
            tabButton.addEventListener('click', () => {
                if (state.activeTab === tabStatus && !state.errorMessage) return;
                state.activeTab = tabStatus;
                state.confirmDeleteId = null;
                void loadInquiries(tabStatus);
            });
            tabs.append(tabButton);
        }

        panel.append(topbar, tabs);

        if (state.errorMessage) {
            const errorBox = document.createElement('p');
            errorBox.className = 'staff-inquiries-error';
            errorBox.setAttribute('role', 'alert');
            errorBox.textContent = state.errorMessage;
            panel.append(errorBox);
        }

        const statusRegion = document.createElement('p');
        statusRegion.className = 'staff-inquiries-status';
        statusRegion.setAttribute('role', 'status');
        statusRegion.setAttribute('aria-live', 'polite');
        statusRegion.textContent = state.statusMessage;
        statusRegion.hidden = !state.statusMessage;
        panel.append(statusRegion);

        if (state.orphanedNoteDraft) {
            const orphanBox = document.createElement('div');
            orphanBox.className = 'staff-inquiry-orphaned-draft';
            orphanBox.setAttribute('role', 'alert');

            const orphanMsg = document.createElement('p');
            orphanMsg.className = 'staff-inquiry-orphaned-draft-message';
            orphanMsg.textContent = state.orphanedNoteDraft.message;

            const orphanText = document.createElement('textarea');
            orphanText.className = 'staff-inquiry-orphaned-draft-text';
            orphanText.readOnly = true;
            orphanText.rows = 3;
            orphanText.setAttribute('aria-label', 'Kaydedilmemiş not taslağı');
            orphanText.value = state.orphanedNoteDraft.text;

            const orphanActions = document.createElement('div');
            orphanActions.className = 'staff-inquiry-orphaned-draft-actions';

            const copyDraftBtn = document.createElement('button');
            copyDraftBtn.type = 'button';
            copyDraftBtn.className = 'btn btn-outline';
            copyDraftBtn.dataset.action = 'copy-orphaned-note-draft';
            copyDraftBtn.textContent = 'Taslağı kopyala';
            copyDraftBtn.addEventListener('click', async () => {
                const copied = await copyTextToClipboard(document, state.orphanedNoteDraft?.text || '');
                copyDraftBtn.textContent = copied ? 'Kopyalandı' : 'Kopyalanamadı';
                notifyToast(
                    document,
                    copied ? 'Taslak kopyalandı.' : 'Taslak kopyalanamadı.',
                    copied ? 'success' : 'error'
                );
            });

            const dismissBtn = document.createElement('button');
            dismissBtn.type = 'button';
            dismissBtn.className = 'btn btn-outline';
            dismissBtn.dataset.action = 'dismiss-orphaned-note-draft';
            dismissBtn.textContent = 'Kapat';
            dismissBtn.addEventListener('click', () => {
                state.orphanedNoteDraft = null;
                render();
            });

            orphanActions.append(copyDraftBtn, dismissBtn);
            orphanBox.append(orphanMsg, orphanText, orphanActions);
            panel.append(orphanBox);
        }

        if (state.loading && state.items.length === 0) {
            const loadingMsg = document.createElement('p');
            loadingMsg.className = 'staff-inquiries-empty';
            loadingMsg.textContent = 'Sorular yükleniyor…';
            panel.append(loadingMsg);
        } else if (state.items.length === 0) {
            const emptyMsg = document.createElement('p');
            emptyMsg.className = 'staff-inquiries-empty';
            emptyMsg.textContent = state.activeTab === 'new'
                ? 'Bekleyen yeni soru yok.'
                : 'Cevaplandı olarak işaretlenen soru yok.';
            panel.append(emptyMsg);
        } else {
            const list = document.createElement('div');
            list.className = 'staff-inquiries-list';
            list.append(...state.items.map((item) => createInquiryCard(item)));
            panel.append(list);
        }

        rootElement.replaceChildren(panel);
    }

    async function loadInquiries(status = state.activeTab, { silentError = false } = {}) {
        const seq = ++state.requestSeq;
        state.activeTab = status === 'answered' ? 'answered' : 'new';
        state.loading = true;
        state.errorMessage = '';
        render();

        try {
            const payload = await requestJson(
                `${STAFF_INQUIRIES_URL}?status=${encodeURIComponent(state.activeTab)}&limit=100`,
                { headers: { Accept: 'application/json' } }
            );
            if (seq !== state.requestSeq) return false;
            state.items = Array.isArray(payload?.items) ? payload.items : [];
            state.counts = normalizeCounts(payload?.counts);
            updateHomeBadges();
            if (state.items.every((item) => item.status !== 'new' || item.reply_draft)) state.draftRetries = 0;
            scheduleDraftRetry();
            return true;
        } catch (error) {
            if (seq !== state.requestSeq) return false;
            console.error('Staff inquiries load failed.', { errorName: error?.name || 'Error' });
            if (!silentError) {
                state.errorMessage = error?.message || 'Sorular yüklenemedi. Lütfen tekrar deneyin.';
            }
            return false;
        } finally {
            if (seq === state.requestSeq) {
                state.loading = false;
                render();
            }
        }
    }

    async function handleStatusChange(item, nextStatus) {
        if (!item?.id || state.pendingIds.has(item.id)) return;
        state.pendingIds.add(item.id);
        state.errorMessage = '';
        state.statusMessage = '';
        render();

        try {
            const payload = await requestJson(`${STAFF_INQUIRIES_URL}/${encodeURIComponent(item.id)}`, {
                method: 'PATCH',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ status: nextStatus })
            });
            const updatedItem = payload?.item || { ...item, status: nextStatus };
            const previousStatus = item.status === 'answered' ? 'answered' : 'new';
            const resolvedStatus = updatedItem.status === 'answered' ? 'answered' : 'new';

            if (previousStatus !== resolvedStatus) {
                state.counts[previousStatus] = Math.max(0, state.counts[previousStatus] - 1);
                state.counts[resolvedStatus] = state.counts[resolvedStatus] + 1;
            }
            if (resolvedStatus !== state.activeTab) {
                state.items = state.items.filter((entry) => entry.id !== item.id);
            } else {
                state.items = state.items.map((entry) => (entry.id === item.id ? updatedItem : entry));
            }
            state.statusMessage = resolvedStatus === 'answered'
                ? 'Soru cevaplandı olarak işaretlendi.'
                : 'Soru yeni sekmesine alındı.';
            updateHomeBadges();
        } catch (error) {
            console.error('Staff inquiry status update failed.', { errorName: error?.name || 'Error' });
            state.errorMessage = error?.message || 'Durum güncellenemedi. Lütfen tekrar deneyin.';
        } finally {
            state.pendingIds.delete(item.id);
            render();
        }
    }

    async function handleSaveNote(item) {
        if (!item?.id || state.pendingIds.has(item.id)) return;
        const draftText = state.noteDrafts.has(item.id)
            ? state.noteDrafts.get(item.id)
            : String(item.staff_note || '');
        if (countNoteCharacters(draftText) > INQUIRY_NOTE_MAX_LENGTH) {
            state.noteErrors.set(item.id, `Not metni en fazla ${INQUIRY_NOTE_MAX_LENGTH} karakter olabilir.`);
            render();
            return;
        }

        state.pendingIds.add(item.id);
        state.noteErrors.delete(item.id);
        state.errorMessage = '';
        state.statusMessage = '';
        render();

        try {
            if (state.staleNoteIds.has(item.id)) {
                const reloaded = await loadInquiries(state.activeTab, { silentError: true });
                if (!reloaded) {
                    state.editingNoteIds.add(item.id);
                    state.noteDrafts.set(item.id, draftText);
                    state.noteErrors.set(item.id, 'Güncel not yüklenemedi. Lütfen tekrar deneyin.');
                    return;
                }
                state.staleNoteIds.delete(item.id);
                const stillInTab = state.items.some((entry) => entry.id === item.id);
                if (!stillInTab) {
                    state.editingNoteIds.delete(item.id);
                    state.noteDrafts.delete(item.id);
                    state.noteErrors.delete(item.id);
                    state.orphanedNoteDraft = {
                        message: 'Not başka bir yetkili tarafından güncellendi ve soru bu sekmeden taşındı veya silindi. Kaydedilmemiş taslağınızı aşağıdan kopyalayabilirsiniz.',
                        text: draftText
                    };
                    return;
                }
                state.editingNoteIds.add(item.id);
                state.noteDrafts.set(item.id, draftText);
                state.noteErrors.set(
                    item.id,
                    'Güncel not yukarıda gösteriliyor; kaydetmek için tekrar Kaydet’e basın.'
                );
                return;
            }

            const payload = await requestJson(`${STAFF_INQUIRIES_URL}/${encodeURIComponent(item.id)}/note`, {
                method: 'PUT',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    note: draftText,
                    expected_note_updated_at: item.staff_note_updated_at ?? null
                })
            });
            const updatedItem = payload?.item;
            if (updatedItem) {
                state.items = state.items.map((entry) => (entry.id === item.id ? updatedItem : entry));
            }
            state.editingNoteIds.delete(item.id);
            state.noteDrafts.delete(item.id);
            state.noteErrors.delete(item.id);
            state.staleNoteIds.delete(item.id);
            state.statusMessage = updatedItem?.staff_note ? 'Not kaydedildi.' : 'Not silindi.';
        } catch (error) {
            console.error('Staff inquiry note update failed.', { errorName: error?.name || 'Error' });
            if (error?.status === 409 || error?.code === 'INQUIRY_NOTE_CONFLICT') {
                const reloaded = await loadInquiries(state.activeTab, { silentError: true });
                if (!reloaded) {
                    state.staleNoteIds.add(item.id);
                    state.editingNoteIds.add(item.id);
                    state.noteDrafts.set(item.id, draftText);
                    state.noteErrors.set(
                        item.id,
                        'Not başka bir yetkili tarafından güncellendi, ancak güncel not yüklenemedi. Kaydet’e basarak yeniden yüklemeyi deneyin.'
                    );
                } else {
                    state.staleNoteIds.delete(item.id);
                    const stillInTab = state.items.some((entry) => entry.id === item.id);
                    if (!stillInTab) {
                        state.editingNoteIds.delete(item.id);
                        state.noteDrafts.delete(item.id);
                        state.noteErrors.delete(item.id);
                        state.orphanedNoteDraft = {
                            message: 'Not başka bir yetkili tarafından güncellendi ve soru bu sekmeden taşındı veya silindi. Kaydedilmemiş taslağınızı aşağıdan kopyalayabilirsiniz.',
                            text: draftText
                        };
                    } else {
                        state.editingNoteIds.add(item.id);
                        state.noteDrafts.set(item.id, draftText);
                        state.noteErrors.set(
                            item.id,
                            'Not başka bir yetkili tarafından güncellendi. Güncel not yukarıda gösteriliyor.'
                        );
                    }
                }
            } else {
                state.noteErrors.set(item.id, error?.message || 'Not kaydedilemedi. Lütfen tekrar deneyin.');
            }
        } finally {
            state.pendingIds.delete(item.id);
            render();
        }
    }

    async function handleDeleteInquiry(item) {
        if (!item?.id || state.pendingIds.has(item.id)) return;
        state.pendingIds.add(item.id);
        state.errorMessage = '';
        state.statusMessage = '';
        render();

        try {
            const payload = await requestJson(`${STAFF_INQUIRIES_URL}/${encodeURIComponent(item.id)}`, {
                method: 'DELETE',
                headers: { Accept: 'application/json' }
            });
            if (payload?.deleted !== false) {
                const itemStatus = item.status === 'answered' ? 'answered' : 'new';
                state.counts[itemStatus] = Math.max(0, state.counts[itemStatus] - 1);
                state.items = state.items.filter((entry) => entry.id !== item.id);
                state.confirmDeleteId = null;
                state.statusMessage = 'Soru silindi.';
                updateHomeBadges();
            }
        } catch (error) {
            console.error('Staff inquiry delete failed.', { errorName: error?.name || 'Error' });
            state.errorMessage = error?.message || 'Soru silinemedi. Lütfen tekrar deneyin.';
        } finally {
            state.pendingIds.delete(item.id);
            render();
        }
    }

    const handleWorkspaceViewChanged = (event) => {
        if (event.detail?.viewName === 'inquiries') {
            void loadInquiries(state.activeTab);
        }
    };

    const handleKeydown = (event) => {
        if (event.key === 'Escape' && state.confirmDeleteId) {
            event.preventDefault();
            event.stopPropagation();
            const cancelledId = state.confirmDeleteId;
            state.confirmDeleteId = null;
            render();
            findInquiryActionButton(rootElement, cancelledId, 'request-delete-inquiry')?.focus();
        }
    };

    document.addEventListener('workspace:view-changed', handleWorkspaceViewChanged);
    rootElement.addEventListener('keydown', handleKeydown);

    render();
    // Staff home açıldığında yalnızca bir kez yeni soru sayısını getir (polling yok).
    void loadInquiries('new', { silentError: true });

    return {
        refresh: (status = state.activeTab) => loadInquiries(status),
        destroy() {
            if (state.draftRetryTimer) clearTimeout(state.draftRetryTimer);
            document.removeEventListener('workspace:view-changed', handleWorkspaceViewChanged);
            rootElement.removeEventListener('keydown', handleKeydown);
        }
    };
}
