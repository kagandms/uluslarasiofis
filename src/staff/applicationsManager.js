import { formatApplicationTimestamp } from '../shared/application-timestamps.js';
import { formatUpdateWithReason } from './update-reason.js';
import { PDFJS_VERSION } from '../config/pdfjs-version.js';
import { listRequiredDocumentAnswers } from '../shared/document-conditions.js';
import { isPlausibleBirthDate } from '../shared/age.js';
import { PUBLIC_MESSAGES } from '../public/i18n/messages.js';
import { downloadApplicationArchive, createArchiveFilename } from './applicationArchive.js';
import { createStudentFilename } from '../shared/studentFilename.js';
import { mergeDocumentsToPdf, downloadPdfFile } from '../services/pdfMergerService.js';
import { listSentToMigrationApplications, runMigrationBulkExport } from './migrationBulkArchive.js';
import { readDocumentAccessMessage } from './documentAccessMessages.js';
import { createApplicationPdfDownloadControl } from '../ui/applicationPdfDownloadControl.js';
import { openTebligatDialog } from '../ui/tebligatDialog.js';
import { createTebligatEventsPanel } from './tebligatEvents.js';
import { canPrintTebligat } from '../shared/tebligatPage.js';
import {
    ACADEMIC_TERM_ALL,
    createAcademicTermEditSelect,
    createAcademicTermPicker,
    createApplicationQueueFilters,
    PRE_REVIEW_FILTER_OPTIONS,
    splitNoteStatus
} from './application-queue-filters.js';
import {
    createPreReviewBadge,
    createStatusWithMigrationBadge,
    createStatusWithPreReviewBadge,
    createStudentNameWithMissingDocBadge
} from './application-queue-table.js';
import { formatAcademicTermLabel, isValidAcademicTerm } from '../shared/academicTerm.js';
import { getSharedPdfWorker, runTwoStageApplicationPreReview } from './preReviewRunner.js';
import { describeGocnetPreparationError, readRegistrationNumberFromForm, resolveRegistrationNumber } from './gocnet-transfer.js';
import { currentIstanbulYear } from '../shared/istanbulYear.js';
import { requestGocnetCorrection } from './gocnet-correction-dialog.js';
import { createRecordNoteButton, loadTableRecordNotes } from './record-note.js';
import { confirmPermanentDelete, formatPermanentDeleteError } from './permanentDeleteDialog.js';
import {
    createMissingDocumentDetailBanner,
    formatIstanbulDateTime,
    isMissingDocumentsEligible,
    MISSING_DOCUMENTS_OPEN_ERROR,
    openMissingDocumentDialog
} from './missingDocumentDialog.js';
import {
    appendEditableDetailItem,
    createApplicationFieldEditController,
    isApplicationFieldEditingAllowed,
    readFieldEditErrorMessage
} from './application-field-edit.js';

/** Detail-grid key of the Dönem row; it is edited with its own select, not the text-field editor. */
const ACADEMIC_TERM_DETAIL_KEY = 'academic_term';

/**
 * Applications reviewed at the same time per tab. One at a time: a two-stage run already reads each PDF once, and a
 * single worker keeps peak PDF memory and main-thread work low enough that browsers do not OOM or freeze.
 */
const BATCH_PRE_REVIEW_CONCURRENCY = 1;
/** Pause between two applications of a batch run, so the staff tab keeps responding (services.batchPreReviewItemDelayMs). */
const BATCH_PRE_REVIEW_ITEM_DELAY_MS = 300;
/** Web Lock that lets only one tab of a browser run the background Ön Kontrol batch at a time. */
const PRE_REVIEW_BATCH_LOCK_NAME = 'itu-staff-pre-review-batch';
/** Unscanned applications fetched per continuous-scan round. */
const BATCH_PRE_REVIEW_PAGE_SIZE = 25;
/** Upper bound for the random page used to spread several PCs across the unscanned backlog. */
const BATCH_PRE_REVIEW_MAX_PAGE = 20;
/** Delay before the background Ön Kontrol probe after the staff page loads (services.autoStartBackground). */
const BACKGROUND_PRE_REVIEW_START_DELAY_MS = 1500;

function shuffleInPlace(list) {
    for (let index = list.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [list[index], list[swapIndex]] = [list[swapIndex], list[index]];
    }
    return list;
}

const STATUS_LABELS = Object.freeze({
    draft: 'Taslak',
    submitted: 'Gönderildi', under_review: 'İncelemede', resubmission_required: 'Yeniden yükleme gerekli',
    approved_for_processing: 'İşleme alınmak üzere onaylandı', sent_to_migration: 'Göç İdaresi inceliyor',
    migration_approved: 'Göç İdaresi tarafından onaylandı', completed: 'Tamamlandı', cancelled: 'İptal edildi', rejected: 'Reddedildi'
});
const DOCUMENT_STATE_LABELS = Object.freeze({
    pending: 'İnceleme bekliyor', under_review: 'İnceleniyor', approved: 'Onaylandı',
    resubmission_required: 'Yeniden yükleme gerekli', submitted: 'Gönderildi',
    finalized: 'Yüklendi', clean: 'Temiz', unsafe: 'Güvenli değil', failed: 'Başarısız',
    complete: 'Tamamlandı'
});
const STATUS_FILTERS = Object.freeze([
    ['all', 'Tüm durumlar'], ['draft', 'Taslaklar'], ['under_review', 'İncelemede'],
    ['resubmission_required', 'Yeniden yükleme gerekli'], ['approved', 'Onaylandı'],
    ['migration', 'Göç İdaresi İnceliyor'],
    ['migration_missing_documents', 'Göç: Eksik evrak'],
    ['migration_approved', 'Göç İdaresi tarafından onayladı'],
    ['noted', 'Notu olanlar'], ['not_noted', 'Notu olmayanlar']
]);
/** Açık önizleme bu süre dolunca kapanır; belge boş ekranda unutulmasın. */
export const PREVIEW_LIFETIME_MS = 10 * 60_000;
const SAFE_PREVIEW_MEDIA_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const WORKFLOW_STATUSES = Object.freeze([
    'under_review',
    'sent_to_migration',
    'migration_approved',
    'completed',
    'rejected'
]);
const STATUS_ACTION_LABELS = Object.freeze({
    under_review: 'İncelemede',
    sent_to_migration: 'Göç İdaresi İnceliyor',
    migration_approved: 'Göç İdaresi Tarafından Onaylandı',
    completed: 'Tamamlandı',
    rejected: 'Reddedildi'
});
const STATUS_ORDER = Object.freeze({
    submitted: 1,
    resubmission_required: 1,
    under_review: 2,
    approved_for_processing: 3,
    sent_to_migration: 4,
    migration_approved: 5,
    completed: 6
});

function isStatusRevert(currentStatus, targetStatus) {
    if (targetStatus === 'rejected') return false;
    return (STATUS_ORDER[targetStatus] || 0) < (STATUS_ORDER[currentStatus] || 0);
}

/* Ulaşılamayan durum düğmesi için veriden doğrulanabilen kısa açıklamayı döner. */
function readUnreachableStatusReason(currentStatus, targetStatus, documents) {
    if (currentStatus === 'under_review' && targetStatus === 'sent_to_migration'
        && Array.isArray(documents)
        && documents.some((doc) => doc && doc.required !== false && doc.review_status !== 'approved')) {
        return 'Önce tüm zorunlu belgeler onaylanmalı.';
    }
    return 'Bu duruma şu an geçilemez.';
}
const APPLICATION_DOCUMENT_ROUTE = (applicationId, code, action) =>
    `/api/staff/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(code)}/${action}`;

function createText(document, tag, className, value) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = value;
    return element;
}

function formatDate(value) {
    return formatApplicationTimestamp(value) || '—';
}

function displayValue(value) {
    if (value === null || value === undefined || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Evet' : 'Hayır';
    return String(value);
}

function readStatusLabel(status) {
    return STATUS_LABELS[status] || 'Durum bilgisi yok';
}

function readDocumentStateLabel(status) {
    if (!status) return 'Yüklenmemiş';
    return DOCUMENT_STATE_LABELS[status] || 'Durum bilgisi yok';
}

function createSelect(document, name, value, options) {
    const select = document.createElement('select');
    select.className = 'glass-input';
    select.name = name;
    options.forEach(([optionValue, label]) => {
        const option = document.createElement('option');
        option.value = optionValue;
        option.textContent = label;
        option.selected = optionValue === value;
        select.append(option);
    });
    return select;
}

/**
 * Builds the queue request body. `pre_review` and `reminder` are sent only when they narrow the list,
 * so the default payload keeps its existing keys.
 */
function buildQueueQuery(query) {
    const { pre_review: preReview, reminder, academic_term: academicTerm, ...rest } = query;
    return {
        ...rest,
        ...splitNoteStatus(query.status),
        ...(preReview && preReview !== 'all' ? { pre_review: preReview } : {}),
        ...(reminder === 'due' ? { reminder: 'due' } : {}),
        ...(academicTerm && academicTerm !== ACADEMIC_TERM_ALL ? { academic_term: academicTerm } : {})
    };
}

/** Reads every queue filter control of the online search form; the Dönem filter lives in the picker, so it is passed in. */
function readSearchFormQuery(form, academicTerm = ACADEMIC_TERM_ALL) {
    const query = {
        q: form.querySelector('[name="q"]').value,
        status: form.elements.namedItem('status').value,
        from_date: form.elements.namedItem('from_date').value,
        to_date: form.elements.namedItem('to_date').value,
        pre_review: form.elements.namedItem('pre_review').value,
        academic_term: academicTerm || ACADEMIC_TERM_ALL
    };
    if (form.elements.namedItem('reminder')?.checked) query.reminder = 'due';
    return query;
}

function createSearchForm(document, state, onSubmit, onChange) {
    const form = createApplicationQueueFilters(document, {
        query: state.query,
        statusOptions: STATUS_FILTERS,
        preReviewOptions: PRE_REVIEW_FILTER_OPTIONS,
        idPrefix: 'staff-application',
        disabled: state.loading,
        searchPlaceholder: 'ITU takip kodu, öğrenci no, telefon, ad, soyad veya pasaport no',
        onSubmit
    });
    const search = form.querySelector('[name="q"]');
    const currentTerm = () => state.query.academic_term || ACADEMIC_TERM_ALL;
    search.addEventListener('input', () => onChange(readSearchFormQuery(form, currentTerm()), true));
    form.querySelectorAll('select, input[type="date"], input[type="checkbox"]').forEach(input => {
        input.addEventListener('change', () => onChange(readSearchFormQuery(form, currentTerm()), false));
    });
    return form;
}

function createMigrationBulkExportReport(document, report) {
    const wrapper = document.createElement('section');
    wrapper.className = 'staff-bulk-export-report';
    wrapper.setAttribute('aria-label', 'Toplu indirme sonucu');
    const notAttempted = report.not_attempted ? `, ${report.not_attempted} başvuru denenmedi` : '';
    wrapper.append(createText(document, 'p', 'staff-applications-state',
        `${report.saved} / ${report.requested} başvuru indi (%${report.success_percent}). ${report.failed} başvuru inmedi${notAttempted}. Özet dosyası: ${report.summary_file}`));
    if (report.failed_entries.length > 0) {
        const list = document.createElement('ul');
        list.className = 'staff-bulk-export-failures';
        for (const entry of report.failed_entries) {
            const item = document.createElement('li');
            item.textContent = `${entry.name || 'İsimsiz'} (${entry.student_number || '—'}): ${entry.reason || 'Neden kaydedilmedi.'}`;
            list.append(item);
        }
        wrapper.append(list);
    }
    return wrapper;
}

/** Fills the progress box in place. Only this box is touched during an export, so the counters do not flicker. */
function fillBulkExportProgress(document, box, progress) {
    box.replaceChildren();
    if (!progress) return;
    if (progress.phase === 'list') {
        box.append(createText(document, 'p', 'staff-applications-state', 'Göç İdaresine gönderilen başvurular listeleniyor…'));
        return;
    }
    const bar = document.createElement('progress');
    bar.max = Math.max(progress.total, 1);
    bar.value = progress.done;
    bar.setAttribute('aria-label', 'Toplam ilerleme');
    // One percentage only: students finished out of all students in the export.
    const percent = progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100);
    box.append(bar, createText(document, 'p', 'staff-applications-state',
        `%${percent} · ${progress.done} / ${progress.total} öğrenci işlendi`));
    box.append(createText(document, 'p', 'staff-applications-state',
        `Başarılı: ${progress.saved} · Başarısız: ${progress.failed}`));
    let current = '';
    if (progress.phase === 'retry') {
        current = `${progress.index + 1}. öğrenci (${progress.name || 'İsimsiz'}) yeniden deneniyor: deneme ${progress.attempt}, ${Math.round(progress.retry_in_ms / 1000)} sn sonra.`;
    } else if (progress.phase === 'files' || progress.phase === 'start') {
        current = `Şu an: ${progress.index + 1}. öğrenci (${progress.name || 'İsimsiz'}).`;
    }
    if (current) box.append(createText(document, 'p', 'staff-applications-state', current));
}

function createBulkExportProgressBox(document, progress) {
    const box = document.createElement('div');
    box.className = 'staff-bulk-export-progress';
    box.dataset.bulkProgress = '';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    fillBulkExportProgress(document, box, progress);
    return box;
}

function createMigrationBulkExportAction(document, state, onExport) {
    const wrapper = document.createElement('div');
    wrapper.className = 'staff-bulk-export';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn staff-bulk-export-button';
    button.dataset.action = 'bulk-migration-export';
    const running = Boolean(state.bulkExportController);
    button.textContent = running ? 'Toplu indirme sürüyor…' : 'Göç İdaresine gönderilenlerin belgelerini klasöre indir';
    button.disabled = Boolean(running || state.archiveController || state.combinedPdfController);
    button.addEventListener('click', () => onExport());
    wrapper.append(button, createText(document, 'p', 'staff-applications-state',
        'Her başvuru için ZIP ve bir özet dosyası seçilen klasöre yazılır.'));
    if (running || state.bulkExportProgress) wrapper.append(createBulkExportProgressBox(document, state.bulkExportProgress));
    return wrapper;
}

function createQueueTable(document, items, onOpenDetail, onDownloadPdf, onDeleteApplication, combinedPdfApplicationId, deletingApplicationId, onSendToMigration, onRevertFromMigration, onResetDraftAccess, spreadsheetPending, spreadsheetErrors, onSpreadsheetTransfer, gocnetPending, gocnetResults, onGocnetTransfer, noteOptions = null, preReviewCardOptions = null) {
    const table = document.createElement('table');
    table.className = 'staff-applications-table';
    const headers = ['', 'Pasaport No', 'Ad Soyad', 'Durum', 'Gönderim Tarihi', 'Son Güncelleme', ''];
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    headers.forEach((header, index) => {
        const cell = createText(document, 'th', index === 0 ? 'staff-record-note-col' : '', header);
        if (index === 0) cell.setAttribute('aria-label', 'Not');
        headerRow.append(cell);
    });
    head.append(headerRow);
    const body = document.createElement('tbody');
    const noteEntries = [];
    items.forEach((item) => {
        const row = document.createElement('tr');
        if (item.id) row.dataset.applicationId = item.id;
        const isRowDeleting = deletingApplicationId === item.id;
        const studentName = [item.first_name, item.last_name].filter(Boolean).join(' ');
        const noteCell = document.createElement('td');
        noteCell.className = 'staff-record-note-cell';
        noteCell.dataset.label = 'Not';
        const { button, setNote } = createRecordNoteButton(document, {
            kind: 'online',
            id: item.id,
            studentName,
            note: noteOptions?.notesById?.get(item.id) ?? null,
            onChange: (updatedNote) => {
                noteOptions?.notesById?.set(item.id, updatedNote);
            }
        });
        noteCell.append(button);
        row.append(noteCell);
        if (item.id) noteEntries.push({ id: item.id, setNote });
        const values = [
            item.passport_number,
            createStudentNameWithMissingDocBadge(document, [item.first_name, item.last_name].filter(Boolean).join(' ') || '—', item),
            createStatusWithPreReviewBadge(document, createStatusWithMigrationBadge(
                document,
                readStatusLabel(item.status),
                item.status === 'sent_to_migration' ? item.migration_office : null
            ), item, preReviewCardOptions ? {
                onToggleReasonCard: preReviewCardOptions.onToggleReasonCard,
                onPreviewDocument: preReviewCardOptions.onPreviewDocument,
                isReasonCardOpen: preReviewCardOptions.openPreReviewCardId === item.id
            } : null),
            formatDate(item.submitted_at || item.created_at),
            formatUpdateWithReason(item)
        ];
        values.forEach((value, index) => {
            const cell = document.createElement('td');
            if (value?.nodeType) cell.append(value);
            else cell.textContent = displayValue(value);
            cell.dataset.label = headers[index + 1];
            row.append(cell);
        });
        const actionCell = document.createElement('td');
        actionCell.dataset.label = 'Detay';
        const actionGroup = document.createElement('div');
        actionGroup.className = 'staff-queue-actions';
        const canCheckGocnet = Boolean(item.submitted_at) && !item.deletion_state
            && !['draft', 'completed', 'cancelled', 'rejected'].includes(item.status);
        if (canCheckGocnet) {
            const gocnetButton = document.createElement('button');
            const result = gocnetResults[item.id];
            gocnetButton.type = 'button';
            gocnetButton.className = 'btn btn-outline btn-gocnet-transfer';
            gocnetButton.dataset.action = 'gocnet-transfer';
            gocnetButton.disabled = gocnetPending.has(item.id);
            gocnetButton.textContent = gocnetPending.has(item.id) ? 'GöçNet’e aktarılıyor…' : 'GöçNet’e aktar';
            gocnetButton.setAttribute('aria-label', gocnetButton.textContent);
            gocnetButton.addEventListener('click', () => onGocnetTransfer(item.id));
            actionGroup.append(gocnetButton);
            if (result) {
                const status = createText(document, 'span', 'staff-gocnet-transfer-status', result);
                status.setAttribute('role', 'status');
                actionGroup.append(status);
            }
        }
        const terminalStatus = ['cancelled', 'rejected'].includes(item.status);
        const canManageSpreadsheet = item.status !== 'draft' && !item.deletion_state && item.submitted_at
            && (!terminalStatus || ['present', 'pending'].includes(item.spreadsheet?.state));
        if (canManageSpreadsheet) {
            const spreadsheetButton = document.createElement('button');
            const isPresent = item.spreadsheet?.state === 'present';
            const retryAction = item.spreadsheet?.state === 'pending' ? item.spreadsheet.action : null;
            const isRemoveAction = retryAction === 'remove' || (!retryAction && isPresent);
            const isPending = spreadsheetPending.has(item.id);
            const activeSpreadsheetTransfer = spreadsheetPending.values().next().value;
            spreadsheetButton.type = 'button';
            spreadsheetButton.className = 'btn btn-spreadsheet-transfer';
            spreadsheetButton.dataset.action = 'spreadsheet-transfer';
            spreadsheetButton.dataset.spreadsheetState = isRemoveAction ? 'remove' : 'add';
            spreadsheetButton.disabled = isPending;
            spreadsheetButton.textContent = isPending ? (activeSpreadsheetTransfer === item.id ? 'İşleniyor…' : 'Sırada…')
                : retryAction ? (retryAction === 'add' ? 'Ekleme sonucunu doğrula' : 'Kaldırma sonucunu doğrula')
                    : isPresent ? 'Excelden kaldır' : 'Excel’e aktar';
            spreadsheetButton.setAttribute('aria-label', isPending
                ? (activeSpreadsheetTransfer === item.id ? 'E-Tablo işlemi sürüyor' : 'E-Tablo işlemi sırada')
                : spreadsheetButton.textContent);
            spreadsheetButton.addEventListener('click', () => onSpreadsheetTransfer(item.id, retryAction || (isPresent ? 'remove' : 'add')));
            actionGroup.append(spreadsheetButton);
            if (spreadsheetErrors[item.id]) {
                const error = createText(document, 'span', 'staff-spreadsheet-transfer-error', spreadsheetErrors[item.id]);
                error.setAttribute('role', 'alert');
                actionGroup.append(error);
            }
        }
        if (item.status === 'draft') {
            const reset = document.createElement('button');
            reset.type = 'button';
            reset.className = 'btn btn-outline';
            reset.dataset.action = 'staff-reset-access-code';
            reset.textContent = 'Devam kodunu yenile';
            reset.addEventListener('click', () => onResetDraftAccess(item.id));
            actionGroup.append(reset);
        }
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'btn btn-outline';
        action.dataset.action = 'open-detail';
        action.textContent = 'Detay';
        action.disabled = isRowDeleting;
        action.addEventListener('click', () => onOpenDetail(item.id));
        const isDownloadingPdf = combinedPdfApplicationId === item.id;
        const download = document.createElement('button');
        download.type = 'button';
        download.className = 'btn btn-outline';
        download.dataset.action = 'download-application-pdf';
        download.textContent = isDownloadingPdf ? 'İptal' : 'İndir';
        download.disabled = isRowDeleting;
        download.setAttribute('aria-label', isDownloadingPdf ? 'Tek PDF indirmeyi iptal et' : 'Belgeleri tek PDF olarak indir');
        download.addEventListener('click', () => onDownloadPdf(item.id));
        const deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'btn btn-danger btn-permanent-delete';
        deleteButton.dataset.action = 'delete-application';
        deleteButton.textContent = isRowDeleting ? 'Siliniyor…' : 'Sil';
        deleteButton.disabled = isRowDeleting;
        deleteButton.setAttribute('aria-label', `${studentName || item.student_number || 'Başvuru'} kaydını kalıcı olarak sil`);
        deleteButton.addEventListener('click', (event) => onDeleteApplication(item, event.currentTarget));
        actionGroup.append(action, download, deleteButton);
        if (['submitted', 'under_review', 'resubmission_required', 'approved_for_processing'].includes(item.status)) {
            const send = document.createElement('button');
            send.type = 'button';
            send.className = 'btn btn-outline';
            send.dataset.action = 'send-to-migration';
            send.textContent = 'Göçe İletildi';
            send.disabled = isRowDeleting;
            send.addEventListener('click', () => onSendToMigration(item));
            actionGroup.append(send);
        } else if (item.status === 'sent_to_migration') {
            const revert = document.createElement('button');
            revert.type = 'button';
            revert.className = 'btn btn-outline';
            revert.dataset.action = 'revert-from-migration';
            revert.textContent = 'Göçten Geri Al';
            revert.disabled = isRowDeleting;
            revert.setAttribute('aria-label', `${item.student_number} başvurusunu Göç İdaresinden geri al`);
            revert.addEventListener('click', () => onRevertFromMigration(item));
            actionGroup.append(revert);
        }
        actionCell.append(actionGroup);
        if (isRowDeleting) {
            actionCell.querySelectorAll('button').forEach((btn) => { btn.disabled = true; });
        }
        row.append(actionCell);
        body.append(row);
    });
    table.append(head, body);
    if (noteOptions?.shouldLoad && noteEntries.length > 0) {
        noteOptions.onLoadStarted?.();
        void loadTableRecordNotes(document, 'online', noteEntries).then((notesById) => {
            if (!noteOptions?.notesById) return;
            noteEntries.forEach(({ id }) => {
                noteOptions.notesById.set(id, Object.hasOwn(notesById, id) ? notesById[id] : null);
            });
        });
    }
    return table;
}

function createPagination(document, pagination, onPageChange) {
    const controls = document.createElement('div');
    const previous = document.createElement('button');
    const next = document.createElement('button');
    controls.className = 'staff-applications-pagination';
    previous.type = 'button';
    previous.className = 'btn btn-primary';
    previous.dataset.action = 'previous-page';
    previous.textContent = 'Önceki';
    previous.disabled = pagination.page <= 1;
    previous.addEventListener('click', () => onPageChange(pagination.page - 1));
    const pages = createText(document, 'p', '', `Sayfa ${pagination.page} / ${pagination.total_pages} · ${pagination.total_items} başvuru`);
    next.type = 'button';
    next.className = 'btn btn-primary';
    next.dataset.action = 'next-page';
    next.textContent = 'Sonraki';
    next.disabled = pagination.page >= pagination.total_pages;
    next.addEventListener('click', () => onPageChange(pagination.page + 1));
    controls.append(previous, pages, next);
    return controls;
}

function createQueueError(document, state, onRetry) {
    const panel = document.createElement('section');
    const message = state.errorStatus === 401
        ? 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.'
        : 'Başvurular yüklenemedi. Lütfen tekrar deneyin.';
    const retry = document.createElement('button');
    panel.className = 'staff-applications-state';
    retry.type = 'button';
    retry.className = 'btn btn-outline';
    retry.dataset.action = 'retry-queue';
    retry.textContent = 'Tekrar dene';
    retry.addEventListener('click', onRetry);
    panel.append(createText(document, 'p', '', message), retry);
    return panel;
}

let staffToastTimer = null;

function createStaffToast(document, message, onDismiss) {
    if (staffToastTimer) {
        clearTimeout(staffToastTimer);
        staffToastTimer = null;
    }
    const overlay = document.createElement('div');
    overlay.className = 'staff-toast-modal-overlay';
    overlay.setAttribute('role', 'alert');
    overlay.setAttribute('aria-live', 'polite');

    const card = document.createElement('div');
    card.className = 'staff-toast-modal-card';

    const text = document.createElement('p');
    text.className = 'staff-toast-modal-text';
    text.textContent = message;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'staff-toast-modal-confirm';
    button.textContent = 'Tamam';
    button.addEventListener('click', () => {
        if (staffToastTimer) {
            clearTimeout(staffToastTimer);
            staffToastTimer = null;
        }
        onDismiss();
    });

    card.append(text, button);
    overlay.append(card);

    staffToastTimer = setTimeout(() => {
        staffToastTimer = null;
        onDismiss();
    }, 5000);
    if (typeof staffToastTimer?.unref === 'function') {
        staffToastTimer.unref();
    }

    return overlay;
}

/** Shared counts line for the batch status: "done / total · Temiz · Uyarı · Riskli [· Atlandı]". */
function formatBatchCounts(batch) {
    const parts = [`${batch.done} / ${batch.total}`, `Temiz: ${batch.clean}`, `Uyarı: ${batch.warning}`, `Riskli: ${batch.highRisk}`];
    if (batch.skipped > 0) parts.push(`Atlandı: ${batch.skipped}`);
    return parts.join(' · ');
}

/** Per-level keys of the system-wide pre_review_progress counter; they match the server's pre_review_level values. */
const PRE_REVIEW_LEVEL_PROGRESS_KEYS = ['clean', 'warning', 'high_risk'];

/** True when a system-wide counter carries all three level numbers (legacy responses carry only scanned and total). */
function hasLevelCounts(progress) {
    return PRE_REVIEW_LEVEL_PROGRESS_KEYS.every((key) => typeof progress?.[key] === 'number');
}

/**
 * Merges a server counter into the local one without moving backwards: scanned and each level count take the larger
 * value. If the merged levels no longer add up to scanned (several PCs saved different levels), the server counter is
 * taken as one consistent read, provided it is not behind the local one.
 * @returns {{scanned: number, total: number}} Merged counter; the level keys are present only when either side has them.
 */
function mergePreReviewProgress(local, server) {
    const total = Number(server.total) || 0;
    const scanned = Math.min(total, Math.max(local?.scanned ?? 0, Number(server.scanned) || 0));
    if (!hasLevelCounts(server) && !hasLevelCounts(local)) return { scanned, total };
    const merged = { scanned, total };
    for (const key of PRE_REVIEW_LEVEL_PROGRESS_KEYS) {
        merged[key] = Math.max(Number(local?.[key]) || 0, Number(server[key]) || 0);
    }
    const levelSum = PRE_REVIEW_LEVEL_PROGRESS_KEYS.reduce((sum, key) => sum + merged[key], 0);
    if (levelSum !== scanned && hasLevelCounts(server) && (Number(server.scanned) || 0) >= (local?.scanned ?? 0)) {
        const consistent = { scanned: Number(server.scanned) || 0, total };
        for (const key of PRE_REVIEW_LEVEL_PROGRESS_KEYS) consistent[key] = server[key];
        return consistent;
    }
    return merged;
}

/**
 * Counts one first-time review on the system-wide counter: scanned and the matching level count move together,
 * so clean + warning + high_risk keeps equal to scanned. A counter already at total is returned unchanged.
 * @param {{scanned: number, total: number}} progress Current counter.
 * @param {string} level Saved overall level ('clean', 'warning' or 'high_risk').
 * @returns {{scanned: number, total: number}} Counter after the review.
 */
function countFirstTimeReview(progress, level) {
    if (!(progress.scanned < progress.total)) return progress;
    const next = { ...progress, scanned: progress.scanned + 1 };
    if (hasLevelCounts(progress) && PRE_REVIEW_LEVEL_PROGRESS_KEYS.includes(level)) next[level] += 1;
    return next;
}

/**
 * Status line for the batch bar. When the queue reports the system-wide pre_review_progress, it reads
 * "Ön kontrol: scanned / total · Temiz · Uyarı · Riskli" over all online applications, with the level counts always
 * shown (so they add up to scanned while running and when idle) and "Atlandı" only when this run skipped rows.
 * A counter with only scanned and total (legacy responses) keeps the page-local format: the run's counts once a row finished.
 * Without any counter it falls back to "Toplu ön kontrol: done / total · …".
 * @returns {string} Status text.
 */
function formatBatchPreReviewStatus(state) {
    const batch = state.batchPreReview;
    const progress = state.result?.pre_review_progress;
    if (!progress) return `Toplu ön kontrol: ${formatBatchCounts(batch)}`;
    if (hasLevelCounts(progress)) {
        const levelParts = [`Ön kontrol: ${progress.scanned} / ${progress.total}`, `Temiz: ${progress.clean}`, `Uyarı: ${progress.warning}`, `Riskli: ${progress.high_risk}`];
        if (batch.skipped > 0) levelParts.push(`Atlandı: ${batch.skipped}`);
        return levelParts.join(' · ');
    }
    const parts = [`Ön kontrol: ${progress.scanned} / ${progress.total}`];
    if (batch.done > 0) {
        parts.push(`Temiz: ${batch.clean}`, `Uyarı: ${batch.warning}`, `Riskli: ${batch.highRisk}`);
        if (batch.skipped > 0) parts.push(`Atlandı: ${batch.skipped}`);
    }
    return parts.join(' · ');
}

/**
 * Queue bar for the batch Ön Kontrol run over the current page. It is button-free while idle: it renders while a
 * run is live (status + Durdur), after a run's result message, after the user stopped a run (Devam et), or while idle
 * with the system-wide pre_review_progress counter, so "Ön kontrol: scanned / total" stays visible even when every
 * row on the page is already scanned.
 * @returns {HTMLDivElement|null} Bar, or null when there is nothing to show.
 */
function createBatchPreReviewBar(document, state, handlers) {
    const batch = state.batchPreReview;
    const hasGlobalProgress = typeof state.result?.pre_review_progress?.total === 'number' && state.result.pre_review_progress.total > 0;
    if (!batch.running && !batch.message && !batch.stopped && !hasGlobalProgress) return null;
    const bar = document.createElement('div');
    bar.className = 'staff-batch-pre-review';

    if (batch.running) {
        const status = createText(document, 'p', 'staff-batch-pre-review-status', formatBatchPreReviewStatus(state));
        status.setAttribute('role', 'status');
        bar.append(status);
        const stop = document.createElement('button');
        stop.type = 'button';
        stop.className = 'btn btn-secondary';
        stop.dataset.action = 'stop-batch-pre-review';
        stop.textContent = 'Durdur';
        stop.disabled = batch.stopRequested;
        stop.addEventListener('click', () => handlers.onStopBatchPreReview());
        bar.append(stop);
        return bar;
    }

    const finishedText = state.result?.pre_review_progress ? formatBatchPreReviewStatus(state) : batch.message;
    const status = createText(document, 'p', 'staff-batch-pre-review-status', finishedText);
    status.setAttribute('role', 'status');
    bar.append(status);
    if (batch.stopped) {
        const busy = Boolean(state.loading || state.bulkExportController || state.archiveController
            || state.combinedPdfController || state.actionPending);
        const resume = document.createElement('button');
        resume.type = 'button';
        resume.className = 'btn btn-secondary';
        resume.dataset.action = 'resume-batch-pre-review';
        resume.textContent = 'Devam et';
        resume.disabled = busy;
        resume.addEventListener('click', () => handlers.onRunBatchPreReview());
        bar.append(resume);
    }
    return bar;
}

function renderQueue(root, state, handlers) {
    const document = root.ownerDocument;
    const scrollY = document.defaultView.scrollY;
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    const focusedName = focused?.name;
    const selectionStart = focused?.selectionStart;
    const selectionEnd = focused?.selectionEnd;
    const panel = document.createElement('div');
    panel.className = 'staff-applications-queue';
    panel.setAttribute('aria-busy', state.loading ? 'true' : 'false');
    const searchForm = createSearchForm(document, state, handlers.onSearch, handlers.onQueryChange);
    panel.append(searchForm);
    const batchBar = handlers.canRunBatchPreReview && state.result?.items?.length > 0
        ? createBatchPreReviewBar(document, state, handlers) : null;
    if (batchBar) panel.append(batchBar);
    if (state.query.status === 'migration' && handlers.onBulkMigrationExport) {
        panel.append(createMigrationBulkExportAction(document, state, handlers.onBulkMigrationExport));
        if (state.bulkExportReport) panel.append(createMigrationBulkExportReport(document, state.bulkExportReport));
    }
    // A pick keeps what is typed in the other filters and replaces only the Dönem.
    panel.append(createAcademicTermPicker(document, {
        termCounts: state.termCounts,
        activeTerm: state.query.academic_term || ACADEMIC_TERM_ALL,
        onSelect: (term) => handlers.onSearch(readSearchFormQuery(searchForm, term))
    }));
    if (state.loading && !state.result) {
        panel.append(createText(document, 'p', 'staff-applications-state', 'Başvurular yükleniyor…'));
    } else if (state.error) {
        panel.append(createQueueError(document, state, handlers.onRetry));
    } else if (state.result?.items.length === 0) {
        panel.append(createText(document, 'p', 'staff-applications-state', 'Görüntülenecek başvuru bulunamadı.'));
        if (state.archiveMessage || state.archiveError) {
            const message = createText(document, 'p', 'staff-applications-state', state.archiveError || state.archiveMessage);
            message.setAttribute('role', state.archiveError ? 'alert' : 'status');
            panel.append(message);
        }
    } else if (state.result) {
        const tableWrap = document.createElement('div');
        tableWrap.className = 'staff-applications-table-wrap';
        tableWrap.append(createQueueTable(document, state.result.items, handlers.onOpenDetail,
            handlers.onDownloadPdf, handlers.onDeleteApplication, state.combinedPdfApplicationId, state.deletingApplicationId, handlers.onSendToMigration,
            handlers.onRevertFromMigration, handlers.onResetDraftAccess, state.spreadsheetPending, state.spreadsheetErrors, handlers.onSpreadsheetTransfer,
            state.gocnetPending, state.gocnetResults, handlers.onGocnetTransfer, {
                notesById: state.recordNotes,
                shouldLoad: !state.loading && state.recordNotesResult !== state.result,
                onLoadStarted: () => { state.recordNotesResult = state.result; }
            }, handlers.preReviewCardOptions));
        panel.append(tableWrap);
        if (state.archiveMessage) panel.append(createText(document, 'p', 'staff-applications-state', state.archiveMessage));
        if (state.archiveError) panel.append(createText(document, 'p', 'staff-applications-state', state.archiveError));
        if (state.archiveMessage || state.archiveError) {
            panel.append(createStaffToast(document, state.archiveError || state.archiveMessage, () => {
                handlers.onDismissToast?.();
            }));
        }
        panel.append(createPagination(document, state.result.pagination, handlers.onPageChange));
    }
    // A flagged-document preview opened from a reason card stays on the queue, using the same modal as the detail view.
    const previewPanel = createPreviewPanel(document, state.preview, {
        onClose: handlers.onClosePreview,
        onRetry: handlers.onRetryPreview,
        onPreviousPage: handlers.onPreviousPreviewPage,
        onNextPage: handlers.onNextPreviewPage
    });
    if (previewPanel) panel.append(previewPanel);
    root.replaceChildren(panel);
    if (focusedName) {
        const replacement = panel.querySelector(`[name="${focusedName}"]`);
        replacement?.focus({ preventScroll: true });
        if (selectionStart !== null && selectionStart !== undefined) {
            replacement?.setSelectionRange?.(selectionStart, selectionEnd);
        }
    }
    if (scrollY > 0) document.defaultView.scrollTo({ top: scrollY, behavior: 'instant' });
}

function appendDetail(document, list, label, value) {
    const item = document.createElement('div');
    item.className = 'staff-application-detail-item';
    item.append(createText(document, 'dt', '', label), createText(document, 'dd', '', displayValue(value)));
    list.append(item);
}

function readAccommodationLabel(value) {
    const keys = { rental_contract: 'addressEvidenceRentalContract', residence_certificate: 'addressEvidenceResidenceCertificate',
        undertaking: 'addressEvidenceUndertaking', own_home: 'addressEvidenceOwnHome', dormitory: 'addressEvidenceDormitory', hotel: 'addressEvidenceHotel' };
    return PUBLIC_MESSAGES.tr[keys[value]] || value;
}

function readDocumentAnswerDetails(application) {
    const questions = { host_is_married: 'hostIsMarriedQuestion', host_is_turkish: 'hostIsTurkishQuestion',
        minor_family_status: 'minorFamilyQuestion', minor_parents_identified: 'minorParentsIdentifiedQuestion',
        insurance_basis: 'insuranceBasisQuestion' };
    const answers = { yes: 'yes', no: 'no', system_verified: 'insuranceSystemVerified',
        bilateral_agreement: 'insuranceBilateralAgreement', gss_pending: 'insuranceGssPending', both_parents: 'minorBothParents',
        divorced: 'minorDivorced', deceased: 'minorDeceased', single_parent: 'minorSingleParent', absent: 'minorAbsent' };
    return Object.entries(questions).filter(([field]) => application[field] && listRequiredDocumentAnswers(application).includes(field))
        .map(([field, key]) => [PUBLIC_MESSAGES.tr[key], PUBLIC_MESSAGES.tr[answers[application[field]]]]);
}

function shouldShowResidenceDates(application) {
    const isMinor = application.is_under_18 === 1 || application.is_under_18 === true;
    return isMinor && isPlausibleBirthDate(application.date_of_birth);
}

/**
 * Dönem row in the detail grid, editable in place: a select of the selectable terms plus Kaydet. The save goes through
 * saveAcademicTerm (the same PATCH as the field editor). Only the row that is being edited shows the saved error.
 */
function appendAcademicTermEditItem(document, list, application, state, handlers) {
    const edit = state.academicTermEdit?.applicationId === application.id ? state.academicTermEdit : null;
    const isPending = Boolean(edit?.pending);
    const isDisabled = isPending || Boolean(state.actionPending);
    const savedTerm = isValidAcademicTerm(application.academic_term) ? application.academic_term : '';
    const item = document.createElement('div');
    item.className = 'staff-application-detail-item is-editing';
    const term = createText(document, 'dt', '', 'Dönem');
    const definition = document.createElement('dd');
    definition.classList.add('is-editing-detail');

    const form = document.createElement('form');
    // Own class (not staff-detail-edit-form) so the text field editor's `.staff-detail-edit-form` query never matches this row.
    form.className = 'staff-term-edit-form staff-academic-term-form';
    form.noValidate = true;
    const controls = document.createElement('div');
    controls.className = 'staff-detail-edit-controls';
    const select = createAcademicTermEditSelect(document, edit ? edit.value : savedTerm, {
        id: 'staff-application-academic-term',
        className: 'glass-input staff-detail-edit-input staff-academic-term-select'
    });
    select.disabled = isDisabled;
    select.setAttribute('aria-label', 'Dönem');
    const actions = document.createElement('div');
    actions.className = 'staff-detail-edit-actions';
    const saveButton = document.createElement('button');
    saveButton.type = 'submit';
    saveButton.className = 'btn btn-primary staff-detail-save-btn';
    saveButton.dataset.action = 'save-academic-term';
    saveButton.textContent = isPending ? 'Kaydediliyor…' : 'Kaydet';
    const syncSaveButton = () => {
        saveButton.disabled = isDisabled || !isValidAcademicTerm(select.value) || select.value === savedTerm;
    };
    syncSaveButton();
    select.addEventListener('change', syncSaveButton);
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (isDisabled || !isValidAcademicTerm(select.value)) return;
        handlers.onSaveAcademicTerm?.(select.value);
    });
    actions.append(saveButton);
    controls.append(select, actions);
    form.append(controls);
    if (edit?.error) {
        const error = createText(document, 'p', 'staff-detail-edit-error', edit.error);
        error.id = 'staff-academic-term-error';
        error.setAttribute('role', 'alert');
        select.setAttribute('aria-invalid', 'true');
        select.setAttribute('aria-describedby', error.id);
        form.append(error);
    }
    definition.append(form);
    item.append(term, definition);
    list.append(item);
}

function createApplicationSummary(document, application, state = {}, handlers = {}) {
    const section = document.createElement('section');
    const details = document.createElement('dl');
    const fields = [
        ['Başvuru Referansı', application.reference_number || '-'],
        ['Öğrenci No', application.student_number, 'student_number'],
        ['Durum', readStatusLabel(application.status)],
        ['Başvuru türü', application.application_type === 'transition' ? 'Geçiş başvurusu' : application.application_type === 'renewal' ? 'Uzatma' : 'İlk başvuru'],
        ['Dönem', formatAcademicTermLabel(application.academic_term, 'tr') || '—', ACADEMIC_TERM_DETAIL_KEY],
        ['Ad', application.first_name, 'first_name'],
        ['Soyad', application.last_name, 'last_name'],
        ['E-posta', application.email, 'email'],
        ['Telefon', application.phone, 'phone'],
        ['Pasaport No', application.passport_number, 'passport_number'],
        ['Uyruk', application.nationality, 'nationality'],
        ['Doğum tarihi', application.date_of_birth, 'date_of_birth'],
        ...(shouldShowResidenceDates(application) ? [
            ['e-İkamet başvuru tarihi', application.residence_application_date, 'residence_application_date'],
            ['Akademik yıl başlangıç tarihi', application.academic_year_start_date]
        ] : []),
        ...(application.application_type === 'transition' ? [
            ['Yabancı kimlik no', application.transition_foreign_id, 'transition_foreign_id'],
            ['Mevcut kart seri no', application.transition_card_serial, 'transition_card_serial'],
            ['Mevcut kart no', application.transition_card_number, 'transition_card_number'],
            ['İkamet ili değişikliği', application.transition_change_province],
            ['Tercih edilen iletişim', application.transition_contact_preference]
        ] : []),
        ['18 yaş altı (başvuru tarihine göre)', application.is_under_18],
        ['Adres belgesi türü', readAccommodationLabel(application.address_evidence_type)],
        ...readDocumentAnswerDetails(application),
        ['Parmak izi kodu', application.fingerprint_code],
        ['İletişim teyidi', application.contact_acknowledgement_accepted_current ? 'Onaylandı' : 'Onaylanmadı'],
        ['Gönderim', formatDate(application.submitted_at)],
        ['Son güncelleme', formatUpdateWithReason(application)]
    ];
    section.className = 'staff-application-summary';
    section.append(createText(document, 'h4', '', 'Başvuru ve başvuran bilgileri'));
    const pdfActions = document.createElement('div');
    pdfActions.className = 'staff-application-pdf-actions';
    Object.assign(pdfActions.style, { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: '0.65rem' });
    pdfActions.append(createApplicationPdfDownloadControl(document, application, {
        downloadApplicationPdf: 'Dosya Kapağı Yazdır',
        applicationPdfPreparing: 'Kapak PDF’i hazırlanıyor…',
        applicationPdfReady: 'Kapak PDF’i indirildi. Yazdırabilir veya cihazınızda saklayabilirsiniz.',
        applicationPdfFailed: 'PDF oluşturulamadı. Lütfen yeniden deneyin.'
    }, 'staff-application-pdf-control'));
    const tebligatEvents = createTebligatEventsPanel(document, { recordKind: 'online', recordId: application.id });
    if (canPrintTebligat(application.status)) {
        const tebligatButton = document.createElement('button');
        tebligatButton.type = 'button';
        tebligatButton.className = 'btn btn-primary';
        tebligatButton.dataset.action = 'print-tebligat';
        tebligatButton.textContent = 'Tebliğ/Tebligat Yazdır';
        tebligatButton.addEventListener('click', () => {
            const studentNumber = String(application.student_number ?? '').trim();
            const hasValidStudentNumber = /^[A-Za-z0-9_-]{4,32}$/u.test(studentNumber);
            openTebligatDialog(document, {
                firstName: application.first_name,
                lastName: application.last_name,
                passportNumber: application.passport_number,
                studentNumber: application.student_number,
                birthDate: application.date_of_birth,
                migrationGoDate: application.updated_at
            }, tebligatButton, {
                ...tebligatEvents.dialogOptions,
                ...(handlers.onReadEIkametNo && !hasValidStudentNumber
                    ? { readEIkametNo: (signal) => handlers.onReadEIkametNo(application.id, signal) }
                    : {})
            });
        });
        pdfActions.append(tebligatButton);
    }
    if (isMissingDocumentsEligible(application) && typeof handlers.onOpenMissingDocuments === 'function') {
        const missingDocButton = document.createElement('button');
        missingDocButton.type = 'button';
        missingDocButton.className = 'btn btn-primary';
        missingDocButton.dataset.action = 'open-missing-documents-dialog';
        missingDocButton.textContent = 'Eksik evrak mesajı gönder';
        missingDocButton.addEventListener('click', () => handlers.onOpenMissingDocuments(application, missingDocButton));
        pdfActions.append(missingDocButton);
    }
    section.append(pdfActions, tebligatEvents.element);
    const queueItem = state.result?.items?.find((item) => item?.id === application.id) || null;
    const missingDocBanner = createMissingDocumentDetailBanner(
        document,
        state.missingDocuments || state.detail?.missingDocuments,
        {
            record: application,
            queueItem,
            receive: isMissingDocumentsEligible(application)
                ? handlers.getMissingDocumentsReceiveOptions?.(application)
                : null
        }
    );
    if (missingDocBanner) section.append(missingDocBanner);
    if (state.fieldEditNotice) {
        const notice = createText(document, 'p', 'staff-application-notice staff-field-edit-notice', state.fieldEditNotice);
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
        section.append(notice);
    }
    if (state.fieldEditBannerError) {
        const error = createText(document, 'p', 'staff-application-notice staff-field-edit-banner-error', state.fieldEditBannerError);
        error.setAttribute('role', 'alert');
        section.append(error);
    }
    details.className = 'staff-application-details-grid';
    const allowFieldEdit = isApplicationFieldEditingAllowed(application) && Boolean(handlers.onBeginFieldEdit);
    const allowTermEdit = isApplicationFieldEditingAllowed(application) && typeof handlers.onSaveAcademicTerm === 'function';
    fields.forEach(([label, value, fieldKey]) => {
        if (fieldKey === ACADEMIC_TERM_DETAIL_KEY) {
            if (allowTermEdit) appendAcademicTermEditItem(document, details, application, state, handlers);
            else appendDetail(document, details, label, value);
            return;
        }
        if (fieldKey && allowFieldEdit) {
            appendEditableDetailItem(document, details, {
                label,
                value,
                fieldKey,
                fieldEdit: state.fieldEdit || null,
                disabled: Boolean(state.actionPending),
                displayValue,
                onBeginEdit: handlers.onBeginFieldEdit,
                onUpdateDraft: handlers.onUpdateFieldDraft,
                onSaveEdit: handlers.onSaveFieldEdit,
                onCancelEdit: handlers.onCancelFieldEdit
            });
            return;
        }
        appendDetail(document, details, label, value);
    });
    section.append(details);
    return section;
}

function readDefaultResubmissionReason(item) {
    if (item?.scan_status === 'unsafe') {
        return 'Güvenlik taraması dosyayı güvenli bulmadı; lütfen yeni ve temiz bir dosya yükleyin. / Security scan found the file unsafe; please upload a new clean file.';
    }
    if (item?.scan_status === 'failed') {
        return 'Dosya güvenlik taramasından geçemedi; lütfen açılabilir yeni bir PDF veya fotoğraf yükleyin. / File could not pass security scan; please upload a new readable PDF or photo.';
    }
    return '';
}

function createResubmissionButton(document, item, options) {
    const request = document.createElement('button');
    request.type = 'button';
    request.className = 'btn btn-outline';
    request.dataset.action = 'request-document-resubmission';
    request.disabled = options.isPending;
    request.textContent = options.applicationStatus === 'submitted'
        ? 'İncelemeye al ve tekrar iste'
        : (item.revision_number == null ? 'Belge Yüklemesini İste' : 'Yeniden Yükleme İste');
    request.addEventListener('click', () => options.handlers.onOpenResubmission(item));
    return request;
}

function createDocumentReadActions(document, item, options) {
    const preview = document.createElement('button');
    preview.type = 'button';
    preview.className = 'btn btn-outline';
    preview.dataset.action = 'preview-document';
    preview.dataset.documentCode = item.code;
    preview.disabled = options.isPending;
    preview.textContent = 'Önizle';
    preview.addEventListener('click', () => options.handlers.onPreview(item));
    return [preview];
}

function createApplicationArchiveAction(document, application, state, onDownloadArchive, onPrepareYoksisPdf, onDeleteApplication) {
    const applicationId = application.id;
    const actions = document.createElement('div');
    actions.className = 'staff-application-document-actions';
    const button = document.createElement('button');
    const isActive = state.archiveApplicationId === applicationId;
    const isDeleting = state.deletingApplicationId === applicationId;
    button.type = 'button';
    button.className = 'btn btn-outline';
    button.disabled = Boolean(state.combinedPdfController || isDeleting);
    button.dataset.action = 'download-application-archive';
    button.textContent = isActive ? 'ZIP’i iptal et' : 'Belgeleri ZIP indir';
    button.setAttribute('aria-label', isActive ? 'ZIP indirmeyi iptal et' : 'Virüs taramasından geçmiş belgeleri ZIP olarak indir');
    button.addEventListener('click', () => onDownloadArchive(applicationId));
    const combinedPdf = document.createElement('button');
    combinedPdf.type = 'button';
    combinedPdf.className = 'btn btn-primary';
    combinedPdf.dataset.action = 'prepare-yoksis-pdf';
    combinedPdf.disabled = Boolean(state.combinedPdfController || state.archiveController || isDeleting);
    combinedPdf.textContent = state.combinedPdfApplicationId === applicationId
        ? 'Evraklar hazırlanıyor…' : 'Tek PDF indir';
    combinedPdf.addEventListener('click', () => onPrepareYoksisPdf(applicationId));
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'btn btn-danger btn-permanent-delete';
    deleteButton.dataset.action = 'delete-application';
    deleteButton.disabled = Boolean(isDeleting || state.actionPending);
    deleteButton.textContent = isDeleting ? 'Siliniyor…' : 'Sil';
    const studentName = [application.first_name, application.last_name].filter(Boolean).join(' ');
    deleteButton.setAttribute('aria-label', `${studentName || application.student_number || 'Başvuru'} kaydını kalıcı olarak sil`);
    deleteButton.addEventListener('click', (event) => onDeleteApplication(application, event.currentTarget));
    actions.append(button, combinedPdf, deleteButton);
    return actions;
}

function createDocumentAccessActions(document, item, options) {
    const actions = document.createElement('div');
    actions.className = 'staff-application-document-actions';
    if (item.access_available === true && item.can_approve === true) {
        const approve = document.createElement('button');
        approve.type = 'button';
        approve.className = 'btn btn-primary';
        approve.dataset.action = 'approve-document';
        approve.disabled = options.isPending;
        approve.textContent = options.isPending ? 'İşleniyor…' : 'Onayla';
        approve.addEventListener('click', () => options.handlers.onApprove(item));
        actions.append(approve);
    }
    if (item.access_available === true && item.can_unapprove === true) {
        const unapprove = document.createElement('button');
        unapprove.type = 'button';
        unapprove.className = 'btn btn-outline';
        unapprove.dataset.action = 'unapprove-document';
        unapprove.disabled = options.isPending;
        unapprove.textContent = 'Onayı kaldır';
        unapprove.addEventListener('click', () => options.handlers.onUnapprove(item));
        actions.append(unapprove);
    }
    if (item.can_request_resubmission === true) actions.append(createResubmissionButton(document, item, options));
    if (item.access_available === true) actions.append(...createDocumentReadActions(document, item, options));
    return actions;
}

function createUnavailableDocumentState(document, item) {
    return createText(document, 'p', 'staff-application-document-unavailable', item.revision_number == null
        ? item.review_status === 'resubmission_required' ? 'Öğrenciden belge yüklemesi bekleniyor.' : 'Belge henüz yüklenmemiş.'
        : readDocumentAccessMessage(item));
}

function createResubmissionForm(document, item, state, handlers) {
    if (state.resubmissionDocument?.code !== item.code) return null;
    const form = document.createElement('form');
    const label = createText(document, 'label', '', `${item.revision_number == null ? 'Belge talebi' : 'Yeniden yükleme'} nedeni: ${PUBLIC_MESSAGES.tr[item.label_key] || item.code}`);
    const reason = document.createElement('textarea');
    const cancel = document.createElement('button');
    const submit = document.createElement('button');
    reason.name = 'reason';
    reason.required = true;
    reason.minLength = 3;
    reason.maxLength = 1000;
    reason.rows = 4;
    reason.dataset.action = 'resubmission-reason';
    label.htmlFor = 'staff-resubmission-reason';
    reason.id = label.htmlFor;
    reason.value = state.resubmissionReason ?? readDefaultResubmissionReason(item);
    reason.addEventListener('input', () => {
        reason.setCustomValidity('');
        state.resubmissionReason = reason.value;
    });
    cancel.type = 'button';
    cancel.className = 'btn btn-outline';
    cancel.dataset.action = 'cancel-document-resubmission';
    cancel.disabled = Boolean(state.actionPending);
    cancel.textContent = 'Vazgeç';
    cancel.addEventListener('click', handlers.onCancelResubmission);
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    submit.dataset.action = 'submit-document-resubmission';
    submit.disabled = Boolean(state.actionPending);
    submit.textContent = state.actionPending === `resubmission:${item.code}` ? 'Gönderiliyor…' : 'Nedeni Gönder';
    form.className = 'staff-resubmission-form';
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if ([...reason.value.trim().replace(/[\s\p{C}]/gu, '')].length < 3) {
            reason.setCustomValidity('En az 3 karakter girin.');
            reason.reportValidity();
            return;
        }
        reason.setCustomValidity('');
        handlers.onRequestResubmission(item, reason.value);
    });
    form.append(label, reason, createText(document, 'p', 'staff-application-state', 'En fazla 1000 karakter.'), cancel, submit);
    if (state.actionError) {
        const error = createText(document, 'p', 'staff-application-state', state.actionError);
        error.setAttribute('role', 'alert');
        form.append(error);
    }
    return form;
}

function readPreReviewProgress(progress) {
    if (progress?.stage === 'ocr') return `Belge ${progress.index}/${progress.total} için OCR okunuyor…`;
    if (progress?.stage === 'document') return `Belgeler kontrol ediliyor (${progress.index}/${progress.total})…`;
    return 'Ön kontrol sürüyor…';
}

function readPreReviewError(error) {
    const ownCode = typeof error?.code === 'string'
        && (error.code.startsWith('PRE_REVIEW_') || error.code.startsWith('DOCUMENT_SCAN_'));
    return ownCode ? error.message : 'Ön kontrol tamamlanamadı. Lütfen tekrar deneyin.';
}

/**
 * Detail Ön Kontrol bar. The check runs automatically when the detail opens (see openDetail), so the bar only shows
 * the saved level badge and the run's status or error line. Returns null when there is neither.
 */
function createPreReviewBar(document, application, state) {
    const badge = createPreReviewBadge(document, application.pre_review_level, application.pre_review_summary);
    const showStatus = Boolean(state.preReview.running || state.preReview.error || state.preReview.message);
    if (!badge && !showStatus) return null;
    const bar = document.createElement('div');
    bar.className = 'staff-pre-review-bar';
    if (badge) bar.append(badge);
    if (showStatus) {
        const message = state.preReview.error || state.preReview.message
            || state.preReview.progress || 'Ön kontrol sürüyor…';
        const text = createText(document, 'p', 'staff-pre-review-status', message);
        text.setAttribute('role', state.preReview.error ? 'alert' : 'status');
        bar.append(text);
    }
    return bar;
}

/** Per-document Ön Kontrol block: colored badge plus one plain-text line per flag (textContent only). */
function createDocumentPreReviewBlock(document, docResult) {
    const badge = createPreReviewBadge(document, docResult.level, docResult);
    if (!badge) return null;
    const wrap = document.createElement('div');
    wrap.className = 'doc-pre-review';
    wrap.append(badge);
    const flags = Array.isArray(docResult.flags) ? docResult.flags.filter((flag) => typeof flag?.message === 'string') : [];
    if (flags.length > 0) {
        const list = document.createElement('ul');
        list.className = 'doc-pre-review-flags';
        flags.forEach((flag) => list.append(createText(document, 'li', '', flag.message)));
        wrap.append(list);
    }
    return wrap;
}

function readDocumentPreReview(state, code) {
    const byCode = state.detail?.application?.pre_review_summary?.by_code;
    return byCode && typeof byCode === 'object' && Object.hasOwn(byCode, code) ? byCode[code] : null;
}

function createDocumentSection(document, applicationId, documents, state, handlers) {
    const section = document.createElement('section');
    const list = document.createElement('div');
    section.className = 'staff-application-documents';
    section.append(createText(document, 'h4', '', 'Güncel belge durumları'));
    if (state.actionNotice && !state.scanQueuedCode) {
        const notice = createText(document, 'p', 'staff-application-state staff-application-notice', state.actionNotice);
        notice.setAttribute('role', 'status');
        section.append(notice);
    }
    list.className = 'staff-application-document-list';
    const openMissingUploadsByCode = new Map(
        (state.missingDocuments?.openCase?.documents || [])
            .filter((doc) => doc?.source === 'requirement' && typeof doc.code === 'string' && typeof doc.uploadedAt === 'string' && doc.uploadedAt.trim())
            .map((doc) => [doc.code, doc.uploadedAt])
    );
    documents.forEach((item) => {
        const card = document.createElement('article');
        const label = PUBLIC_MESSAGES.tr[item.label_key] || item.code;
        const details = document.createElement('dl');
        const fields = [
            ['Revizyon', item.revision_number], ['İnceleme', readDocumentStateLabel(item.review_status)],
            ['Revizyon durumu', readDocumentStateLabel(item.revision_status)],
            ['Yükleme', readDocumentStateLabel(item.upload_status)], ['Tarama', readDocumentStateLabel(item.scan_status)],
            ['Temizleme', readDocumentStateLabel(item.cleanup_status)], ['Dosya adı', item.filename]
        ];
        card.className = 'staff-application-document-card';
        card.append(createText(document, 'h5', '', label));
        const missingDocUploadedAt = openMissingUploadsByCode.get(item.code);
        if (missingDocUploadedAt) {
            const uploadedNotice = createText(
                document,
                'p',
                'staff-application-state staff-application-notice',
                `Öğrenci yükledi · ${formatIstanbulDateTime(missingDocUploadedAt)}`
            );
            uploadedNotice.dataset.missingDocStudentUpload = item.code;
            uploadedNotice.setAttribute('role', 'status');
            card.append(uploadedNotice);
        }
        if (state.actionNotice && state.scanQueuedCode === item.code) {
            const notice = createText(document, 'p', 'staff-application-state staff-application-notice', state.actionNotice);
            notice.setAttribute('role', 'status');
            card.append(notice);
        }
        details.className = 'staff-application-details-grid staff-application-document-details-grid';
        fields.forEach(([fieldLabel, value]) => appendDetail(document, details, fieldLabel, value));
        card.append(details);
        const preReviewResult = readDocumentPreReview(state, item.code);
        const preReviewBlock = preReviewResult ? createDocumentPreReviewBlock(document, preReviewResult) : null;
        if (preReviewBlock) card.append(preReviewBlock);
        card.append(item.access_available === true
            ? createDocumentAccessActions(document, item, { applicationId, applicationStatus: state.detail?.application?.status, handlers, isPending: Boolean(state.actionPending) })
            : createUnavailableDocumentState(document, item));
        if (item.scan_status === 'pending' && item.file_id) {
            const scanAction = document.createElement('div');
            const scanButton = document.createElement('button');
            scanAction.className = 'staff-document-scan-actions';
            scanButton.type = 'button';
            scanButton.className = 'btn btn-primary staff-document-scan-button';
            scanButton.dataset.action = 'scan-document';
            scanButton.textContent = state.scanQueuedCode === item.code ? 'Taramayı yeniden sırala' : 'Tara';
            scanButton.disabled = Boolean(state.actionPending);
            scanButton.addEventListener('click', () => handlers.onScanDocument(item));
            scanAction.append(scanButton);
            card.append(scanAction);
        }
        if (item.access_available !== true && item.can_request_resubmission === true) {
            card.append(createDocumentAccessActions(document, item, { applicationId, applicationStatus: state.detail?.application?.status, handlers, isPending: Boolean(state.actionPending) }));
        } else if (item.can_request_resubmission !== true
            && ['sent_to_migration', 'migration_approved'].includes(state.detail?.application?.status)
            && ['failed', 'unsafe'].includes(item.scan_status)) {
            card.append(createText(
                document,
                'p',
                'staff-application-document-migration-note',
                'Önce Göç\'ten geri alın'
            ));
        } else if (item.scan_status === 'pending' && item.can_request_resubmission !== true
            && item.revision_number != null && item.revision_status === 'submitted'
            && ['under_review', 'resubmission_required'].includes(state.detail?.application?.status)) {
            card.append(createText(
                document,
                'p',
                'staff-application-document-scan-pending-note',
                'Yeni dosyanın güvenlik taraması bekleniyor; tarama bitince yeniden isteyebilirsiniz.'
            ));
        }
        if (item.student_message) {
            card.append(createText(document, 'p', 'staff-application-student-message', `Öğrenciye iletilen neden: ${item.student_message}`));
        }
        const resubmissionForm = createResubmissionForm(document, item, state, handlers);
        if (resubmissionForm) card.append(resubmissionForm);
        list.append(card);
    });
    section.append(list);
    return section;
}

function createApplicationWorkflow(document, application, detail, state, handlers) {
    const section = document.createElement('section');
    section.className = 'staff-application-workflow';
    section.append(createText(document, 'h4', '', 'Başvuru durumu'));
    section.append(createText(document, 'p', 'staff-application-current-status', `Mevcut durum: ${readStatusLabel(application.status)}`));
    if (application.status === 'resubmission_required') {
        section.append(createText(document, 'p', 'staff-applications-state', 'Öğrenciden belge bekleniyor.'));
    }
    const transitions = detail.allowed_status_transitions || [];
    const actions = document.createElement('div');
    actions.className = 'staff-application-status-actions';
    actions.setAttribute('role', 'group');
    actions.setAttribute('aria-label', 'Başvuru durumunu değiştir');
    const descriptions = [];
    WORKFLOW_STATUSES.forEach((status) => {
        const isCurrent = application.status === status;
        const isAllowed = transitions.includes(status);
        let unreachableReason = null;
        let describedById = null;
        if (!isCurrent && !isAllowed) {
            unreachableReason = readUnreachableStatusReason(application.status, status, detail.documents);
            describedById = `staff-status-reason-${status}`;
            const description = createText(document, 'span', 'sr-only', unreachableReason);
            description.id = describedById;
            descriptions.push(description);
        }
        actions.append(createStatusTransitionButton(document, application.status, status, state, handlers, {
            isAllowed,
            unreachableReason,
            describedById
        }));
    });
    section.append(actions, ...descriptions);
    if (state.rejectionTarget === 'rejected' && transitions.includes('rejected')) {
        section.append(createApplicationRejectionForm(document, state, handlers));
    }
    if (state.actionError && !state.resubmissionDocument) {
        const error = createText(document, 'p', 'staff-application-state', state.actionError);
        error.setAttribute('role', 'alert');
        section.append(error);
    }
    return section;
}

function createStatusTransitionButton(document, currentStatus, targetStatus, state, handlers, options = {}) {
    const isCurrent = currentStatus === targetStatus;
    const isAllowed = Boolean(options.isAllowed);
    const isRevert = isStatusRevert(currentStatus, targetStatus);
    const label = STATUS_ACTION_LABELS[targetStatus] || targetStatus;
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'btn btn-primary';
    action.dataset.action = targetStatus === 'rejected' ? 'begin-application-rejection' : 'application-status-transition';
    action.dataset.targetStatus = targetStatus;
    if (isRevert) action.dataset.isRevert = 'true';
    action.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
    if (options.unreachableReason) action.title = options.unreachableReason;
    if (options.describedById) action.setAttribute('aria-describedby', options.describedById);
    action.disabled = isCurrent || !isAllowed || Boolean(state.actionPending);
    if (state.actionPending === `status:${targetStatus}`) {
        action.textContent = 'İşleniyor…';
    } else if (isCurrent) {
        action.textContent = `✓ ${label}`;
    } else {
        action.textContent = label;
    }
    action.addEventListener('click', () => {
        if (isCurrent || !isAllowed || state.actionPending) return;
        if (targetStatus === 'rejected') handlers.onBeginRejection();
        else handlers.onTransition(targetStatus, null);
    });
    return action;
}

function createApplicationRejectionForm(document, state, handlers) {
    const form = document.createElement('form');
    const label = document.createElement('label');
    const reason = document.createElement('textarea');
    const submit = document.createElement('button');
    const cancel = document.createElement('button');
    form.className = 'staff-application-rejection-form';
    label.className = 'staff-application-rejection-label';
    label.textContent = 'Resmî ret gerekçesi';
    label.htmlFor = 'staff-application-rejection-reason';
    reason.id = 'staff-application-rejection-reason';
    reason.name = 'rejection_reason';
    reason.dataset.action = 'application-rejection-reason';
    reason.value = state.rejectionReason || '';
    reason.required = true;
    reason.minLength = 5;
    reason.maxLength = 1000;
    reason.rows = 4;
    reason.setAttribute('aria-label', label.textContent);
    reason.addEventListener('input', () => { state.rejectionReason = reason.value; });
    submit.type = 'submit';
    submit.className = 'btn btn-danger';
    submit.dataset.action = 'confirm-application-rejection';
    submit.disabled = Boolean(state.actionPending);
    submit.textContent = state.actionPending === 'status:rejected' ? 'İşleniyor…' : 'Ret işlemini onayla';
    cancel.type = 'button';
    cancel.className = 'btn btn-outline';
    cancel.dataset.action = 'cancel-application-rejection';
    cancel.disabled = Boolean(state.actionPending);
    cancel.textContent = 'Vazgeç';
    cancel.addEventListener('click', handlers.onCancelRejection);
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!reason.reportValidity()) return;
        handlers.onTransition('rejected', reason.value.trim());
    });
    form.append(label, reason, createText(document, 'p', 'staff-application-state', 'Ret gerekçesi yalnız ret işlemi onaylandığında öğrenciye iletilir.'), cancel, submit);
    return form;
}

function validatePreviewCapability(capability, expectedOrigin) {
    const url = new URL(capability?.url);
    const isValidExpiry = typeof capability?.expires_at === 'string' && Number.isFinite(Date.parse(capability.expires_at));
    const sameOriginBlob = url.protocol === 'blob:' && url.origin === expectedOrigin;
    if (!sameOriginBlob || !capability?.blob || !SAFE_PREVIEW_MEDIA_TYPES.has(capability?.media_type) || !isValidExpiry) {
        throw new Error('Preview capability is invalid.');
    }
    return { ...capability, url: url.href };
}

async function readCleanArchiveManifest(applicationId, signal, state, api) {
    const detail = state.detail?.application.id === applicationId
        ? state.detail : await api.readApplicationDetail(applicationId, signal);
    if (signal.aborted) throw new DOMException('Canceled', 'AbortError');
    const blockedDocument = detail.documents.find((item) => item.revision_number
        && ['pending', 'unsafe', 'failed'].includes(item.scan_status));
    if (blockedDocument) throw Object.assign(new Error(readDocumentAccessMessage(blockedDocument)), {
        code: `DOCUMENT_SCAN_${blockedDocument.scan_status.toUpperCase()}`
    });
    return api.createArchiveManifest(applicationId, signal);
}

function createPreviewPanel(document, preview, handlers) {
    if (!preview) return null;
    const panel = document.createElement('section');
    const close = document.createElement('button');
    panel.id = 'staff-document-preview';
    panel.className = 'staff-document-preview';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', `Belge önizlemesi: ${preview.document.filename || ''}`);
    close.type = 'button';
    close.className = 'btn btn-outline';
    close.dataset.action = 'close-document-preview';
    close.textContent = 'Önizlemeyi kapat';
    close.addEventListener('click', handlers.onClose);
    panel.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') handlers.onClose();
    });
    panel.append(createText(document, 'h4', '', `Önizleme: ${preview.document.filename || 'Belge'}`), close);
    if (preview.status === 'loading') {
        panel.append(createText(document, 'p', 'staff-applications-state', 'Önizleme hazırlanıyor…'));
    } else if (preview.status === 'error' || preview.status === 'expired') {
        const message = preview.status === 'expired'
            ? 'Önizleme süresi doldu. Yeni bir erişim oluşturun.'
            : 'Belge önizlemesi açılamadı. Lütfen tekrar deneyin.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-outline';
        retry.dataset.action = 'retry-document-preview';
        retry.textContent = 'Yeniden önizle';
        retry.addEventListener('click', (event) => handlers.onRetry(event.currentTarget));
        panel.append(createText(document, 'p', 'staff-applications-state', message), retry);
    } else if (preview.status === 'ready' && preview.capability.media_type === 'application/pdf') {
        const navigation = document.createElement('div');
        const previous = document.createElement('button');
        const next = document.createElement('button');
        const pageLabel = createText(document, 'span', 'staff-preview-page', `Sayfa ${preview.pageNumber} / ${preview.pageCount}`);
        const canvas = document.createElement('canvas');
        navigation.className = 'staff-preview-navigation';
        previous.type = 'button';
        previous.className = 'btn btn-outline';
        previous.dataset.action = 'previous-preview-page';
        previous.disabled = preview.pageNumber <= 1;
        previous.textContent = 'Önceki sayfa';
        previous.addEventListener('click', handlers.onPreviousPage);
        next.type = 'button';
        next.className = 'btn btn-outline';
        next.dataset.action = 'next-preview-page';
        next.disabled = preview.pageNumber >= preview.pageCount;
        next.textContent = 'Sonraki sayfa';
        next.addEventListener('click', handlers.onNextPage);
        canvas.className = 'staff-preview-pdf-page';
        canvas.setAttribute('aria-label', `PDF sayfa ${preview.pageNumber}`);
        navigation.append(previous, pageLabel, next);
        panel.append(navigation, canvas);
    } else if (preview.status === 'ready') {
        const image = document.createElement('img');
        image.alt = `Belge önizlemesi: ${preview.document.filename || 'Görsel'}`;
        image.referrerPolicy = 'no-referrer';
        image.src = preview.capability.url;
        panel.append(image);
    }
    return panel;
}

function renderDetail(root, state, handlers) {
    const document = root.ownerDocument;
    const panel = document.createElement('div');
    const back = document.createElement('button');
    panel.className = 'staff-application-detail-view';
    back.type = 'button';
    back.className = 'btn btn-primary';
    back.dataset.action = 'back-to-queue';
    back.textContent = 'Başvuru listesine dön';
    back.addEventListener('click', handlers.onBack);
    panel.append(back);
    if (state.loading) {
        panel.append(createText(document, 'p', 'staff-applications-state', 'Başvuru ayrıntıları yükleniyor…'));
    } else if (state.error) {
        const message = state.errorStatus === 401
            ? 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.'
            : 'Başvuru ayrıntıları yüklenemedi. Lütfen tekrar deneyin.';
        panel.append(createText(document, 'p', 'staff-applications-state', message));
    } else if (state.detail) {
        const preReviewBar = createPreReviewBar(document, state.detail.application, state);
        if (preReviewBar) panel.append(preReviewBar);
        panel.append(
            createApplicationArchiveAction(document, state.detail.application, state,
                handlers.onDownloadArchive, handlers.onPrepareYoksisPdf, handlers.onDeleteApplication),
            createApplicationSummary(document, state.detail.application, state, handlers),
            createApplicationWorkflow(document, state.detail.application, state.detail, state, handlers),
            createDocumentSection(document, state.detail.application.id, state.detail.documents, state, handlers)
        );
    }
    if (state.archiveMessage) panel.append(createText(document, 'p', 'staff-applications-state', state.archiveMessage));
    if (state.archiveError) panel.append(createText(document, 'p', 'staff-applications-state', state.archiveError));
    if (state.archiveMessage || state.archiveError) {
        panel.append(createStaffToast(document, state.archiveError || state.archiveMessage, () => {
            handlers.onDismissToast?.();
        }));
    }
    const previewPanel = createPreviewPanel(document, state.preview, handlers);
    if (previewPanel) panel.append(previewPanel);
    root.replaceChildren(panel);
}

function createStaffApplicationsApi() {
    async function request(path, options = {}) {
        let response;
        try {
            response = await fetch(path, { credentials: 'same-origin', ...options });
        } catch {
            throw Object.assign(new Error('Staff request failed.'), { status: 0 });
        }
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw Object.assign(new Error(payload?.error?.message || 'Staff request failed.'), {
            status: response.status, code: payload?.error?.code
        });
        return payload;
    }
    const postJson = (path, body) => request(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    return {
        queryApplications(query) {
            return request('/api/staff/applications/query', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query)
            });
        },
        readApplicationDetail(applicationId, signal) {
            return request(`/api/staff/applications/${encodeURIComponent(applicationId)}`, { signal });
        },
        readMissingDocuments(applicationId, signal) {
            return request(`/api/staff/missing-documents?recordKind=online&recordId=${encodeURIComponent(applicationId)}`, { signal });
        },
        // Same detail request as readApplicationDetail; the batch pre-review gate checks for this name.
        getApplication(applicationId, signal) {
            return request(`/api/staff/applications/${encodeURIComponent(applicationId)}`, { signal });
        },
        updateApplicationFields(applicationId, lockVersion, fields) {
            return request(`/api/staff/applications/${encodeURIComponent(applicationId)}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ lock_version: lockVersion, fields })
            });
        },
        createGocnetAttempt(applicationId, body) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/gocnet-attempts`, body);
        },
        recordGocnetEvent(applicationId, attemptId, body) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/gocnet-attempts/${encodeURIComponent(attemptId)}/events`, body);
        },
        transferApplicationToSpreadsheet(applicationId, action) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/spreadsheet`, { action });
        },
        createPreviewCapability(applicationId, code) {
            return fetch(APPLICATION_DOCUMENT_ROUTE(applicationId, code, 'preview'), {
                method: 'POST', credentials: 'same-origin'
            }).then(async (response) => {
                if (!response.ok) {
                    const payload = await response.json().catch(() => ({}));
                    throw Object.assign(new Error(payload?.error?.message || 'Staff request failed.'), {
                        status: response.status, code: payload?.error?.code
                    });
                }
                const mediaType = response.headers.get('Content-Type')?.split(';')[0];
                if (!SAFE_PREVIEW_MEDIA_TYPES.has(mediaType)) throw new Error('Preview media type is invalid.');
                const blob = await response.blob();
                return {
                    blob, url: URL.createObjectURL(blob), expires_at: new Date(Date.now() + PREVIEW_LIFETIME_MS).toISOString(),
                    media_type: mediaType
                };
            });
        },
        createArchiveManifest(applicationId, signal) {
            return request(`/api/staff/applications/${encodeURIComponent(applicationId)}/documents/archive-manifest`, { method: 'POST', signal });
        },
        deleteApplication(applicationId) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/delete`, { confirmed: true });
        },
        resetAccessCode(applicationId) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/reset-access-code`, {});
        },
        savePreReview(applicationId, payload) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/pre-review`, payload);
        },
        readArchiveFile(applicationId, file, signal) {
            const query = new URLSearchParams({
                revision: String(file.expected_revision_number), identity: file.object_identity
            });
            return fetch(`/api/staff/applications/${encodeURIComponent(applicationId)}/documents/${encodeURIComponent(file.code)}/archive-file?${query}`, {
                credentials: 'same-origin', signal
            });
        },
        approveDocument(applicationId, code, revisionNumber) {
            return postJson(APPLICATION_DOCUMENT_ROUTE(applicationId, code, 'approve'), {
                expected_revision_number: revisionNumber
            });
        },
        unapproveDocument(applicationId, code, revisionNumber) {
            return postJson(APPLICATION_DOCUMENT_ROUTE(applicationId, code, 'unapprove'), {
                expected_revision_number: revisionNumber
            });
        },
        prioritizeDocumentScan(applicationId, code) {
            return postJson(APPLICATION_DOCUMENT_ROUTE(applicationId, code, 'scan'), {});
        },
        readScannerStatus() {
            return request('/api/staff/scanner/status');
        },
        requestDocumentResubmission(applicationId, code, revisionNumber, reason) {
            return postJson(APPLICATION_DOCUMENT_ROUTE(applicationId, code, 'request-resubmission'), {
                expected_revision_number: revisionNumber, reason
            });
        },
        transitionApplication(applicationId, targetStatus, updatedAt, rejectionReason = null, directTransfer = false) {
            return postJson(`/api/staff/applications/${encodeURIComponent(applicationId)}/status`, {
                target_status: targetStatus, expected_updated_at: updatedAt,
                ...(directTransfer ? { direct_transfer: true } : {}),
                ...(targetStatus === 'rejected' ? { rejection_reason: rejectionReason } : {})
            });
        }
    };
}

/**
 * Initializes the authenticated, read-only staff application queue and detail workspace.
 * @param {HTMLElement} root Manager mount element inside the applications workspace.
 * @param {{queryApplications: (query: object) => Promise<object>, readApplicationDetail: (id: string) => Promise<object>}|null} [api] Optional API adapter for tests.
 * @param {{mergeDocumentsToPdf?: Function, downloadPdfFile?: Function, openPdfMergerModal?: Function, autoStartBackground?: boolean, backgroundStartDelayMs?: number}} [services] Optional PDF service overrides for tests. With `autoStartBackground: true`, Ön Kontrol starts once after `backgroundStartDelayMs` on any staff screen, without opening the queue.
 * @returns {void} Registers the workspace view handler.
 */
export function initializeStaffApplicationsManager(root, api = createStaffApplicationsApi(), services = {}) {
    const mergePdf = services?.mergeDocumentsToPdf || mergeDocumentsToPdf;
    const savePdfFile = services?.downloadPdfFile || downloadPdfFile;
    const loadOpenPdfMergerModal = typeof services?.openPdfMergerModal === 'function'
        ? async () => services.openPdfMergerModal
        : async () => (await import('../ui/pdfMergerModal.js')).openPdfMergerModal;
    const document = root.ownerDocument;
    const state = {
        view: 'queue', loading: false, error: false, errorStatus: null, detail: null,
        actionPending: null, actionError: null, actionNotice: null, scanQueuedCode: null, resubmissionDocument: null,
        resubmissionReason: '',
        fieldEdit: null, fieldEditNotice: null, fieldEditBannerError: null,
        // Dönem edit of the open detail: { applicationId, value, pending, error }; null when none.
        academicTermEdit: null,
        rejectionTarget: null, rejectionReason: '',
        preview: null, result: null, backgroundProgress: null, archiveApplicationId: null, archiveController: null,
        deletingApplicationId: null,
        combinedPdfApplicationId: null, combinedPdfController: null, bulkExportController: null, bulkExportReport: null,
        bulkExportProgress: null,
        archiveError: null, archiveMessage: null,
        spreadsheetPending: new Set(), spreadsheetErrors: {},
        gocnetPending: new Set(), gocnetResults: {},
        recordNotes: new Map(), recordNotesResult: null,
        preReview: { running: false, progress: null, message: null, error: null },
        batchPreReview: { running: false, stopRequested: false, stopped: false, done: 0, total: 0, clean: 0, warning: 0, highRisk: 0, skipped: 0, message: null },
        // Queue row whose reason card (Ön Kontrol Nedenleri) is open; null when none is.
        openPreReviewCardId: null,
        missingDocuments: null,
        // Term counts of the last queue response; they drive the Dönem select and the summary bar.
        termCounts: [],
        query: { q: '', status: 'all', from_date: '', to_date: '', pre_review: 'all', reminder: 'all', academic_term: ACADEMIC_TERM_ALL, page: 1, page_size: 25 }
    };
    let queueRequestId = 0;
    let searchTimer = null;
    let spreadsheetTransferQueue = Promise.resolve();
    let archiveRequestId = 0;
    let previewTimer = null;
    let scanPollTimer = null;
    let scanPollStartedAt = 0;
    let previewRequestId = 0;
    let previewTriggerCode = null;
    // Application of the open preview; it can come from the queue, where state.detail is not loaded.
    let previewApplicationId = null;
    let previewRenderTask = null;
    const canRunPreReview = typeof api?.createArchiveManifest === 'function' && typeof api?.readArchiveFile === 'function'
        && typeof api?.savePreReview === 'function';
    const canRunBatchPreReview = typeof api?.getApplication === 'function' && canRunPreReview;
    const batchItemDelayMs = Number.isFinite(services?.batchPreReviewItemDelayMs)
        ? services.batchPreReviewItemDelayMs
        : BATCH_PRE_REVIEW_ITEM_DELAY_MS;
    // Set when the user stops a batch run; blocks automatic restarts until the user clicks the batch button again.
    let autoBatchStopped = false;
    const runBatchPreReviewManually = () => {
        autoBatchStopped = false;
        void runBatchPreReview();
    };
    const clearPreviewTimer = () => {
        if (previewTimer !== null) document.defaultView.clearTimeout(previewTimer);
        previewTimer = null;
    };
    const clearScanPoll = () => {
        if (scanPollTimer !== null) document.defaultView.clearTimeout(scanPollTimer);
        scanPollTimer = null;
    };
    const render = () => {
        if (state.view === 'queue' && state.actionPending) {
            root.querySelectorAll('button, input, select').forEach(element => { element.disabled = true; });
            return;
        }
        const dismissToast = () => {
            state.archiveMessage = null;
            state.archiveError = null;
            render();
        };
        // Re-rendering rebuilds the preview panel with an empty canvas; the page already drawn is put back below.
        const renderedPreviewCanvas = findRenderedPreviewCanvas();
        if (state.view === 'detail') renderDetail(root, state, {
            onBack: returnToQueue,
            onPreview: openPreview,
            onClose: closePreview,
            onRetry: () => openPreview(state.preview?.document),
            onPreviousPage: () => changePreviewPage(-1),
            onNextPage: () => changePreviewPage(1),
            onApprove: approveDocument,
            onUnapprove: unapproveDocument,
            onScanDocument: prioritizeDocumentScan,
            onOpenResubmission: openResubmission,
            onCancelResubmission: cancelResubmission,
            onRequestResubmission: requestResubmission,
            onTransition: transitionApplication,
            onBeginRejection: beginApplicationRejection,
            onCancelRejection: cancelApplicationRejection,
            onDownloadArchive: downloadArchive,
            onPrepareYoksisPdf: prepareYoksisPdf,
            onDeleteApplication: deleteApplication,
            onDismissToast: dismissToast,
            onBeginFieldEdit: fieldEditController.beginEdit,
            onUpdateFieldDraft: fieldEditController.updateDraftValue,
            onSaveFieldEdit: fieldEditController.saveEdit,
            onCancelFieldEdit: fieldEditController.cancelEdit,
            onSaveAcademicTerm: saveAcademicTerm,
            onOpenMissingDocuments: openMissingDocuments,
            getMissingDocumentsReceiveOptions: missingDocumentsTarget,
            onReadEIkametNo: typeof api?.createArchiveManifest === 'function'
                ? (applicationId, signal) => readRegistrationNumberFromForm({ applicationId, api, signal })
                : null
        });
        else renderQueue(root, state, {
            onSearch: submitSearch, onQueryChange: scheduleSearch, onRetry: loadQueue, onPageChange: changePage, onOpenDetail: openDetail,
            onDownloadPdf: downloadApplicationPdf, onDeleteApplication: deleteApplication,
            onResetDraftAccess: resetDraftAccess,
            onSendToMigration: sendToMigration, onRevertFromMigration: revertFromMigration, onDismissToast: dismissToast,
            onSpreadsheetTransfer: transferApplicationToSpreadsheet, onGocnetTransfer: checkGocnetTransfer,
            onBulkMigrationExport: exportMigrationApplications,
            canRunBatchPreReview,
            onRunBatchPreReview: runBatchPreReviewManually, onStopBatchPreReview: stopBatchPreReview,
            onClosePreview: closePreview,
            onRetryPreview: () => openPreview(state.preview?.document, previewApplicationId),
            onPreviousPreviewPage: () => changePreviewPage(-1),
            onNextPreviewPage: () => changePreviewPage(1),
            preReviewCardOptions: {
                openPreReviewCardId: state.openPreReviewCardId,
                onToggleReasonCard: togglePreReviewCard,
                onPreviewDocument: previewFlaggedDocument
            }
        });
        if (renderedPreviewCanvas) {
            const freshCanvas = root.querySelector('#staff-document-preview .staff-preview-pdf-page');
            if (freshCanvas && freshCanvas !== renderedPreviewCanvas) freshCanvas.replaceWith(renderedPreviewCanvas);
        }
        root.dataset.staffView = state.view;
        try {
            const eventType = typeof CustomEvent === 'function' ? CustomEvent : document.defaultView?.CustomEvent;
            if (eventType) {
                document.dispatchEvent(new eventType('staff-applications:view-changed', {
                    detail: { view: state.view }
                }));
            }
        } catch {
            // View change event is best effort for UI layout syncing
        }
    };
    const fieldEditController = createApplicationFieldEditController({
        root,
        state,
        api,
        render,
        refreshDetail,
        refreshQueueSnapshot
    });
    function discardPreview() {
        previewRequestId += 1;
        clearPreviewTimer();
        previewRenderTask?.cancel();
        previewRenderTask = null;
        state.preview?.pdfLoadingTask?.destroy?.().catch(() => {});
        const previewUrl = state.preview?.capability?.url;
        if (previewUrl?.startsWith('blob:')) document.defaultView.URL.revokeObjectURL?.(previewUrl);
        state.preview = null;
        previewTriggerCode = null;
    }
    function findApplicationRecord(applicationId) {
        if (state.detail?.application?.id === applicationId) return state.detail.application;
        return state.result?.items?.find((item) => item.id === applicationId) || null;
    }
    function readArchiveFilename(applicationId) {
        const applicationObj = findApplicationRecord(applicationId);
        return createArchiveFilename({
            firstName: applicationObj?.first_name,
            lastName: applicationObj?.last_name,
            studentNumber: applicationObj?.student_number
        });
    }
    function readStudentPdfFilename(applicationId) {
        const applicationObj = findApplicationRecord(applicationId);
        return createStudentFilename({
            firstName: applicationObj?.first_name,
            lastName: applicationObj?.last_name,
            passportNumber: applicationObj?.passport_number
        });
    }
    async function exportMigrationApplications() {
        const view = document.defaultView;
        if (state.bulkExportController || state.archiveController || state.combinedPdfController) return;
        if (typeof view?.showDirectoryPicker !== 'function' || view.isSecureContext === false) {
            state.archiveError = 'Bu tarayıcı klasör seçmeyi desteklemiyor. Ofis bilgisayarında Chrome veya Edge ile deneyin.';
            render();
            return;
        }
        const controller = new AbortController();
        state.bulkExportController = controller;
        state.archiveError = null;
        state.bulkExportReport = null;
        state.archiveMessage = null;
        state.bulkExportProgress = { phase: 'list' };
        render();
        try {
            const directory = await view.showDirectoryPicker({ mode: 'readwrite' });
            const applications = await listSentToMigrationApplications(api, controller.signal);
            if (applications.length === 0) {
                state.archiveMessage = 'Göç İdaresine gönderilmiş başvuru bulunamadı.';
                return;
            }
            const result = await runMigrationBulkExport({
                api, directory, window: view, applications, signal: controller.signal,
                onProgress: (progress) => {
                    // In-place update only: a full re-render per tick made the counters flicker.
                    state.bulkExportProgress = progress;
                    const box = root.querySelector('[data-bulk-progress]');
                    if (box) fillBulkExportProgress(root.ownerDocument, box, progress);
                }
            });
            state.bulkExportReport = { ...result.report, failed_entries: result.failed_entries, summary_file: result.summary_file };
            state.archiveMessage = `Toplu indirme bitti: ${result.report.saved} / ${result.report.requested} başvuru indi (%${result.report.success_percent}).`;
            if (result.failed > 0) {
                state.archiveError = 'Aşağıdaki başvurular indirilemedi. Bu başvuruların belgelerini silmeden önce kontrol edin.';
            }
        } catch (error) {
            state.archiveMessage = null;
            state.archiveError = error?.name === 'AbortError'
                ? 'Toplu indirme iptal edildi.'
                : (typeof error?.message === 'string' ? error.message : 'Toplu indirme tamamlanamadı.');
        } finally {
            state.bulkExportController = null;
            state.bulkExportProgress = null;
            render();
        }
    }
    function cancelArchive() {
        archiveRequestId += 1;
        state.archiveController.abort();
        state.archiveApplicationId = null;
        state.archiveController = null;
        state.archiveError = null;
        state.archiveMessage = 'ZIP indirme işlemi iptal edildi; eksik arşiv sunulmadı.';
        render();
    }
    async function completeArchiveDownload(applicationId, archiveController, requestId) {
        try {
            await downloadApplicationArchive({
                applicationId, window: document.defaultView,
                signal: archiveController.signal,
                suggestedName: readArchiveFilename(applicationId),
                getManifest: (signal) => readCleanArchiveManifest(applicationId, signal, state, api),
                fetchFile: (id, file, signal) => api.readArchiveFile(id, file, signal)
            });
            if (requestId === archiveRequestId) state.archiveMessage = 'ZIP arşivi hazırlandı.';
        } catch (error) {
            if (requestId !== archiveRequestId) return;
            state.archiveError = error?.name === 'AbortError'
                ? 'ZIP indirme işlemi iptal edildi; eksik arşiv sunulmadı.'
                : (typeof error?.message === 'string' && /ZIP|Belge/.test(error.message)
                    ? error.message : 'ZIP hazırlanamadı. Belge tarama durumlarını kontrol edip tekrar deneyin.');
        } finally {
            if (requestId === archiveRequestId) {
                state.archiveApplicationId = null;
                state.archiveController = null;
                render();
            }
        }
    }
    async function downloadArchive(applicationId) {
        if (state.archiveController && state.archiveApplicationId === applicationId) {
            cancelArchive();
            return;
        }
        if (!api.createArchiveManifest || !api.readArchiveFile || state.archiveController || state.combinedPdfController) return;
        const archiveController = new AbortController();
        const requestId = ++archiveRequestId;
        state.archiveApplicationId = applicationId;
        state.archiveController = archiveController;
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        await completeArchiveDownload(applicationId, archiveController, requestId);
    }
    async function fetchOrderedCleanFiles(applicationId, signal) {
        const manifest = await readCleanArchiveManifest(applicationId, signal, state, api);
        if (!Array.isArray(manifest?.files) || manifest.files.length === 0) {
            throw new Error('Birleştirilecek güncel ve güvenli evrak bulunamadı.');
        }
        if (manifest.files.length > 30) throw new Error('PDF için en fazla 30 evrak birleştirilebilir.');
        const FileClass = document.defaultView?.File || File;
        // Download a few documents at a time; results keep the manifest order.
        const orderedFiles = new Array(manifest.files.length);
        let nextIndex = 0;
        const downloadNext = async () => {
            while (nextIndex < manifest.files.length) {
                const index = nextIndex;
                nextIndex += 1;
                const file = manifest.files[index];
                if (signal.aborted) throw new DOMException('Canceled', 'AbortError');
                const response = await api.readArchiveFile(applicationId, file, signal);
                if (!response.ok || !response.body) throw new Error(`“${file.entry_name}” güvenli biçimde alınamadı; PDF oluşturulmadı.`);
                const blob = await response.blob();
                if (blob.size !== file.byte_size) throw new Error(`“${file.entry_name}” boyutu doğrulanamadı; PDF oluşturulmadı.`);
                orderedFiles[index] = new FileClass([blob], file.entry_name, { type: file.media_type });
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, manifest.files.length) }, downloadNext));
        return orderedFiles;
    }
    function cancelCombinedPdf() {
        archiveRequestId += 1;
        state.combinedPdfController.abort();
        state.combinedPdfApplicationId = null;
        state.combinedPdfController = null;
        state.archiveError = null;
        state.archiveMessage = 'Tek PDF indirme iptal edildi.';
        render();
    }
    async function downloadApplicationPdf(applicationId) {
        if (state.combinedPdfController && state.combinedPdfApplicationId === applicationId) {
            cancelCombinedPdf();
            return;
        }
        if (!api.createArchiveManifest || !api.readArchiveFile || state.archiveController || state.combinedPdfController || state.bulkExportController) return;
        const controller = new AbortController();
        const requestId = ++archiveRequestId;
        state.combinedPdfApplicationId = applicationId;
        state.combinedPdfController = controller;
        state.archiveError = null;
        state.archiveMessage = 'Belgeler hazırlanıyor…';
        render();
        try {
            const orderedFiles = await fetchOrderedCleanFiles(applicationId, controller.signal);
            if (requestId !== archiveRequestId || controller.signal.aborted) return;
            state.archiveMessage = 'Belgeler tek PDF olarak birleştiriliyor…';
            render();
            const result = await mergePdf(orderedFiles, (progress) => {
                if (requestId !== archiveRequestId || controller.signal.aborted) return;
                if (progress?.message) {
                    state.archiveMessage = progress.message;
                    render();
                }
            });
            if (requestId !== archiveRequestId || controller.signal.aborted) return;
            const downloadFilename = readStudentPdfFilename(applicationId);
            if (result?.metrics?.targetReached) {
                savePdfFile(result.bytes, downloadFilename);
                state.archiveError = null;
                state.archiveMessage = 'Tek PDF indirildi.';
            } else {
                const openPdfMergerModal = await loadOpenPdfMergerModal();
                if (requestId !== archiveRequestId || controller.signal.aborted) return;
                state.archiveMessage = null;
                state.archiveError = 'Birleştirilen PDF 9 MiB YÖKSİS sınırını aştığı için indirilemedi; açılan pencereden sayfaları düzenleyin.';
                openPdfMergerModal({
                    initialFiles: orderedFiles,
                    maxFiles: 30,
                    downloadFilename,
                    contextLabel: 'Birleştirilen PDF 9 MiB sınırını aştı. Sayfaları azaltıp veya düzenleyip tekrar oluşturun.'
                });
            }
        } catch (error) {
            if (requestId !== archiveRequestId) return;
            state.archiveMessage = null;
            state.archiveError = error?.name === 'AbortError'
                ? 'Tek PDF indirme iptal edildi.'
                : (typeof error?.message === 'string' && /evrak|belge|PDF/i.test(error.message)
                    ? error.message : 'Tek PDF hazırlanamadı. Evrak güvenlik durumlarını kontrol edip tekrar deneyin.');
        } finally {
            if (requestId === archiveRequestId) {
                state.combinedPdfApplicationId = null;
                state.combinedPdfController = null;
                render();
            }
        }
    }
    async function prepareYoksisPdf(applicationId) {
        if (!api.createArchiveManifest || !api.readArchiveFile || state.archiveController || state.combinedPdfController || state.bulkExportController) return;
        const controller = new AbortController();
        const requestId = ++archiveRequestId;
        state.combinedPdfApplicationId = applicationId;
        state.combinedPdfController = controller;
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        try {
            const orderedFiles = await fetchOrderedCleanFiles(applicationId, controller.signal);
            if (requestId !== archiveRequestId || controller.signal.aborted) return;
            const openPdfMergerModal = await loadOpenPdfMergerModal();
            if (requestId !== archiveRequestId || controller.signal.aborted) return;
            render();
            openPdfMergerModal({
                initialFiles: orderedFiles,
                maxFiles: 30,
                downloadFilename: readStudentPdfFilename(applicationId),
                contextLabel: 'Tüm temiz evraklar başvurudaki sırayla eklendi. Tek PDF oluşturup boyutunu ve okunabilirliğini kontrol edin.'
            });
        } catch (error) {
            if (requestId !== archiveRequestId) return;
            state.archiveError = error?.name === 'AbortError'
                ? 'Tek PDF hazırlama iptal edildi.'
                : (typeof error?.message === 'string' && /evrak|belge|PDF/i.test(error.message)
                    ? error.message : 'Tek PDF hazırlanamadı. Evrak güvenlik durumlarını kontrol edip tekrar deneyin.');
        } finally {
            if (requestId === archiveRequestId) {
                state.combinedPdfApplicationId = null;
                state.combinedPdfController = null;
                render();
            }
        }
    }
    function closePreview() {
        const documentCode = previewTriggerCode;
        discardPreview();
        render();
        if (state.view === 'queue') {
            // Opened from a reason card: openPreReviewCardId is left as it is, so the card is still open; focus its Önizle button.
            [...root.querySelectorAll('[data-action="preview-flagged-document"]')]
                .find((button) => button.dataset.documentCode === documentCode)?.focus();
            return;
        }
        [...root.querySelectorAll('[data-action="preview-document"]')]
            .find((button) => button.dataset.documentCode === documentCode)?.focus();
    }
    function closePreviewOnWorkspaceExit() {
        fieldEditController.reset();
        discardPreview();
        render();
    }
    async function openPreview(documentItem, applicationId = state.detail?.application?.id) {
        if (!documentItem || documentItem.access_available !== true) return;
        discardPreview();
        const requestId = ++previewRequestId;
        previewTriggerCode = documentItem.code;
        previewApplicationId = applicationId;
        state.preview = { status: 'loading', document: documentItem, capability: null, requestId };
        render();
        root.querySelector('[data-action="close-document-preview"]')?.focus();
        let capability = null;
        let pdfDocument = null;
        let pdfLoadingTask = null;
        try {
            capability = validatePreviewCapability(await api.createPreviewCapability(
                applicationId, documentItem.code
            ), document.defaultView.location.origin);
            if (state.preview?.requestId !== requestId) {
                document.defaultView.URL.revokeObjectURL?.(capability.url);
                return;
            }
            if (capability.media_type === 'application/pdf') {
                if (!document.defaultView.pdfjsLib?.getDocument) await import('./pdfjs-bootstrap.js');
                const pdfjsLib = document.defaultView.pdfjsLib;
                const worker = typeof document.defaultView.__getSharedPdfWorker === 'function'
                    ? document.defaultView.__getSharedPdfWorker(pdfjsLib)
                    : getSharedPdfWorker(pdfjsLib);
                pdfLoadingTask = pdfjsLib.getDocument({
                    data: new Uint8Array(await capability.blob.arrayBuffer()),
                    isEvalSupported: false,
                    cMapUrl: `/pdfjs-support/${PDFJS_VERSION}/cmaps/`,
                    standardFontDataUrl: `/pdfjs-support/${PDFJS_VERSION}/standard_fonts/`,
                    wasmUrl: `/pdfjs-support/${PDFJS_VERSION}/wasm/`,
                    cMapPacked: true,
                    ...(worker ? { worker } : {})
                });
                pdfDocument = await pdfLoadingTask.promise;
            }
            if (state.preview?.requestId !== requestId) {
                await pdfLoadingTask?.destroy?.();
                document.defaultView.URL.revokeObjectURL?.(capability.url);
                return;
            }
            const expiresIn = Date.parse(capability.expires_at) - Date.now();
            if (expiresIn <= 0) {
                state.preview = { status: 'expired', document: documentItem, capability: null, requestId };
                await pdfLoadingTask?.destroy?.();
                document.defaultView.URL.revokeObjectURL?.(capability.url);
            } else {
                state.preview = { status: 'ready', document: documentItem, capability, pdfDocument, pdfLoadingTask,
                    pageNumber: 1, pageCount: pdfDocument?.numPages ?? 0, requestId };
                previewTimer = document.defaultView.setTimeout(() => {
                    if (state.preview?.requestId !== requestId) return;
                    previewRenderTask?.cancel();
                    previewRenderTask = null;
                    state.preview.pdfLoadingTask?.destroy?.().catch(() => {});
                    document.defaultView.URL.revokeObjectURL?.(capability.url);
                    state.preview = { status: 'expired', document: documentItem, capability: null, requestId };
                    previewTimer = null;
                    render();
                    root.querySelector('[data-action="retry-document-preview"]')?.focus();
                }, expiresIn);
            }
            render();
            if (state.preview?.status === 'ready' && pdfDocument) await renderPreviewPage(1, requestId);
            const focusTarget = state.preview.status === 'expired'
                ? '[data-action="retry-document-preview"]'
                : '[data-action="close-document-preview"]';
            root.querySelector(focusTarget)?.focus();
            return;
        } catch {
            if (state.preview?.requestId !== requestId) return;
            await pdfLoadingTask?.destroy?.();
            if (capability?.url) document.defaultView.URL.revokeObjectURL?.(capability.url);
            state.preview = { status: 'error', document: documentItem, capability: null, requestId };
        }
        render();
        root.querySelector('[data-action="retry-document-preview"]')?.focus();
    }
    async function renderPreviewPage(pageNumber, requestId) {
        const preview = state.preview;
        const canvas = root.querySelector('.staff-preview-pdf-page');
        if (!preview?.pdfDocument || !canvas || preview.requestId !== requestId) return;
        previewRenderTask?.cancel();
        const page = await preview.pdfDocument.getPage(pageNumber);
        if (state.preview?.requestId !== requestId) return;
        const baseViewport = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(1.5, 960 / baseViewport.width) });
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error('PDF preview canvas is unavailable.');
        const task = page.render({ canvasContext: context, viewport });
        previewRenderTask = task;
        try {
            await task.promise;
        } catch (error) {
            if (previewRenderTask !== task) return;
            throw error;
        }
        if (state.preview?.requestId !== requestId) return;
        // A render() that ran during the draw may have replaced this canvas; move the page just drawn back into the panel.
        const livePanelCanvas = root.querySelector('#staff-document-preview .staff-preview-pdf-page');
        if (livePanelCanvas && livePanelCanvas !== canvas) livePanelCanvas.replaceWith(canvas);
        canvas.style.width = `${Math.ceil(viewport.width)}px`;
        canvas.dataset.renderedRequestId = String(requestId);
        canvas.dataset.renderedPageNumber = String(pageNumber);
        preview.pageNumber = pageNumber;
        previewRenderTask = null;
    }
    /** The open preview's PDF canvas, when it already shows the page the preview state asks for; otherwise null. */
    function findRenderedPreviewCanvas() {
        const preview = state.preview;
        if (preview?.status !== 'ready' || !preview.pdfDocument) return null;
        const canvas = root.querySelector('#staff-document-preview .staff-preview-pdf-page');
        if (!canvas || !(canvas.width > 0 && canvas.height > 0)) return null;
        if (canvas.dataset.renderedRequestId !== String(preview.requestId)) return null;
        if (canvas.dataset.renderedPageNumber !== String(preview.pageNumber)) return null;
        return canvas;
    }
    function changePreviewPage(offset) {
        const preview = state.preview;
        if (!preview?.pdfDocument) return;
        const pageNumber = Math.min(preview.pageCount, Math.max(1, preview.pageNumber + offset));
        if (pageNumber === preview.pageNumber) return;
        preview.pageNumber = pageNumber;
        render();
        renderPreviewPage(pageNumber, preview.requestId).catch(() => {
            if (state.preview?.requestId !== preview.requestId) return;
            state.preview = { status: 'error', document: preview.document, capability: null, requestId: preview.requestId };
            render();
        });
    }
    async function loadQueue() {
        if (state.actionPending || state.deletingApplicationId) return;
        const requestId = ++queueRequestId;
        state.loading = true;
        state.error = false;
        render();
        try {
            const result = await api.queryApplications(buildQueueQuery(state.query));
            if (requestId !== queueRequestId || state.view !== 'queue') return;
            state.result = result;
            state.termCounts = Array.isArray(result?.term_counts) ? result.term_counts : [];
            if (result?.pre_review_progress) syncPreReviewProgress(result.pre_review_progress);
            state.recordNotesResult = null;
            state.recordNotes.clear();
        } catch (error) {
            if (requestId !== queueRequestId || state.view !== 'queue') return;
            state.error = true;
            state.errorStatus = error?.status ?? null;
        }
        if (requestId === queueRequestId && state.view === 'queue') {
            state.loading = false;
            render();
            // Automatic two-stage batch Ön Kontrol: unscanned rows on this page, or unscanned applications elsewhere in the queue.
            if (canRunBatchPreReview && !autoBatchStopped && !state.batchPreReview.running && state.view === 'queue'
                && hasBatchPreReviewWork() && !state.bulkExportController
                && !state.archiveController && !state.combinedPdfController && !state.actionPending) {
                void runBatchPreReview();
            }
        }
    }
    async function deleteApplication(item, trigger = null) {
        const applicationId = item?.id;
        if (!applicationId || state.actionPending || state.deletingApplicationId || typeof api.deleteApplication !== 'function') return;
        const confirmed = await confirmPermanentDelete(document, {
            name: [item.first_name, item.last_name].filter(Boolean).join(' '),
            number: item.reference_number || item.student_number || item.passport_number || '',
            kind: 'online',
            trigger
        });
        if (!confirmed) return;
        state.deletingApplicationId = applicationId;
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        let deleted = false;
        try {
            await api.deleteApplication(applicationId);
            deleted = true;
            state.deletingApplicationId = null;
            if (state.result?.items) {
                state.result = {
                    ...state.result,
                    items: state.result.items.filter((entry) => entry.id !== applicationId),
                    pagination: state.result.pagination ? {
                        ...state.result.pagination,
                        total_items: Math.max(0, (Number(state.result.pagination.total_items) || 0) - 1)
                    } : state.result.pagination
                };
                if (state.result.items.length === 0 && state.query.page > 1) {
                    state.query = { ...state.query, page: state.query.page - 1 };
                }
            }
            if (state.view === 'detail') {
                clearScanPoll();
                fieldEditController.reset();
                discardPreview();
                state.detail = null;
                state.view = 'queue';
            }
            state.archiveMessage = 'Kalıcı olarak silindi.';
            render();
        } catch (error) {
            console.error('Application permanent delete failed.', { errorName: error?.name || 'Error', code: error?.code });
            state.deletingApplicationId = null;
            state.archiveError = formatPermanentDeleteError(error);
            render();
        }
        if (deleted) {
            await loadQueue();
        }
    }
    async function transferApplicationToSpreadsheet(applicationId, action) {
        if (state.spreadsheetPending.has(applicationId) || typeof api.transferApplicationToSpreadsheet !== 'function') return;
        state.spreadsheetPending.add(applicationId);
        delete state.spreadsheetErrors[applicationId];
        render();
        const transfer = async () => {
            try {
                const result = await api.transferApplicationToSpreadsheet(applicationId, action);
                if (action === 'add' && (result?.state !== 'present' || typeof result.sheetName !== 'string')) throw new Error('Unconfirmed transfer result.');
                if (action === 'remove' && result?.state !== 'absent') throw new Error('Unconfirmed transfer result.');
                const item = state.result?.items.find((entry) => entry.id === applicationId);
                if (item) item.spreadsheet = result;
            } catch (error) {
                console.error('Application spreadsheet transfer failed.', { errorName: error?.name || 'Error' });
                state.spreadsheetErrors[applicationId] = 'E-Tabloya aktarılamadı. Listeyi yenileyip tekrar deneyin.';
            } finally {
                state.spreadsheetPending.delete(applicationId);
                render();
            }
        };
        const queuedTransfer = spreadsheetTransferQueue.then(transfer);
        spreadsheetTransferQueue = queuedTransfer.catch(() => {});
        await queuedTransfer;
    }
    async function requestGocnetAction(action, payload, timeoutMs = 45_000) {
        const view = document.defaultView;
        const requestId = view.crypto.randomUUID();
        return new Promise((resolve) => {
            let settled = false;
            const finish = (result) => {
                if (settled) return;
                settled = true;
                view.clearTimeout(timer);
                view.removeEventListener('message', onMessage);
                resolve(result);
            };
            const onMessage = (event) => {
                if (event.source !== view || event.origin !== view.location.origin || event.data?.source !== 'EXTENSION'
                    || event.data.requestId !== requestId) return;
                if (event.data.type === 'RESPONSE' && event.data.action === action) finish(event.data.response || { state: 'unknown' });
                else if (event.data.action === 'REQUEST_FAILED') finish({ state: 'unknown' });
            };
            const timer = view.setTimeout(() => finish({ state: 'unknown' }), timeoutMs);
            view.addEventListener('message', onMessage);
            view.postMessage({ source: 'WEB_APP', payload: { ...payload, action, requestId } }, view.location.origin);
        });
    }
    /**
     * Fast query only: reads the registration number from the residence form, then checks YÖKSİS.
     * Never merges or downloads the student PDFs, never saves or uploads to GöçNet, and writes no
     * GöçNet attempt or event; the form is only read and the YÖKSİS form is filled for staff to review.
     */
    async function checkGocnetTransfer(applicationId) {
        if (state.gocnetPending.has(applicationId) || typeof api.createArchiveManifest !== 'function'
            || typeof api.readArchiveFile !== 'function') return;
        state.gocnetPending.add(applicationId);
        delete state.gocnetResults[applicationId];
        render();
        try {
            let applicationNumber = await readRegistrationNumberFromForm({ applicationId, api });
            let corrections = {};
            while (!applicationNumber) {
                const corrected = await requestGocnetCorrection({
                    code: 'REGISTRATION_NUMBER_CONFIRMATION_REQUIRED',
                    message: corrections.registrationNumberCorrection
                        ? `Geçerli bir kayıt numarası girin (${currentIstanbulYear()}-XX-XXXXXXX).`
                        : 'Başvuru kayıt numarası formdan okunamadı; numarayı girin.',
                    candidates: []
                }, corrections);
                if (!corrected) {
                    state.gocnetResults[applicationId] = 'GöçNet sorgusu personel tarafından iptal edildi.';
                    return;
                }
                corrections = { ...corrections, ...corrected };
                applicationNumber = resolveRegistrationNumber([], corrected.registrationNumberCorrection || '');
            }
            const attemptId = document.defaultView.crypto.randomUUID();
            const check = (phase) => requestGocnetAction('CHECK_GOCNET_TRANSFER', {
                applicationNumber, phase, attemptId
            }, phase === 'form' ? 150_000 : 45_000);
            const result = await check('history');
            if (result.state === 'existing_record') {
                state.gocnetResults[applicationId] = 'Mevcut GöçNet kaydı bulundu; otomatik işlem durdu.';
            } else if (result.state === 'no_match') {
                const form = await check('form');
                if (form.state === 'student_data_filled' && form.yoksisTabId === result.yoksisTabId) {
                    state.gocnetResults[applicationId] = 'YÖKSİS formu dolduruldu; kontrol edip işlemi tamamlayabilirsiniz.';
                } else if (form.state === 'existing_record') {
                    state.gocnetResults[applicationId] = 'YÖKSİS kayıt sorgusu mevcut kaydı gösterdi; işlem durdu.';
                } else if (form.state === 'student_data_filled') {
                    // The form was filled in a different YÖKSİS tab than the one the history check ran in.
                    state.gocnetResults[applicationId] = 'YÖKSİS sekmesi değişti; form doldurma durduruldu. Tekrar deneyin.';
                } else {
                    const formReason = typeof form.reason === 'string' && form.reason ? ` Neden: ${form.reason.slice(0, 160)}` : '';
                    state.gocnetResults[applicationId] = `YÖKSİS formu doldurulamadı; kayıt açılmadı.${formReason}`;
                }
            } else {
                const rawReason = typeof result.reason === 'string' ? result.reason : '';
                const isScreenGuardReason = /^(?:not_on_gocnet_screen|history_section_missing)\b/.test(rawReason);
                const reason = rawReason ? ` Neden: ${rawReason.slice(0, 160)}` : '';
                // Geçmiş aşamasında henüz kayıt açılmadığı için ekran hatasında kullanıcıyı doğrudan iletim ekranına yönlendirir.
                state.gocnetResults[applicationId] = isScreenGuardReason
                    ? 'Kayıt açılmadı. YÖKSİS sekmesini GöçNet iletim ekranına getirip tekrar deneyin.'
                    : `Sonuç doğrulanamadı. YÖKSİS’i kontrol edin; otomatik tekrar yapılmadı.${reason}`;
            }
        } catch (error) {
            console.error('GöçNet fast query failed.', { errorName: error?.name || 'Error' });
            state.gocnetResults[applicationId] = error?.status === 409
                ? (error.message || 'Belgeler veya başka bir deneme değişti; kontrol durdu.')
                : describeGocnetPreparationError(error);
        } finally {
            state.gocnetPending.delete(applicationId);
            render();
        }
    }
    async function resetDraftAccess(applicationId) {
        if (state.actionPending || typeof api.resetAccessCode !== 'function') return;
        const confirmed = document.defaultView.confirm(
            'Öğrencinin resmi kimliğini ve öğrenci kaydını doğruladınız mı? Devam kodu yalnız doğrulanmış öğrenciye iletilmelidir.'
        );
        if (!confirmed) return;
        state.actionPending = `reset:${applicationId}`;
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        try {
            const credentials = await api.resetAccessCode(applicationId);
            document.defaultView.prompt(
                `Başvuru numarası: ${credentials.reference_number}\nYeni devam kodunu doğrulanmış öğrenciye güvenli kanaldan iletin.`,
                credentials.access_code
            );
            state.archiveMessage = 'Devam kodu yenilendi. Başvuru numarasını ve yeni kodu öğrenciye iletin.';
        } catch (error) {
            console.error('Draft access reset failed.', { errorName: error.name });
            state.archiveError = 'Devam kodu yenilenemedi. Listeyi yenileyip başvurunun durumunu kontrol edin.';
        } finally {
            state.actionPending = null;
            await loadQueue();
        }
    }
    function scheduleSearch(query, debounce) {
        queueRequestId += 1;
        if (searchTimer !== null) document.defaultView.clearTimeout(searchTimer);
        state.query = {
            ...state.query,
            ...query,
            reminder: query.reminder === 'due' ? 'due' : 'all',
            academic_term: query.academic_term || ACADEMIC_TERM_ALL,
            page: 1
        };
        if (!debounce) {
            void submitSearch(state.query);
            return;
        }
        searchTimer = document.defaultView.setTimeout(() => {
            searchTimer = null;
            if (state.view === 'queue') void submitSearch(state.query);
        }, 250);
    }
    async function submitSearch({ q, status, from_date, to_date, pre_review: preReview, reminder, academic_term: academicTerm }) {
        if (searchTimer !== null) document.defaultView.clearTimeout(searchTimer);
        searchTimer = null;
        if (state.actionPending) return;
        state.openPreReviewCardId = null;
        // A new search or filter starts a fresh list; earlier queue action notices no longer apply to it.
        state.archiveError = null;
        state.archiveMessage = null;
        state.query = {
            ...state.query,
            q,
            status,
            from_date,
            to_date,
            pre_review: preReview ?? state.query.pre_review,
            reminder: reminder === 'due' ? 'due' : 'all',
            academic_term: academicTerm ?? state.query.academic_term ?? ACADEMIC_TERM_ALL,
            page: 1
        };
        await loadQueue();
    }
    async function changePage(page) {
        if (state.actionPending) return;
        if (searchTimer !== null) document.defaultView.clearTimeout(searchTimer);
        searchTimer = null;
        state.openPreReviewCardId = null;
        state.query = { ...state.query, page };
        await loadQueue();
    }
    /** Opens or closes the reason card of a queue row (one card at a time). */
    function togglePreReviewCard(applicationId) {
        state.openPreReviewCardId = state.openPreReviewCardId === applicationId ? null : applicationId;
        render();
    }
    /**
     * Previews one of a row's flagged documents from its reason card without leaving the queue. The card stays open
     * (openPreReviewCardId is not cleared) so closing the preview returns to it; the detail view is not opened.
     */
    async function previewFlaggedDocument(applicationId, documentCode) {
        let detail;
        try {
            detail = await api.readApplicationDetail(applicationId);
        } catch {
            state.archiveMessage = null;
            state.archiveError = 'Belge önizlemesi açılamadı. Lütfen tekrar deneyin.';
            render();
            return;
        }
        // The user may have left the queue while the detail was loading; do not open a preview over another view.
        if (state.view !== 'queue') return;
        const targetDoc = detail?.documents?.find((doc) => doc.code === documentCode);
        if (targetDoc) void openPreview(targetDoc, applicationId);
    }
    async function loadDetailMissingDocuments(applicationId) {
        if (typeof api.readMissingDocuments !== 'function') return;
        const app = state.detail?.application;
        if (!app || app.id !== applicationId || !isMissingDocumentsEligible(app)) return;
        try {
            const summary = await api.readMissingDocuments(applicationId);
            if (state.view === 'detail' && state.detail?.application?.id === applicationId) {
                state.missingDocuments = summary;
                render();
            }
        } catch {
            // Missing-documents summary is supplementary on detail load.
        }
    }
    function missingDocumentsTarget(application) {
        return {
            recordKind: 'online',
            recordId: application.id,
            fetcher: api?.missingDocumentsFetcher || services?.fetcher,
            onUpdated: async (updated) => {
                if (state.detail?.application?.id === application.id) {
                    state.missingDocuments = updated;
                }
                await refreshDetail();
                await refreshQueueSnapshot();
            }
        };
    }
    function openMissingDocuments(application, trigger) {
        if (!application?.id || !isMissingDocumentsEligible(application)) return;
        openMissingDocumentDialog(document, {
            ...missingDocumentsTarget(application),
            trigger,
            onEditPhone: isApplicationFieldEditingAllowed(application)
                ? () => fieldEditController.beginEdit('phone')
                : null
        });
    }
    /**
     * Saves the open application's Dönem through the same PATCH as the field editor (lock_version + fields).
     * A lock conflict reloads the detail and keeps the chosen term in the select, so staff can save again.
     */
    async function saveAcademicTerm(academicTerm) {
        const application = state.detail?.application;
        if (!application || state.actionPending || state.fieldEdit?.pending || state.academicTermEdit?.pending) return;
        const applicationId = application.id;
        if (!isValidAcademicTerm(academicTerm)) {
            state.academicTermEdit = { applicationId, value: '', pending: false, error: 'Geçerli bir dönem seçin.' };
            render();
            return;
        }
        if (academicTerm === application.academic_term) {
            state.academicTermEdit = null;
            render();
            return;
        }
        if (typeof api?.updateApplicationFields !== 'function') {
            state.academicTermEdit = { applicationId, value: academicTerm, pending: false, error: 'Alan güncelleme şu an kullanılamıyor.' };
            render();
            return;
        }
        state.academicTermEdit = { applicationId, value: academicTerm, pending: true, error: null };
        state.fieldEditNotice = null;
        render();
        try {
            const response = await api.updateApplicationFields(applicationId, application.lock_version, { academic_term: academicTerm });
            if (state.detail?.application?.id !== applicationId) return;
            const updated = response?.application && typeof response.application === 'object'
                ? response.application
                : { ...application, academic_term: academicTerm };
            const savedTerm = updated.academic_term ?? academicTerm;
            state.detail = { ...state.detail, application: { ...updated, academic_term: savedTerm } };
            if (Array.isArray(state.result?.items)) {
                state.result = {
                    ...state.result,
                    items: state.result.items.map((item) => (item?.id === applicationId ? { ...item, academic_term: savedTerm } : item))
                };
            }
            state.academicTermEdit = null;
            state.fieldEditNotice = 'Dönem kaydedildi';
            const view = document.defaultView;
            view?.setTimeout?.(() => {
                if (state.fieldEditNotice !== 'Dönem kaydedildi') return;
                state.fieldEditNotice = null;
                if (state.view === 'detail') render();
            }, 3500);
            render();
            void refreshQueueSnapshot();
        } catch (error) {
            if (state.detail?.application?.id !== applicationId) return;
            const message = readFieldEditErrorMessage(error);
            if (error?.code === 'APPLICATION_UPDATE_CONFLICT') {
                await refreshDetail();
                if (state.detail?.application?.id !== applicationId) return;
            }
            state.academicTermEdit = { applicationId, value: academicTerm, pending: false, error: message };
            render();
        }
    }
    async function openDetail(applicationId) {
        if (state.actionPending || state.fieldEdit?.pending) return;
        queueRequestId += 1;
        fieldEditController.reset();
        state.academicTermEdit = null;
        discardPreview();
        state.rejectionTarget = null;
        state.rejectionReason = '';
        state.resubmissionDocument = null;
        state.resubmissionReason = '';
        state.openPreReviewCardId = null;
        state.missingDocuments = null;
        if (!state.preReview.running) state.preReview = { running: false, progress: null, message: null, error: null };
        state.view = 'detail';
        state.loading = true;
        state.error = false;
        state.detail = null;
        render();
        try {
            state.detail = await api.readApplicationDetail(applicationId);
        } catch (error) {
            state.error = true;
            state.errorStatus = error?.status ?? null;
        }
        state.loading = false;
        render();
        void loadDetailMissingDocuments(applicationId);
        // Applications without a saved Ön Kontrol are checked as soon as their detail is shown.
        if (state.detail && !state.detail.application.pre_review_level && canRunPreReview
            && !state.preReview.running && !state.actionPending) {
            void runPreReview(applicationId);
        }
    }
    async function refreshDetail() {
        const applicationId = state.detail?.application.id;
        if (!applicationId) return;
        const scrollY = document.defaultView?.scrollY ?? 0;
        try {
            state.detail = await api.readApplicationDetail(applicationId);
            state.error = false;
        } catch (error) {
            state.actionError = error?.status === 401
                ? 'Yetkili oturumu sona erdi. Sayfayı yenileyip yeniden giriş yapın.'
                : 'Güncel başvuru durumu alınamadı. Listeyi yenileyip tekrar deneyin.';
        }
        render();
        void loadDetailMissingDocuments(applicationId);
        if (scrollY > 0) document.defaultView?.scrollTo?.({ top: scrollY, behavior: 'instant' });
    }
    async function refreshQueueSnapshot() {
        if (typeof api.queryApplications !== 'function') return;
        try {
            state.result = await api.queryApplications(buildQueueQuery(state.query));
            state.termCounts = Array.isArray(state.result?.term_counts) ? state.result.term_counts : [];
            if (state.result?.pre_review_progress) syncPreReviewProgress(state.result.pre_review_progress);
            state.recordNotesResult = null;
            state.recordNotes.clear();
        } catch {
            // The visible detail remains usable; queue reloads when staff returns to it.
        }
    }
    /**
     * Runs the two-stage Ön Kontrol for the open application (browser text, then OCR for scanned documents),
     * saves it, and mirrors the result into the detail and queue rows.
     */
    async function runPreReview(applicationId) {
        const application = state.detail?.application;
        if (state.preReview.running || state.actionPending || !application || application.id !== applicationId) return;
        if (!canRunPreReview) return;
        state.preReview = { running: true, progress: 'Ön kontrol hazırlanıyor…', message: null, error: null };
        render();
        try {
            if (!document.defaultView.pdfjsLib?.getDocument) await import('./pdfjs-bootstrap.js');
            const { ocr_failed: isReadingFailed, ...result } = await runTwoStageApplicationPreReview({
                application,
                documents: state.detail.documents,
                api,
                pdfjsLib: document.defaultView.pdfjsLib,
                onProgress: (progress) => {
                    state.preReview.progress = readPreReviewProgress(progress);
                    render();
                }
            });
            await api.savePreReview(applicationId, result);
            const summary = { by_code: result.by_code, ocr_pages_used: result.ocr_pages_used };
            if (state.detail?.application?.id === applicationId) {
                state.detail.application.pre_review_level = result.overall_level;
                state.detail.application.pre_review_summary = summary;
            }
            const queueItem = state.result?.items?.find((item) => item.id === applicationId);
            if (queueItem) {
                queueItem.pre_review_level = result.overall_level;
                queueItem.pre_review_summary = summary;
            }
            state.preReview.message = isReadingFailed
                ? 'Ön kontrol tamamlandı; taranmış belgeler okunamadı. Belge okuma bilgisayarını kontrol edip yeniden çalıştırın.'
                : `Ön kontrol tamamlandı (${result.ocr_pages_used} sayfa OCR kullanıldı).`;
        } catch (error) {
            if (error?.name === 'AbortError') return;
            state.preReview.error = readPreReviewError(error);
        } finally {
            state.preReview.running = false;
            state.preReview.progress = null;
            render();
        }
    }

    /**
     * System-wide Ön Kontrol counter. Once the queue is loaded it lives on state.result; before that (a background run
     * started from another staff screen) it lives on state.backgroundProgress. Both are always written together.
     */
    function currentPreReviewProgress() {
        return state.result?.pre_review_progress || state.backgroundProgress || null;
    }

    /** Stores the counter in both places so the queue, once it loads, continues from the same value. */
    function commitPreReviewProgress(progress) {
        state.backgroundProgress = progress;
        if (state.result) state.result.pre_review_progress = progress;
    }

    /** Takes a server counter without moving backwards: a response may predate this PC's latest save (see mergePreReviewProgress). */
    function syncPreReviewProgress(serverProgress) {
        commitPreReviewProgress(mergePreReviewProgress(state.backgroundProgress, serverProgress));
    }

    /**
     * Batch progress is drawn only on the queue with its list loaded; a background run elsewhere must not touch the DOM.
     * While a run is live, a counter-only change (no visible row changed) rewrites just the status line in place, so the
     * queue table is not rebuilt for every finished application. Start, stop, finish and row changes do a full render.
     */
    function renderBatchProgress({ rowUpdated = false, full = false } = {}) {
        if (state.view !== 'queue' || !state.result) return;
        const status = root.querySelector('.staff-batch-pre-review-status');
        // An open preview must survive the run: a full render would replace its PDF canvas with a blank one.
        // Only the status line moves; closing the preview re-renders the queue with the new badges.
        if (state.preview) {
            if (status) status.textContent = formatBatchPreReviewStatus(state);
            return;
        }
        if (!full && !rowUpdated && state.batchPreReview.running && status) {
            status.textContent = formatBatchPreReviewStatus(state);
            return;
        }
        render();
    }

    /** Remaining system-wide unscanned applications, from the system-wide pre_review_progress (0 when unknown). */
    function remainingUnscanned() {
        const progress = currentPreReviewProgress();
        return progress ? Math.max(0, progress.total - progress.scanned) : 0;
    }

    /** True when the visible page has unscanned rows, or the server reports unscanned applications elsewhere. */
    function hasBatchPreReviewWork() {
        if (state.result?.items?.some((item) => !item.pre_review_level)) return true;
        return typeof api.queryApplications === 'function' && remainingUnscanned() > 0;
    }

    /**
     * Single-tab coordination: the batch runs only in the tab that holds the Web Lock for this browser. A second tab gets
     * `null` straight away (ifAvailable) and returns silently, so two tabs never scan the same backlog twice.
     * Without the Web Locks API the batch runs as before.
     */
    function runBatchPreReview() {
        const locks = document.defaultView?.navigator?.locks;
        if (typeof locks?.request !== 'function') return runBatchPreReviewExclusive();
        return locks.request(PRE_REVIEW_BATCH_LOCK_NAME, { ifAvailable: true }, (lock) => (
            lock === null ? undefined : runBatchPreReviewExclusive()
        ));
    }

    /**
     * Two-stage Ön Kontrol (browser text first, then OCR for scanned documents) run by this PC:
     * round 1 takes the unscanned rows on the visible page, then continuous rounds take unscanned applications from the
     * whole online queue until the system-wide counter reports none left. Applications run one at a time with a short
     * pause between them. Each application is attempted at most once per run; failures are counted as skipped.
     */
    async function runBatchPreReviewExclusive() {
        const batch = state.batchPreReview;
        if (batch.running || !canRunBatchPreReview || !hasBatchPreReviewWork()) return;
        if (state.loading || state.actionPending || state.bulkExportController || state.archiveController || state.combinedPdfController) return;
        // `running` is set before the PDF reader loads so a second queue load cannot start a duplicate run.
        // The bar is rendered only once the run is really starting, so a failed load never flashes a Durdur button.
        Object.assign(batch, {
            running: true, stopRequested: false, stopped: false, done: 0, total: 0,
            clean: 0, warning: 0, highRisk: 0, skipped: 0, message: null
        });
        try {
            if (!document.defaultView.pdfjsLib?.getDocument) await import('./pdfjs-bootstrap.js');
        } catch {
            Object.assign(batch, { running: false, stopRequested: false, message: 'Toplu ön kontrol başlatılamadı: PDF okuyucu yüklenemedi.' });
            renderBatchProgress();
            return;
        }
        // Full render on start: the Durdur button must appear, which an in-place status update cannot do.
        renderBatchProgress({ full: true });

        const attemptedIds = new Set();
        const isFresh = (item) => !attemptedIds.has(item.id) && !item.pre_review_level;
        const visibleRow = (applicationId) => state.result?.items?.find((item) => item.id === applicationId) ?? null;

        const processItem = async (item) => {
            if (batch.stopRequested) return;
            attemptedIds.add(item.id);
            // Only a visible row whose badge changed needs the queue table redrawn; off-screen rows only move the counter.
            let rowUpdated = false;
            try {
                const detail = await api.getApplication(item.id);
                const serverLevel = detail?.application?.pre_review_level;
                if (serverLevel) {
                    // Another PC finished this application first: mirror its result and skip OCR and the save.
                    const row = visibleRow(item.id);
                    if (row) {
                        row.pre_review_level = serverLevel;
                        row.pre_review_summary = detail.application.pre_review_summary ?? null;
                        rowUpdated = true;
                    }
                    return;
                }
                const result = await runTwoStageApplicationPreReview({
                    application: detail.application,
                    documents: detail.documents,
                    api,
                    pdfjsLib: document.defaultView.pdfjsLib
                });
                // Left unscanned, so a later run reads it once the office PC answers again.
                if (result.ocr_failed) throw new Error('Scanned documents could not be read.');
                const counterKey = { clean: 'clean', warning: 'warning', high_risk: 'highRisk' }[result.overall_level];
                if (!counterKey) throw new Error('Unknown pre-review level.');
                await api.savePreReview(item.id, result);
                const summary = { by_code: result.by_code, ocr_pages_used: result.ocr_pages_used };
                const row = visibleRow(item.id);
                if (row) {
                    row.pre_review_level = result.overall_level;
                    row.pre_review_summary = summary;
                    rowUpdated = true;
                }
                batch[counterKey] += 1;
                // The server had no level a moment ago, so this save is a first-time review: scanned and its level count move together.
                const progress = currentPreReviewProgress();
                if (progress) commitPreReviewProgress(countFirstTimeReview(progress, result.overall_level));
            } catch {
                batch.skipped += 1;
            } finally {
                batch.done += 1;
                renderBatchProgress({ rowUpdated });
            }
        };

        // Worker pool: up to `concurrency` items in flight; no new item starts once a stop is requested.
        // A short pause follows each application that is not the last one, so the staff tab stays responsive.
        const runPool = async (targets, concurrency, worker) => {
            let cursor = 0;
            const lane = async () => {
                while (cursor < targets.length && !batch.stopRequested) {
                    const target = targets[cursor];
                    cursor += 1;
                    await worker(target);
                    if (batchItemDelayMs > 0 && cursor < targets.length && !batch.stopRequested) {
                        await new Promise((resolve) => setTimeout(resolve, batchItemDelayMs));
                    }
                }
            };
            await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, lane));
        };

        const runRound = (targets) => {
            batch.total += targets.length;
            return runPool(targets, BATCH_PRE_REVIEW_CONCURRENCY, processItem);
        };

        // Fetches one page of unscanned applications from the whole online queue (not the visible filters).
        const fetchUnscannedPage = async (page) => {
            try {
                const next = await api.queryApplications({
                    status: 'all', pre_review: 'unscanned', page, page_size: BATCH_PRE_REVIEW_PAGE_SIZE
                });
                if (next?.pre_review_progress) syncPreReviewProgress(next.pre_review_progress);
                return Array.isArray(next?.items) ? next.items.filter(isFresh) : [];
            } catch {
                return [];
            }
        };

        try {
            const visibleTargets = (state.result?.items ?? []).filter((item) => !item.pre_review_level);
            if (visibleTargets.length > 0) await runRound(visibleTargets);

            if (typeof api.queryApplications === 'function') {
                while (!batch.stopRequested && remainingUnscanned() > 0) {
                    const remaining = remainingUnscanned();
                    // Several PCs start on different pages; a small backlog is read from the first page.
                    const pageLimit = Math.max(1, Math.min(BATCH_PRE_REVIEW_MAX_PAGE, Math.ceil(remaining / BATCH_PRE_REVIEW_PAGE_SIZE)));
                    const randomPage = remaining > BATCH_PRE_REVIEW_PAGE_SIZE ? 1 + Math.floor(Math.random() * pageLimit) : 1;
                    let fresh = await fetchUnscannedPage(randomPage);
                    if (fresh.length === 0 && randomPage > 1) fresh = await fetchUnscannedPage(1);
                    if (fresh.length === 0) break;
                    await runRound(shuffleInPlace(fresh));
                }
            }
        } finally {
            const stopped = batch.stopRequested && batch.done < batch.total;
            batch.running = false;
            batch.stopRequested = false;
            batch.stopped = stopped;
            batch.message = `${stopped ? 'Toplu ön kontrol durduruldu:' : 'Toplu ön kontrol tamamlandı:'} ${formatBatchCounts(batch)}`;
            // Full render on finish: the Durdur button goes away and Devam et / the result message take its place.
            renderBatchProgress({ full: true });
        }
    }

    /**
     * Background Ön Kontrol for a PC whose staff member has not opened the applications queue (services.autoStartBackground).
     * One silent probe: the batch starts only when the server reports unscanned applications. Errors are ignored.
     */
    async function startBackgroundPreReview() {
        const batch = state.batchPreReview;
        if (batch.running || autoBatchStopped || state.bulkExportController || state.archiveController
            || state.combinedPdfController || state.actionPending) return;
        let response = null;
        try {
            response = await api.queryApplications({ status: 'all', pre_review: 'unscanned', page: 1, page_size: 1 });
        } catch {
            return;
        }
        const serverProgress = response?.pre_review_progress;
        if (!serverProgress || !(serverProgress.scanned < serverProgress.total)) return;
        syncPreReviewProgress(serverProgress);
        // runBatchPreReview repeats the guards above (plus a loading check) and returns if the queue started a run meanwhile.
        void runBatchPreReview();
    }
    function stopBatchPreReview() {
        autoBatchStopped = true;
        if (!state.batchPreReview.running) return;
        state.batchPreReview.stopRequested = true;
        render();
    }

    function readActionError(error) {
        if (error?.code === 'MISSING_DOCUMENTS_OPEN') {
            return MISSING_DOCUMENTS_OPEN_ERROR;
        }
        if (error?.code === 'DOCUMENT_REVIEW_CONFLICT' || error?.code === 'APPLICATION_STATE_CONFLICT') {
            return 'Başvuru veya belge başka bir işlem nedeniyle değişti. Güncel durumu yeniden yüklendi.';
        }
        if (error?.code === 'APPLICATION_NOT_READY_FOR_APPROVAL') {
            return 'İşlem onayı için tüm zorunlu belgeler onaylanmış olmalıdır.';
        }
        return 'İşlem tamamlanamadı. Güncel durumu kontrol edip tekrar deneyin.';
    }
    async function completeAction(actionKey, operation, options = {}) {
        if (state.actionPending || state.fieldEdit?.pending) return;
        const scrollY = document.defaultView?.scrollY ?? 0;
        state.actionPending = actionKey;
        state.actionError = null;
        fieldEditController.reset();
        render();
        try {
            await operation();
            state.scanQueuedCode = null;
            state.actionNotice = actionKey.startsWith('approve:')
                ? 'Belge onaylandı.'
                : actionKey.startsWith('unapprove:')
                    ? 'Belge onayı kaldırıldı; belge yeniden incelenebilir.'
                    : actionKey.startsWith('status:') && state.detail?.application?.status && isStatusRevert(state.detail.application.status, actionKey.slice(7))
                        ? 'Başvuru durumu geri alındı.'
                        : 'İşlem tamamlandı.';
            if (actionKey.startsWith('status:')) {
                state.rejectionTarget = null;
                state.rejectionReason = '';
            }
            state.resubmissionDocument = null;
            state.resubmissionReason = '';
            discardPreview();
            await refreshDetail();
            await refreshQueueSnapshot();
        } catch (error) {
            state.actionError = readActionError(error);
            const handled = options.onError ? await options.onError(error) : false;
            if (!handled && error?.status === 409) {
                if (actionKey.startsWith('status:')) {
                    state.rejectionTarget = null;
                    state.rejectionReason = '';
                }
                state.resubmissionDocument = null;
                state.resubmissionReason = '';
                discardPreview();
                await refreshDetail();
                await refreshQueueSnapshot();
            }
        } finally {
            state.actionPending = null;
            render();
        }
        if (scrollY > 0) document.defaultView?.scrollTo?.({ top: scrollY, behavior: 'instant' });
    }
    function approveDocument(item) {
        return completeAction(`approve:${item.code}`, () => api.approveDocument(
            state.detail.application.id, item.code, item.revision_number
        ));
    }
    function unapproveDocument(item) {
        return completeAction(`unapprove:${item.code}`, () => api.unapproveDocument(
            state.detail.application.id, item.code, item.revision_number
        ));
    }
    async function prioritizeDocumentScan(item) {
        if (state.actionPending || item.scan_status !== 'pending' || !item.file_id) return;
        state.actionPending = `scan:${item.code}`;
        state.actionNotice = null;
        state.actionError = null;
        render();
        try {
            await api.prioritizeDocumentScan(state.detail.application.id, item.code);
            await refreshDetail();
            state.scanQueuedCode = item.code;
            const scannerStatus = await api.readScannerStatus?.();
            const isRunnerOnline = scannerStatus?.runners?.some((runner) =>
                runner.health === 'ready' && Date.now() - Date.parse(runner.seen_at) < 120_000);
            state.actionNotice = isRunnerOnline
                ? 'Gerçek ClamAV taraması kuyruğa alındı. Sonuç otomatik güncellenecek.'
                : 'Tarama kuyruğa alındı ancak PC’deki ClamAV çalıştırıcısı çevrimdışı. Çalıştırıcı bağlanınca gerçek tarama başlayacak.';
            if (isRunnerOnline) {
                clearScanPoll();
                scanPollStartedAt = Date.now();
                scheduleScanResultPoll(item.code);
            }
        } catch {
            state.actionError = 'Tarama başlatılamadı. PC’deki ClamAV çalıştırıcısının bağlı olduğunu kontrol edin.';
        } finally {
            state.actionPending = null;
            render();
        }
    }
    function scheduleScanResultPoll(documentCode) {
        scanPollTimer = document.defaultView.setTimeout(async () => {
            if (state.view !== 'detail' || !state.detail || Date.now() - scanPollStartedAt > 120_000) {
                clearScanPoll();
                return;
            }
            if (state.actionPending) { scheduleScanResultPoll(documentCode); return; }
            await refreshDetail();
            const currentDocument = state.detail?.documents.find((item) => item.code === documentCode);
            if (!currentDocument || currentDocument.scan_status !== 'pending') {
                state.actionNotice = currentDocument?.scan_status === 'clean'
                    ? 'ClamAV taraması tamamlandı: temiz.'
                    : `ClamAV taraması tamamlandı: ${readDocumentStateLabel(currentDocument?.scan_status || 'failed')}.`;
                clearScanPoll();
                render();
                document.dispatchEvent(new CustomEvent('scanner:refresh'));
                return;
            }
            scheduleScanResultPoll(documentCode);
        }, 3000);
    }
    function openResubmission(item) {
        state.resubmissionDocument = item;
        state.resubmissionReason = readDefaultResubmissionReason(item);
        state.actionError = null;
        render();
        root.querySelector('[data-action="resubmission-reason"]')?.focus();
    }
    function cancelResubmission() {
        if (state.actionPending) return;
        state.resubmissionDocument = null;
        state.resubmissionReason = '';
        state.actionError = null;
        render();
    }
    function requestResubmission(item, reason) {
        const application = state.detail?.application;
        if (!application) return;
        state.resubmissionReason = reason;
        let step1Succeeded = false;
        return completeAction(`resubmission:${item.code}`, async () => {
            if (application.status === 'submitted') {
                const transitioned = await api.transitionApplication(
                    application.id,
                    'under_review',
                    application.updated_at
                );
                step1Succeeded = true;
                state.detail = {
                    ...state.detail,
                    application: {
                        ...application,
                        ...(transitioned?.application || {}),
                        status: transitioned?.application_status || transitioned?.application?.status || 'under_review',
                        updated_at: transitioned?.updated_at || transitioned?.application?.updated_at || application.updated_at
                    }
                };
            }
            await api.requestDocumentResubmission(
                application.id,
                item.code,
                item.revision_number,
                reason
            );
        }, {
            onError: async () => {
                if (!step1Succeeded) return false;
                discardPreview();
                const preservedError = state.actionError;
                await refreshDetail();
                await refreshQueueSnapshot();
                state.actionError = preservedError;
                return true;
            }
        });
    }
    // A queue row goes stale when the scanner or a student upload touches the record after the list loaded
    // (seen live 2026-12-09). Reload the list so the next click carries the current version; never auto-retry.
    function readQueueTransitionError(error) {
        if (error?.code === 'MISSING_DOCUMENTS_OPEN') return MISSING_DOCUMENTS_OPEN_ERROR;
        if (error?.code === 'APPLICATION_STATE_CONFLICT') return 'Bu kayıt az önce güncellendi (ör. yeni belge yüklendi veya tarandı). Liste yenilendi; işlemi tekrar deneyin.';
        return error?.message || 'Başvuru durumu güncellenemedi.';
    }
    async function reloadQueueAfterStaleRow(error) {
        if (error?.code !== 'APPLICATION_STATE_CONFLICT') return;
        state.actionPending = null;
        try { await loadQueue(); } catch { /* the error message already tells staff to retry */ }
    }
    async function sendToMigration(item) {
        if (state.actionPending) return;
        state.actionPending = 'send-to-migration';
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        try {
            await api.transitionApplication(item.id, 'sent_to_migration', item.updated_at, null, true);
            state.archiveMessage = 'Başvuru Göç İdaresine iletildi olarak işaretlendi.';
            state.actionPending = null;
            await loadQueue();
        } catch (error) {
            state.archiveError = readQueueTransitionError(error);
            await reloadQueueAfterStaleRow(error);
        } finally {
            state.actionPending = null;
            render();
        }
    }
    async function revertFromMigration(item) {
        if (state.actionPending) return;
        const confirmed = document.defaultView.confirm(
            'Bu başvurunun Göç İdaresine iletildi işareti kaldırılacak ve başvuru “İncelemede” durumuna dönecek. Devam edilsin mi?'
        );
        if (!confirmed) return;
        state.actionPending = 'revert-from-migration';
        state.archiveError = null;
        state.archiveMessage = null;
        render();
        try {
            await api.transitionApplication(item.id, 'under_review', item.updated_at);
            state.archiveMessage = 'Başvurunun Göç İdaresine iletildi işareti kaldırıldı. Başvuru “İncelemede” durumuna döndü.';
            state.actionPending = null;
            await loadQueue();
        } catch (error) {
            state.archiveError = readQueueTransitionError(error);
            await reloadQueueAfterStaleRow(error);
        } finally {
            state.actionPending = null;
            render();
        }
    }
    function transitionApplication(targetStatus, rejectionReason = null) {
        if (targetStatus !== 'rejected') {
            state.rejectionTarget = null;
            state.rejectionReason = '';
        }
        return completeAction(`status:${targetStatus}`, () => api.transitionApplication(
            state.detail.application.id, targetStatus, state.detail.application.updated_at, rejectionReason
        ));
    }
    function beginApplicationRejection() {
        if (state.actionPending) return;
        state.rejectionTarget = 'rejected';
        state.rejectionReason = '';
        state.actionError = null;
        render();
        root.querySelector('[data-action="application-rejection-reason"]')?.focus();
    }
    function cancelApplicationRejection() {
        if (state.actionPending) return;
        state.rejectionTarget = null;
        state.rejectionReason = '';
        render();
    }
    function returnToQueue() {
        if (state.actionPending || state.fieldEdit?.pending) return;
        clearScanPoll();
        fieldEditController.reset();
        discardPreview();
        state.rejectionTarget = null;
        state.rejectionReason = '';
        state.resubmissionDocument = null;
        state.resubmissionReason = '';
        state.view = 'queue';
        state.error = false;
        state.loading = false;
        render();
    }
    let referenceNavigationPending = false;
    document.addEventListener('workspace:view-changed', (event) => {
        if (event.detail?.viewName !== 'applications') {
            clearScanPoll();
            fieldEditController.reset();
            closePreviewOnWorkspaceExit();
            return;
        }
        fieldEditController.reset();
        discardPreview();
        state.view = 'queue';
        // Topi sohbetinden gelen başvuru no araması sürüyorsa sorguyu ezme.
        if (referenceNavigationPending) return;
        void loadQueue();
    });
    document.addEventListener('staff-chat:open-reference', (event) => {
        const referenceNumber = typeof event.detail?.referenceNumber === 'string'
            ? event.detail.referenceNumber.trim()
            : '';
        if (!referenceNumber || state.actionPending || state.fieldEdit?.pending) return;
        void (async () => {
            referenceNavigationPending = true;
            try {
                if (searchTimer !== null) document.defaultView.clearTimeout(searchTimer);
                searchTimer = null;
                clearScanPoll();
                fieldEditController.reset();
                discardPreview();
                state.rejectionTarget = null;
                state.rejectionReason = '';
                state.resubmissionDocument = null;
                state.resubmissionReason = '';
                state.view = 'queue';
                state.detail = null;
                state.query = { ...state.query, q: referenceNumber, status: 'all', from_date: '', to_date: '', reminder: 'all', academic_term: ACADEMIC_TERM_ALL, page: 1 };
                await loadQueue();
                if (state.view !== 'queue') return;
                const wanted = referenceNumber.toUpperCase();
                const match = state.result?.items?.find((item) => item.reference_number?.toUpperCase() === wanted);
                if (match?.id) await openDetail(match.id);
            } finally {
                referenceNavigationPending = false;
            }
        })();
    });
    document.addEventListener('staff-scanner:open-application', (event) => {
        const applicationId = event.detail?.applicationId;
        if (applicationId) void openDetail(applicationId);
    });
    document.addEventListener('staff-scanner:resubmission-requested', (event) => {
        const applicationId = event.detail?.applicationId;
        if (state.view === 'detail') {
            if (applicationId && state.detail?.application?.id === applicationId) {
                void refreshDetail();
            }
            void refreshQueueSnapshot();
        } else if (state.view === 'queue') {
            void loadQueue();
        }
    });
    document.getElementById('btn-workspace-home')?.addEventListener('click', closePreviewOnWorkspaceExit);
    render();
    if (services?.autoStartBackground === true && canRunBatchPreReview) {
        const delay = Number.isFinite(services.backgroundStartDelayMs) ? services.backgroundStartDelayMs : BACKGROUND_PRE_REVIEW_START_DELAY_MS;
        document.defaultView.setTimeout(() => { void startBackgroundPreReview(); }, delay);
    }
}

const DEEP_LINK_PARAM = 'basvuru';
const DEEP_LINK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Opens an application detail from the `?basvuru=<id>` boot parameter and removes it from the URL.
 * @param {Document} doc Staff page document.
 * @param {Window} [win] Owner window.
 * @param {(() => void)|null} [openApplicationsView] Callback to switch to the applications workspace.
 * @returns {string|null} Opened application ID, or null when absent or invalid.
 */
export function openApplicationFromDeepLink(doc = document, win = doc?.defaultView, openApplicationsView = null) {
    if (!doc || !win?.location) return null;
    const url = new URL(win.location.href);
    const rawId = url.searchParams.get(DEEP_LINK_PARAM);
    if (rawId === null) return null;
    const candidate = rawId.trim();
    url.searchParams.delete(DEEP_LINK_PARAM);
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    win.history?.replaceState?.(win.history.state, '', nextUrl);
    if (!DEEP_LINK_ID_PATTERN.test(candidate)) return null;
    openApplicationsView?.();
    doc.dispatchEvent(new win.CustomEvent('staff-scanner:open-application', {
        detail: { applicationId: candidate }
    }));
    return candidate;
}
