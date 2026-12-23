import { PHYSICAL_STATUS_LABELS, PHYSICAL_PDF_EDIT_STATUSES } from '../config/physical-statuses.js';
import { renderPhysicalReceiptDialog, closePhysicalReceiptDialog } from './physical-receipt-dialog.js';
import { renderPhysicalReceiptDraft, renderPhysicalReceiptControls } from './physical-receipt-view.js';
import {
    createApplicationQueueTable,
    createStatusWithMigrationBadge,
    createStudentNameWithMissingDocBadge,
    formatQueueDate
} from './application-queue-table.js';
import { buildPhysicalPdfUrl } from './physical-intake-client.js';
import { bindPhysicalUppercaseInput } from './physical-uppercase-input.js';
import {
    createAcademicTermEditSelect,
    createAcademicTermPicker,
    createApplicationQueueFilters
} from './application-queue-filters.js';
import { formatAcademicTermLabel } from '../shared/academicTerm.js';
import { PHYSICAL_RECEIPT_TEMPLATE_VERSION } from '../shared/physical-receipt-version.js';
import { createMissingDocumentDetailBanner, isMissingDocumentsEligible } from './missingDocumentDialog.js';

const STATUS_LABELS = PHYSICAL_STATUS_LABELS;
const FILTERS = [
    ['all', 'Tüm durumlar'],
    ['under_review', 'İncelemede'],
    ['approved', 'Onaylandı'],
    ['sent_to_migration', 'Göç İdaresi İnceliyor'],
    ['migration_missing_documents', 'Göç: Eksik evrak'],
    ['migration_approved', 'Göç İdaresi tarafından onayladı'],
    ['noted', 'Notu olanlar'],
    ['not_noted', 'Notu olmayanlar']
];


function text(document, tag, value, className = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.textContent = value;
    return node;
}

function button(document, label, run, className = 'btn btn-outline') {
    const node = text(document, 'button', label);
    node.type = 'button';
    node.className = className;
    node.addEventListener('click', run);
    return node;
}

function select(document, options) {
    const node = document.createElement('select');
    node.className = 'glass-input';
    options.forEach(([value, label]) => {
        const option = text(document, 'option', label);
        option.value = value;
        node.append(option);
    });
    return node;
}

function formatDeliveryDate(document, item) {
    const cell = document.createElement('span');
    const date = String(item.application_date || item.submitted_at || '').slice(0, 10);
    const match = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const dateLabel = match ? `${match[3]}.${match[2]}.${match[1]}` : '—';
    const dateText = text(document, 'span', dateLabel);
    dateText.className = 'physical-delivery-date';
    cell.append(dateText);
    const instant = new Date(item.submitted_at || '');
    if (Number.isFinite(instant.valueOf())) {
        const timeText = text(document, 'small', new Intl.DateTimeFormat('tr-TR', {
            hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul'
        }).format(instant));
        timeText.className = 'physical-delivery-time';
        cell.append(document.createElement('br'), timeText);
    }
    return cell;
}

/** Reads the physical filter controls. academic_term (kept by the picker, not a form field) is included only when it narrows the list. */
function readFilterQuery(form, academicTerm = 'all') {
    const query = {
        q: form.querySelector('[name="q"]')?.value || '',
        status: form.elements.namedItem('status')?.value || 'all',
        from_date: form.elements.namedItem('from_date')?.value || '',
        to_date: form.elements.namedItem('to_date')?.value || ''
    };
    if (form.elements.namedItem('reminder')?.checked) query.reminder = 'due';
    if (academicTerm && academicTerm !== 'all') query.academic_term = academicTerm;
    return query;
}

function createFilters(document, state, handlers) {
    const form = createApplicationQueueFilters(document, {
        query: state.query || { q: '', status: 'all', from_date: '', to_date: '', reminder: 'all' },
        statusOptions: FILTERS,
        idPrefix: 'staff-physical',
        disabled: Boolean(state.loading),
        onSubmit: handlers.search
    });
    const search = form.querySelector('[name="q"]');
    const currentTerm = () => state.query?.academic_term || 'all';
    /* Çevrimiçi listeyle aynı canlı arama ve anlık filtreleme davranışını uygular. */
    if (typeof handlers.queryChange === 'function') {
        search?.addEventListener('input', () => handlers.queryChange(readFilterQuery(form, currentTerm()), true));
        form.querySelectorAll('select, input[type="date"], input[type="checkbox"]').forEach((input) => {
            input.addEventListener('change', () => handlers.queryChange(readFilterQuery(form, currentTerm()), false));
        });
    }
    return form;
}

function createPagination(document, pagination, handlers) {
    const row = document.createElement('div');
    row.className = 'staff-applications-pagination';
    const page = Number(pagination?.page) || 1;
    const totalPages = Math.max(1, Number(pagination?.total_pages) || 1);
    const totalItems = pagination?.total_items ?? pagination?.total ?? 0;
    const previous = button(document, 'Önceki', () => handlers.page(page - 1), 'btn btn-primary');
    previous.dataset.action = 'previous-page';
    previous.disabled = page <= 1;
    const pages = text(document, 'p', `Sayfa ${page} / ${totalPages} · ${totalItems} kayıt`);
    const next = button(document, 'Sonraki', () => handlers.page(page + 1), 'btn btn-primary');
    next.dataset.action = 'next-page';
    next.disabled = page >= totalPages;
    row.append(previous, pages, next);
    return row;
}

function createQueueError(document, state, onRetry) {
    const panel = document.createElement('section');
    panel.className = 'staff-applications-state';
    const message = state.errorStatus === 401
        ? 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.'
        : 'Fiziksel teslimler yüklenemedi. Lütfen tekrar deneyin.';
    const retry = button(document, 'Tekrar dene', () => onRetry?.(), 'btn btn-outline');
    retry.dataset.action = 'retry-queue';
    panel.append(text(document, 'p', message), retry);
    return panel;
}

function formatReceiptSummary(item) {
    if (item.receipt_state && (item.receipt_metadata_version !== item.metadata_version || item.receipt_template_version !== PHYSICAL_RECEIPT_TEMPLATE_VERSION)) {
        return 'A4 güncel değil';
    }
    const stateLabel = item.receipt_state === 'ready' ? 'Hazır' : (item.receipt_state || 'Hazırlanmadı');
    return `${stateLabel}${item.receipt_print_status ? ` · ${item.receipt_print_status}` : ''}`;
}

function renderQueue(document, panel, options) {
    const { state, handlers } = options;
    const createButton = button(document, 'Fiziksel Dosya Gir', handlers.newReceipt, 'btn btn-primary');
    createButton.dataset.action = 'new-physical-intake';
    const filters = createFilters(document, state, handlers);
    panel.append(createButton, filters);
    if (state.receiptDelivery) {
        const links = document.createElement('div'); links.className = 'physical-pdf-actions';
        for (const [label, url] of [['PDF’i Aç', state.receiptDelivery.previewUrl], ['PDF İndir', state.receiptDelivery.downloadUrl]]) {
            const link = text(document, 'a', label); link.href = url; link.target = '_blank'; link.rel = 'noopener'; link.className = 'btn btn-outline'; links.append(link);
        }
        panel.append(links);
    }
    panel.append(createAcademicTermPicker(document, {
        termCounts: state.termCounts,
        activeTerm: state.query?.academic_term || 'all',
        onSelect: (term) => handlers.search(readFilterQuery(filters, term))
    }));
    if (state.loading && !state.result) {
        panel.append(text(document, 'p', 'Fiziksel teslimler yükleniyor…', 'staff-applications-state'));
        return;
    }
    if (state.error) {
        panel.append(createQueueError(document, state, handlers.retry || handlers.search));
        return;
    }
    if (!state.result?.items.length) {
        panel.append(text(document, 'p', 'Görüntülenecek fiziksel teslim bulunamadı.', 'staff-applications-state'));
        return;
    }
    const shouldLoadNotes = !state.loading && !(state.recordNotes && state.recordNotesResult === state.result);
    if (shouldLoadNotes && state.recordNotes) {
        state.recordNotesResult = state.result;
    }
    const table = createApplicationQueueTable(document, state.result.items, {
        statusLabel: status => STATUS_LABELS[status] || status,
        headers: ['', 'Pasaport No', 'Takip No', 'Ad Soyad', 'Teslim Tarihi', 'Ofis Durumu', 'PDF', 'A4', ''],
        noteKind: 'physical',
        noteId: item => item.id,
        initialNotes: state.recordNotes,
        skipNoteLoad: !shouldLoadNotes,
        onNoteChange: (updatedNote, id) => {
            state.recordNotes?.set(id, updatedNote);
        },
        values: item => [
            item.passport_number || '—',
            item.tracking_reference || '—',
            createStudentNameWithMissingDocBadge(document, [item.first_name, item.last_name].filter(Boolean).join(' ') || '—', item),
            formatDeliveryDate(document, item),
            item.processing_closed_at
                ? 'Ofis işlemi kapalı'
                : createStatusWithMigrationBadge(
                    document,
                    STATUS_LABELS[item.status] || item.status,
                    item.status === 'sent_to_migration' && item.migration_office_state === 'missing_documents'
                        ? {
                            state: 'missing_documents',
                            deadline: item.migration_office_deadline ?? null,
                            note: item.migration_office_note || ''
                        }
                        : null
                ),
            item.current_pdf_id ? 'PDF var' : 'PDF yok',
            formatReceiptSummary(item)
        ],
        actions: item => {
            const isDeleting = state.deletingId === item.id;
            const studentName = [item.first_name, item.last_name].filter(Boolean).join(' ');
            return [
                { label: 'Detay', action: 'open-detail', isDisabled: isDeleting, run: () => handlers.open(item.id) },
                {
                    label: 'İndir',
                    action: 'download-physical-pdf',
                    isDisabled: isDeleting || !item.current_pdf_id,
                    ariaLabel: 'Güncel PDF’i indir',
                    run: () => document.defaultView?.open(buildPhysicalPdfUrl(item.id, item.current_pdf_id, 'download'), '_blank', 'noopener')
                },
                {
                    label: isDeleting ? 'Siliniyor…' : 'Sil',
                    action: 'delete',
                    isDisabled: isDeleting,
                    ariaLabel: `${studentName || item.tracking_reference || 'Fiziksel teslim'} kaydını kalıcı olarak sil`,
                    run: (event) => {
                        void handlers.deleteIntake?.(item, event?.currentTarget || null);
                    }
                }
            ];
        }
    });
    table.querySelectorAll('button[data-action="delete"]').forEach((deleteBtn) => {
        deleteBtn.classList.remove('btn-outline');
        deleteBtn.classList.add('btn-danger', 'btn-permanent-delete');
    });
    const tableWrap = document.createElement('div');
    tableWrap.className = 'staff-applications-table-wrap';
    tableWrap.append(table);
    panel.append(tableWrap, createPagination(document, state.result.pagination, handlers));
}

function createField(document, form, options) {
    const label = text(document, 'label', options.label);
    const input = document.createElement('input');
    input.className = 'glass-input';
    input.name = options.name;
    input.id = `physical-${options.name}`;
    input.value = options.draft[options.name] || '';
    input.maxLength = options.name.includes('name') ? 120 : 64;
    input.required = options.name !== 'student_number';
    label.htmlFor = input.id;
    bindPhysicalUppercaseInput(input, value => { options.draft[options.name] = value; });
    form.append(label, input);
    return input;
}

function createDraftPreview(document, state) {
    const section = document.createElement('section');
    const preview = text(document, 'a', 'Oluşturulan PDF’i Aç ve Kontrol Et');
    preview.className = 'btn';
    preview.href = state.previewUrl;
    preview.target = '_blank';
    preview.rel = 'noopener';
    section.append(preview, text(document, 'p', 'Ad, soyad ve pasaport numarasını başvuru formuyla karşılaştırın.'));
    return section;
}

function renderCreate(document, panel, options) {
    const { state, handlers } = options;
    if (state.isMetadataFirst) { renderPhysicalReceiptDraft(panel, state, handlers); return; }
    panel.append(button(document, 'Listeye Dön', handlers.back), text(document, 'h3', 'Öğrenci Bilgileri'));
    panel.append(createDraftPreview(document, state));
    const form = document.createElement('form');
    form.className = 'physical-intake-form';
    [['first_name', 'Ad'], ['last_name', 'Soyad'], ['passport_number', 'Pasaport No']].forEach(([name, label]) => createField(document, form, { name, label, draft: state.draft }));
    const type = select(document, [['initial', 'İlk başvuru'], ['renewal', 'Uzatma'], ['transition', 'Geçiş başvurusu']]);
    type.id = 'physical-application-type';
    type.value = state.draft.application_type;
    const label = text(document, 'label', 'Başvuru Türü');
    label.htmlFor = type.id;
    type.addEventListener('change', () => { state.draft.application_type = type.value; });
    const submit = button(document, 'Kaydet', () => {});
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    form.addEventListener('submit', event => { event.preventDefault(); handlers.create(); });
    form.append(label, type, submit);
    panel.append(form);
}

function createFileRow(document, intake, file, handlers) {
    const row = document.createElement('li');
    row.append(text(document, 'strong', 'Güncel PDF'),
        text(document, 'p', `${formatQueueDate(file.uploaded_at)} · ${(file.byte_size / 1048576).toFixed(2)} MB · Kaydedildi`));
    const actions = document.createElement('div');
    actions.className = 'physical-pdf-actions';
    [['preview', 'PDF’i Aç'], ['download', 'İndir']].forEach(([action, label]) => {
        const link = text(document, 'a', label);
        link.className = 'btn btn-outline';
        link.href = buildPhysicalPdfUrl(intake.id, file.id, action);
        link.target = '_blank';
        link.rel = 'noopener';
        actions.append(link);
    });
    if (PHYSICAL_PDF_EDIT_STATUSES.includes(intake.status) && !intake.processing_closed_at) {
        actions.insertBefore(button(document, 'Sil', handlers.deletePdf), actions.lastChild);
        actions.append(button(document, 'Düzenle', handlers.preparePdf));
    }
    row.append(actions);
    return row;
}

function createPdfControls(document, detail, handlers) {
    const section = document.createElement('section');
    const history = document.createElement('ul');
    history.className = 'physical-pdf-history';
    const currentPdf = detail.files.find(file => file.id === detail.intake.current_pdf_id);
    if (currentPdf) history.append(createFileRow(document, detail.intake, currentPdf, handlers));
    section.append(history);
    if (!currentPdf) {
        section.append(text(document, 'p', 'Bu kayda bağlı güncel PDF yok.'));
        if (PHYSICAL_PDF_EDIT_STATUSES.includes(detail.intake.status) && !detail.intake.processing_closed_at) {
            section.append(button(document, 'PDF Ekle', handlers.preparePdf));
        }
    }
    return section;
}

function createRejectionForm(document, options) {
    const { state, handlers } = options;
    const form = document.createElement('form');
    form.className = 'physical-intake-form';
    const label = text(document, 'label', 'Ret gerekçesi (zorunlu)');
    const reason = document.createElement('textarea');
    reason.id = 'physical-rejection-reason';
    reason.className = 'glass-input';
    reason.rows = 4;
    reason.required = true;
    reason.minLength = 5;
    reason.maxLength = 2000;
    reason.value = state.rejectionReason || '';
    label.htmlFor = reason.id;
    reason.addEventListener('input', () => { state.rejectionReason = reason.value; });
    const submit = button(document, 'Gerekçeyle Reddet', () => {});
    submit.type = 'submit';
    form.addEventListener('submit', event => { event.preventDefault(); handlers.saveRejection(reason.value); });
    form.append(label, reason, submit, button(document, 'Vazgeç', handlers.cancelReject));
    return form;
}

/**
 * Adds the Dönem select to the metadata edit form that physical-receipt-view builds. The select writes into the same
 * draft, so that form's submit saves it with the other metadata fields.
 */
function attachAcademicTermToMetadataForm(document, panel, state) {
    const saveButton = [...panel.querySelectorAll('button[type="submit"]')].find((node) => node.textContent === 'Bilgileri Kaydet');
    const form = saveButton?.form;
    if (!form || form.querySelector('[name="academic_term"]')) return;
    const label = text(document, 'label', 'Dönem');
    const select = createAcademicTermEditSelect(document, state.metadataDraft.academic_term, { id: 'physical-academic-term' });
    label.htmlFor = select.id;
    select.addEventListener('change', () => { state.metadataDraft.academic_term = select.value; });
    form.insertBefore(label, saveButton);
    form.insertBefore(select, saveButton);
}

function renderDetail(document, panel, options) {
    const { state, handlers } = options;
    const detail = state.detail;
    const intake = detail.intake;
    const isDeleting = state.deletingId === intake.id;
    panel.append(button(document, 'Listeye Dön', handlers.back),
        text(document, 'h3', `${intake.first_name} ${intake.last_name}`),
        text(document, 'p', `${intake.application_type === 'transition' ? 'Geçiş başvurusu' : intake.application_type === 'renewal' ? 'Uzatma' : 'İlk başvuru'} · ${STATUS_LABELS[intake.status]}`),
        text(document, 'p', `Pasaport: ${intake.passport_number || '—'} · ${intake.linked_application_id ? 'Online başvuruya bağlı' : 'Bağımsız fiziksel teslim'}`),
        text(document, 'p', `Dönem: ${formatAcademicTermLabel(intake.academic_term, 'tr') || '—'}`));
    const actions = document.createElement('div');
    actions.className = 'physical-status-actions';
    for (const [status, label] of Object.entries(STATUS_LABELS)) {
        const action = button(document, label, () => status === 'rejected' ? handlers.reject(intake) : handlers.mutate(intake, 'status', status));
        action.disabled = isDeleting || !detail.allowed_transitions.includes(status);
        if (status === intake.status) {
            action.setAttribute('aria-current', 'true');
            action.classList.add('is-current');
        }
        if (action.disabled && status !== intake.status) action.title = 'Bu kayıt için durum değişikliği kullanılamıyor.';
        actions.append(action);
    }
    const studentName = [intake.first_name, intake.last_name].filter(Boolean).join(' ');
    const deleteBtn = button(
        document,
        isDeleting ? 'Siliniyor…' : 'Sil',
        (event) => { void handlers.deleteIntake?.(intake, event?.currentTarget || null); },
        'btn btn-danger btn-permanent-delete'
    );
    deleteBtn.dataset.action = 'delete';
    deleteBtn.disabled = isDeleting;
    deleteBtn.setAttribute('aria-label', `${studentName || intake.tracking_reference || 'Fiziksel teslim'} kaydını kalıcı olarak sil`);
    actions.append(deleteBtn);
    panel.append(actions);
    const queueItem = state.result?.items?.find((item) => item?.id === intake.id) || null;
    const missingDocBanner = createMissingDocumentDetailBanner(
        document,
        state.missingDocuments || detail.missingDocuments,
        {
            record: intake,
            queueItem,
            receive: isMissingDocumentsEligible(intake) && !isDeleting
                ? handlers.getMissingDocumentsReceiveOptions?.(intake)
                : null
        }
    );
    if (missingDocBanner) panel.append(missingDocBanner);
    if (isMissingDocumentsEligible(intake) && typeof handlers.openMissingDocuments === 'function') {
        const missingDocRow = document.createElement('div');
        missingDocRow.className = 'physical-missing-doc-actions';
        const missingDocBtn = button(
            document,
            'Eksik evrak mesajı gönder',
            (event) => { handlers.openMissingDocuments(intake, event?.currentTarget || null); },
            'btn btn-primary'
        );
        missingDocBtn.dataset.action = 'open-missing-documents-dialog';
        missingDocBtn.disabled = isDeleting;
        missingDocRow.append(missingDocBtn);
        panel.append(missingDocRow);
    }
    if (!intake.current_pdf_id) panel.append(text(document, 'p', 'Dijital dosya PDF’i henüz eklenmedi. Fiziksel evrakın işlem durumunu güncelleyebilirsiniz.'));
    if (intake.rejection_reason) panel.append(text(document, 'p', `Ret gerekçesi: ${intake.rejection_reason}`));
    if (state.isRejecting) panel.append(createRejectionForm(document, { state, handlers }));
    renderPhysicalReceiptControls(panel, state, handlers);
    if (state.isEditingMetadata && state.metadataDraft) attachAcademicTermToMetadataForm(document, panel, state);
    panel.append(createPdfControls(document, detail, handlers));
}

/** Renders a physical workspace without HTML interpolation.
 * @param {HTMLElement} root Mount. @param {object} state Current view. @param {object} handlers User actions.
 * @returns {void} Replaces the workspace contents.
 */
export function renderPhysicalIntakes(root, state, handlers) {
    if (state.view === 'create' && state.isMetadataFirst) { renderPhysicalReceiptDialog(root, state, handlers); return; }
    closePhysicalReceiptDialog(root);
    const document = root.ownerDocument;
    const view = document.defaultView;
    const scrollY = view?.scrollY || 0;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusedName = focused?.name;
    const selectionStart = focused?.selectionStart;
    const selectionEnd = focused?.selectionEnd;

    const panel = document.createElement('div');
    panel.className = 'staff-applications-queue physical-intake-panel';
    panel.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    const defaultNotice = state.view === 'queue' && (state.result || state.loading || state.error)
        ? ''
        : 'Fiziksel teslimler yükleniyor…';
    const notice = text(document, 'p', state.message || defaultNotice, 'staff-applications-state physical-intake-notice');
    notice.setAttribute('role', 'status');
    notice.id = 'physical-intake-notice';
    panel.append(notice);
    if (state.view === 'create') renderCreate(document, panel, { state, handlers });
    if (state.view === 'detail' && state.detail) renderDetail(document, panel, { state, handlers });
    if (state.view === 'queue') renderQueue(document, panel, { state, handlers });
    root.replaceChildren(panel);
    root.dataset.staffView = state.view;

    /* Yeniden çizim sırasında arama ve filtre odağını korur. */
    if (focusedName) {
        const replacement = panel.querySelector(`[name="${focusedName}"]`);
        replacement?.focus?.({ preventScroll: true });
        if (selectionStart !== null && selectionStart !== undefined) {
            replacement?.setSelectionRange?.(selectionStart, selectionEnd);
        }
    }
    if (scrollY > 0) view?.scrollTo?.({ top: scrollY, behavior: 'instant' });
}
