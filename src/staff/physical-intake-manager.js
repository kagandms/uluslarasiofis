import { closePhysicalReceiptDialog } from './physical-receipt-dialog.js';
import { reservePhysicalReceiptPreview, deliverPhysicalReceiptPdf } from './physical-receipt-delivery.js';
import { startPhysicalReceiptDraft, assignPhysicalReference, saveAndPreparePhysicalReceipt, recoverPhysicalReceiptRegistration, preparePhysicalReceiptDocument } from './physical-receipt-workflow.js';
import { splitPdfPages } from '../services/split-pdf-pages.js';
import { recognizePhysicalApplicationForm } from './physical-form-ocr.js';
import { IS_PHYSICAL_INTAKE_ENABLED, MAX_PHYSICAL_PDF_BYTES } from '../config/physical-intake-policy.js';
import { buildPhysicalPdfUrl, createPhysicalIntakeClient } from './physical-intake-client.js';
import { renderPhysicalIntakes } from './physical-intake-view.js';
import { splitNoteStatus } from './application-queue-filters.js';
import { isValidAcademicTerm } from '../shared/academicTerm.js';
import { openPdfMergerModal } from '../ui/pdfMergerModal.js';
import { showToast } from '../ui/toastManager.js';
import { performPhysicalPermanentDelete } from './permanentDeleteDialog.js';
import { isMissingDocumentsEligible, MISSING_DOCUMENTS_OPEN_ERROR, openMissingDocumentDialog } from './missingDocumentDialog.js';
import './physical-intake.css';

export function buildPhysicalQuery(query) {
    const { reminder, ...rest } = query;
    return {
        ...rest,
        ...splitNoteStatus(query.status),
        ...(reminder === 'due' ? { reminder: 'due' } : {})
    };
}

export function readPhysicalErrorMessage(error) {
    if (error?.status === 401) return 'Oturum sona erdi. Sayfayı yenileyip tekrar giriş yapın.';
    if (error?.code === 'MISSING_DOCUMENTS_OPEN') return MISSING_DOCUMENTS_OPEN_ERROR;
    return error?.message || 'İşlem tamamlanamadı.';
}

function setBusy(context, isBusy) {
    context.isBusy = isBusy;
    context.root.setAttribute('aria-busy', String(isBusy));
    if (isBusy) {
        context.controls = [...context.root.querySelectorAll('button,input,select,textarea')].map(node => ({ node, wasDisabled: node.disabled }));
        context.controls.forEach(({ node }) => { node.disabled = true; });
        return;
    }
    context.controls.forEach(({ node, wasDisabled }) => { if (node.isConnected) node.disabled = wasDisabled; });
    context.controls = [];
}

function showMessage(context, message) {
    context.state.message = message;
    const notice = context.root.querySelector('#physical-receipt-dialog-notice') || context.root.querySelector('#physical-intake-notice');
    if (notice) notice.textContent = message;
}

function render(context) {
    renderPhysicalIntakes(context.root, context.state, context.handlers);
}

/** Stores a queue response and its per-term counts (the Dönem select and summary bar read them). */
function storeQueueResult(context, result) {
    context.state.result = result;
    context.state.termCounts = Array.isArray(result?.term_counts) ? result.term_counts : [];
}

/** Merges a filter change into the query. A missing academic_term means 'all' (the filter omits the default). */
function mergeFilterQuery(current, query) {
    return {
        ...current,
        ...query,
        reminder: query.reminder === 'due' ? 'due' : 'all',
        academic_term: query.academic_term || 'all',
        page: 1
    };
}

function clearSearchTimer(context) {
    if (context.searchTimer !== null) {
        context.root.ownerDocument.defaultView?.clearTimeout?.(context.searchTimer);
        context.searchTimer = null;
    }
}

async function execute(context, work) {
    if (context.isBusy) return;
    setBusy(context, true);
    try { await work(); }
    catch (error) {
        console.error('Physical workspace operation failed.', { errorName: error.name, code: error.code });
        if (error.matches?.length) context.state.duplicateMatches = error.matches;
        if (context.state.view === 'create' && context.state.isMetadataFirst) render(context);
        if (context.state.view === 'queue') {
            context.state.loading = false;
            context.state.error = true;
            context.state.errorStatus = error?.status ?? null;
            render(context);
        }
        showMessage(context, readPhysicalErrorMessage(error));
    } finally { setBusy(context, false); }
}

async function loadQueue(context) {
    clearSearchTimer(context);
    removePhysicalPdfDialog(context);
    if (context.state.previewUrl) { URL.revokeObjectURL(context.state.previewUrl); context.state.previewUrl = null; }
    context.state.preparedPdf = null;
    context.state.loading = true;
    context.state.error = false;
    context.state.errorStatus = null;
    const response = await fetch('/api/staff/physical-access', { credentials: 'same-origin', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error('Fiziksel başvuru erişimi kontrol edilemedi.');
    const access = await response.json();
    if (!access.allowed) {
        context.accessAllowed = false;
        context.state.loading = false;
        context.root.replaceChildren();
        const notice = context.root.ownerDocument.createElement('p');
        notice.textContent = 'Fiziksel başvuru bu oturum için etkin değil. ONLINE seçeneğinden mevcut başvurulara ulaşabilirsiniz.';
        context.root.append(notice);
        return;
    }
    context.accessAllowed = true;
    try { context.state.receiptConfig = await context.api.config(); }
    catch (error) {
        if (error.code !== 'RECEIPTS_SCHEMA_NOT_READY') throw error;
        context.state.receiptConfig = { create_enabled: false };
    }
    const recovered = await recoverPhysicalReceiptRegistration(context);
    if (recovered) context.state.savedIntakeId = recovered.intake.id;
    const requestId = ++context.queueRequestId;
    const result = await context.api.query(buildPhysicalQuery(context.state.query));
    if (requestId !== context.queueRequestId) return;
    storeQueueResult(context, result);
    context.state.recordNotesResult = null;
    context.state.recordNotes.clear();
    context.state.view = 'queue';
    context.state.loading = false;
    context.state.message = recovered ? 'Öğrenci kaydı kurtarıldı. A4 işlemlerine listeden devam edebilirsiniz.' : 'Fiziksel teslimler — son güncellenen kayıtlar önce gösterilir.';
    render(context);
}

/* Canlı arama ve sayfa geçişlerinde girdilerin odağını kaybetmeden kuyruğu yeniler. */
async function queryQueue(context) {
    if (context.isBusy) return;
    if (!context.accessAllowed) {
        await execute(context, () => loadQueue(context));
        return;
    }
    clearSearchTimer(context);
    const requestId = ++context.queueRequestId;
    context.state.loading = true;
    context.state.error = false;
    context.state.errorStatus = null;
    render(context);
    try {
        const result = await context.api.query(buildPhysicalQuery(context.state.query));
        if (requestId !== context.queueRequestId) return;
        storeQueueResult(context, result);
        context.state.recordNotesResult = null;
        context.state.recordNotes.clear();
        context.state.view = 'queue';
    } catch (error) {
        if (requestId !== context.queueRequestId) return;
        console.error('Physical queue query failed.', { errorName: error.name, code: error.code });
        context.state.error = true;
        context.state.errorStatus = error?.status ?? null;
    } finally {
        if (requestId === context.queueRequestId) {
            context.state.loading = false;
            render(context);
        }
    }
}

function scheduleSearch(context, query, debounce) {
    if (context.isBusy) return;
    context.queueRequestId += 1;
    clearSearchTimer(context);
    context.state.query = mergeFilterQuery(context.state.query, query);
    if (!debounce) {
        void queryQueue(context);
        return;
    }
    const view = context.root.ownerDocument.defaultView;
    context.searchTimer = view.setTimeout(() => {
        context.searchTimer = null;
        if (context.state.view === 'queue') void queryQueue(context);
    }, 250);
}

async function loadDetailMissingDocuments(context, id) {
    if (typeof context.api.readMissingDocuments !== 'function') return;
    const intake = context.state.detail?.intake;
    if (!intake || intake.id !== id || !isMissingDocumentsEligible(intake)) return;
    try {
        const summary = await context.api.readMissingDocuments(id);
        if (context.state.view === 'detail' && context.state.detail?.intake?.id === id) {
            context.state.missingDocuments = summary;
            render(context);
        }
    } catch {
        // Missing-documents summary is supplementary on detail load.
    }
}

function missingDocumentsTarget(context, intake) {
    return {
        recordKind: 'physical',
        recordId: intake.id,
        onUpdated: async (updated) => {
            await execute(context, () => openDetail(context, intake.id));
            if (context.state.detail?.intake?.id === intake.id && typeof context.api.readMissingDocuments !== 'function') {
                context.state.missingDocuments = updated;
                render(context);
            }
            if (typeof context.api.query === 'function') {
                try {
                    storeQueueResult(context, await context.api.query(buildPhysicalQuery(context.state.query)));
                } catch {
                    // Keep current detail open even if snapshot refresh fails.
                }
            }
        }
    };
}

async function openDetail(context, id) {
    context.state.isRejecting = false;
    context.state.isEditingMetadata = false;
    context.state.missingDocuments = null;
    if (context.state.detail?.intake.id !== id) {
        removePhysicalPdfDialog(context);
        context.state.receipt = null; context.state.documentCreationId = null;
        context.state.printCreationId = null; context.state.printOperationKey = null;
    }
    context.state.detail = await context.api.detail(id);
    context.state.view = 'detail';
    context.state.message = 'PDF’ler bu öğrenci kaydında saklanır; kaydedildikten sonra yeniden açılabilir.';
    render(context);
    void loadDetailMissingDocuments(context, id);
}

async function openCreate(context) {
    if (context.state.receiptConfig?.create_enabled) context.state.receiptConfig = await context.api.config();
    if (context.state.receiptConfig?.create_enabled) {
        startPhysicalReceiptDraft(context); render(context); return;
    }
    context.state.isMetadataFirst = false;
    openPdfMergerModal({ contextLabel: 'Önce başvuru formunu yükleyin; ardından kalan belgeleri sırayla ekleyin.',
        mergeLabel: 'PDF Oluştur', confirmLabel: 'Öğrenci Bilgilerine Geç',
        successMessage: 'PDF hazır. Öğrenci bilgilerini kontrol edip Kaydet’e basın.',
        onPrepare: files => recognizePhysicalApplicationForm(files),
        onSave: async (bytes, fields) => {
            if (bytes.length > MAX_PHYSICAL_PDF_BYTES) throw new Error('PDF en fazla 50 MB olabilir. Belgeleri küçültüp tekrar oluşturun.');
            if (context.state.previewUrl) URL.revokeObjectURL(context.state.previewUrl);
            context.state.previewUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
            context.state.preparedPdf = bytes;
            context.state.registrationId = crypto.randomUUID();
            context.state.view = 'create';
            context.state.draft = { student_number: '', first_name: fields?.first_name || '', last_name: fields?.last_name || '',
                passport_number: fields?.passport_number || '', application_type: 'initial', linked_application_id: null };
            context.state.message = fields?.warning || 'PDF hazır. OCR bilgilerini kontrol edin; gerekirse düzeltip Kaydet’e basın.';
            render(context);
        }
    });
    context.root.ownerDocument.getElementById('pdf-merger-modal-overlay').dataset.physicalIntakeId='draft';
}

async function createReceipt(context, preview) {
    if (context.state.isMetadataFirst) {
        await createReceiptPdf(context, preview);
        return;
    }
    if (!context.state.preparedPdf) throw new Error('Önce PDF oluşturun.');
    context.state.detail = await context.api.register({ id: context.state.registrationId, receipt: { ...context.state.draft }, bytes: context.state.preparedPdf });
    URL.revokeObjectURL(context.state.previewUrl);
    context.state.previewUrl = null;
    context.state.preparedPdf = null;
    showToast('İşlem başarılı. Başvuru ve PDF kaydedildi.', 'success');
    await loadQueue(context);
    showMessage(context, 'İşlem başarılı. Başvuru ve PDF kaydedildi. Durum: İncelemede.');
}

async function createReceiptPdf(context, preview) {
    let message;
    try {
        let delivered = false;
        const deliver = bytes => {
            if (delivered) return;
            delivered = true;
            const blobUrl = bytes ? URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' })) : null;
            context.state.receiptDelivery = deliverPhysicalReceiptPdf({
                document: context.root.ownerDocument,
                preview,
                intake: context.state.detail.intake,
                receipt: context.state.receipt,
                blobUrl
            });
        };
        const receipt = await saveAndPreparePhysicalReceipt(context, {
            onBytesReady: bytes => deliver(bytes)
        });
        deliver();
        message = context.state.receiptDelivery.hasPreview
            ? 'Öğrenci eklendi. Bilgilendirme PDF’i yan sekmede açıldı.'
            : 'Öğrenci eklendi. İndirme başlatıldı; PDF sekmesi engellendiyse aşağıdaki PDF’i Aç bağlantısını kullanın.';
    } catch (error) {
        preview?.close();
        console.error('Receipt PDF delivery failed.', { errorName: error.name, code: error.code });
        if (!context.state.savedIntakeId) throw error;
        message = `Öğrenci eklendi; bilgilendirme PDF’i tamamlanamadı. Kaydı listeden açıp A4 hazırlayabilirsiniz. ${error.message}`;
    }
    await loadQueue(context);
    showMessage(context, message);
}

async function mutateReceipt(context, options) {
    const detail = await context.api.change(options.intake.id, { action: options.action,
        body: { lock_version: options.intake.lock_version, ...(options.action === 'status' ? { status: options.status, ...(options.status === 'rejected' ? { rejection_reason: options.reason } : {}) } : {}) } });
    if (context.state.view === 'detail') {
        context.state.isRejecting = false;
        context.state.detail = detail;
        context.state.message = 'Kayıt güncellendi.';
        render(context);
        return;
    }
    await loadQueue(context);
}

async function deletePhysicalIntake(context, intake, trigger = null) {
    return performPhysicalPermanentDelete(context, intake, trigger, { render, splitNoteStatus });
}

async function persistPdf(context, capture, bytes) {
    if (context.isBusy) throw new Error('Başka bir işlem devam ediyor. Tamamlanınca tekrar deneyin.');
    if (bytes.byteLength > MAX_PHYSICAL_PDF_BYTES) throw new Error('PDF en fazla 50 MB olabilir. Sayfa sayısını azaltın veya PDF’i küçültün.');
    if (capture.bytes && capture.bytes !== bytes) capture.fileId = crypto.randomUUID();
    capture.bytes = bytes;
    setBusy(context, true);
    try {
        await context.api.savePdf(capture.id, { bytes, fileId: capture.fileId, version: capture.version });
        showMessage(context, 'PDF öğrenci kaydına kaydedildi. Açabilir veya indirebilirsiniz.');
        try { await openDetail(context, capture.id); showMessage(context, 'PDF kaydedildi. Açabilir veya indirebilirsiniz.'); }
        catch (error) { console.error('Saved physical PDF refresh failed.', { errorName: error.name }); }
    } catch (error) {
        if (error.code === 'PDF_RETRY_REQUIRED') capture.fileId = crypto.randomUUID();
        showMessage(context, error.message);
        throw error;
    } finally { setBusy(context, false); }
}

function captureReceipt(context) {
    const intake = context.state.detail.intake;
    return { id: intake.id, version: intake.lock_version, fileId: crypto.randomUUID(),
        label: `${intake.student_number || 'Öğrenci no belirtilmedi'} — ${intake.first_name} ${intake.last_name}` };
}

async function fetchCurrentPdf(intake) {
    if (!intake.current_pdf_id) return [];
    const response = await fetch(buildPhysicalPdfUrl(intake.id, intake.current_pdf_id, 'download'), {
        credentials: 'same-origin', signal: AbortSignal.timeout(60000)
    });
    if (!response.ok) throw new Error('Mevcut PDF alınamadı. Belgeleri eksiksiz birleştirmek için tekrar deneyin.');
    const pdf = await response.blob();
    if (!pdf.size || pdf.size > MAX_PHYSICAL_PDF_BYTES) throw new Error('Mevcut PDF boyutu geçersiz. Kaydı yenileyip tekrar deneyin.');
    const pages = await splitPdfPages(new Uint8Array(await pdf.arrayBuffer()));
    return pages.map(page => new File([page.bytes], page.name, { type: 'application/pdf' }));
}

async function deletePdf(context) {
    const intake = context.state.detail.intake;
    if (!intake.current_pdf_id || !context.root.ownerDocument.defaultView?.confirm('Güncel PDF kayıttan ayrılsın mı? Sürüm geçmişi saklanır.')) return;
    await context.api.deletePdf(intake.id, { fileId: intake.current_pdf_id, version: intake.lock_version });
    await openDetail(context, intake.id);
}

async function preparePdf(context) {
    const capture = captureReceipt(context);
    const initialFiles = await fetchCurrentPdf(context.state.detail.intake);
    openPdfMergerModal({ contextLabel: `${capture.label} · Sayfaları sıralayın veya silin; QR ve dosya seçimiyle yeni belgeler ekleyin.`,
        initialFiles, maxFiles: 300,
        mergeLabel: 'PDF Oluştur', confirmLabel: 'Değişiklikleri Kaydet',
        onSave: bytes => persistPdf(context, capture, bytes) });
    context.root.ownerDocument.getElementById('pdf-merger-modal-overlay').dataset.physicalIntakeId=capture.id;
}


function createHandlers(context) {
    const run = work => execute(context, work);
    return {
        back: () => {
            if (context.isBusy) return;
            if (context.state.view === 'create' && context.state.isMetadataFirst) { context.state.view = 'queue'; render(context); return; }
            if (context.state.view === 'create' && !context.root.ownerDocument.defaultView?.confirm('Henüz kaydedilmemiş PDF ve bilgiler bırakılarak listeye dönülsün mü?')) return;
            run(() => loadQueue(context));
        }, newReceipt: () => run(() => openCreate(context)),
        open: id => run(() => openDetail(context, id)),
        search: query => {
            clearSearchTimer(context);
            context.state.query = mergeFilterQuery(context.state.query, query);
            return queryQueue(context);
        },
        queryChange: (query, debounce) => scheduleSearch(context, query, debounce),
        retry: () => queryQueue(context),
        page: page => {
            clearSearchTimer(context);
            context.state.query = { ...context.state.query, page };
            return queryQueue(context);
        },
        create: () => {
            if (context.isBusy) return;
            const preview = context.state.isMetadataFirst ? reservePhysicalReceiptPreview(context.root.ownerDocument.defaultView) : null;
            run(() => createReceipt(context, preview));
        },
        ...createMetadataHandlers(context,run),
        downloadReceipt: () => run(() => downloadReceiptPdf(context)),
        mutate: (intake, action, status) => run(() => mutateReceipt(context, { intake, action, status })),
        deleteIntake: (intake, trigger) => deletePhysicalIntake(context, intake, trigger),
        openMissingDocuments: (intake, trigger) => {
            if (!intake?.id || !isMissingDocumentsEligible(intake)) return;
            openMissingDocumentDialog(context.root.ownerDocument, { ...missingDocumentsTarget(context, intake), trigger });
        },
        getMissingDocumentsReceiveOptions: (intake) => missingDocumentsTarget(context, intake),
        reject: intake => { context.state.isRejecting = true; context.state.rejectionReason = ''; render(context); },
        cancelReject: () => { context.state.isRejecting = false; render(context); },
        saveRejection: reason => run(() => mutateReceipt(context, { intake: context.state.detail.intake, action: 'status', status: 'rejected', reason })),
        preparePdf: () => run(() => preparePdf(context)), deletePdf: () => run(() => deletePdf(context))
    };
}

/** Mounts the staff physical-intake workspace.
 * @param {HTMLElement} root Workspace mount. @returns {void} Registers workspace navigation and actions.
 */
export function initializePhysicalIntakeManager(root) {
    if (!IS_PHYSICAL_INTAKE_ENABLED) return;
    const context = {
        root,
        api: createPhysicalIntakeClient(),
        isBusy: false,
        confirmingDelete: false,
        controls: [],
        handlers: null,
        queueRequestId: 0,
        searchTimer: null,
        accessAllowed: false,
        state: {
            view: 'queue',
            loading: false,
            error: false,
            errorStatus: null,
            deletingId: null,
            recordNotes: new Map(),
            recordNotesResult: null,
            missingDocuments: null,
            query: { q: '', status: 'all', from_date: '', to_date: '', reminder: 'all', academic_term: 'all', page: 1, page_size: 25 },
            termCounts: [],
            result: null,
            detail: null,
            message: ''
        }
    };
    context.handlers = createHandlers(context);
    root.textContent = 'Fiziksel başvuru erişimi kontrol ediliyor…';
    import('../services/physical-receipt-pdf.js')
        .then(({ preloadPhysicalReceiptAssets }) => preloadPhysicalReceiptAssets())
        .catch(() => {});
    root.ownerDocument.addEventListener('workspace:view-changed', event => {
        if (event.detail?.viewName !== 'physical') {
            removePhysicalPdfDialog(context); closePhysicalReceiptDialog(context.root);
            if (context.state.view === 'create' && context.state.isMetadataFirst) context.state.view = 'queue';
        }
        if (event.detail?.viewName === 'physical') {
            import('../services/physical-receipt-pdf.js')
                .then(({ preloadPhysicalReceiptAssets }) => preloadPhysicalReceiptAssets())
                .catch(() => {});
            if (!context.state.result && context.state.view === 'queue') {
                execute(context, () => loadQueue(context));
            }
        }
    });
}

function removePhysicalPdfDialog(context) {
    const overlay=context.root.ownerDocument.getElementById('pdf-merger-modal-overlay');
    if (overlay?.dataset.physicalIntakeId) overlay.remove();
}

function createMetadataHandlers(context,run) {
    return {
        assignReference: () => run(async () => { await assignPhysicalReference(context); render(context); }),
        editMetadata: () => run(async () => {
            context.state.receiptConfig = await context.api.config();
            context.state.isEditingMetadata = true; context.state.metadataDraft = { ...context.state.detail.intake }; render(context);
        }),
        saveMetadata: draft => run(async () => {
            const intake = context.state.detail.intake;
            const keys = ['first_name','last_name','passport_number','student_number','application_type','application_date'];
            const body = { lock_version: intake.lock_version, ...Object.fromEntries(keys.map(key => [key,draft[key]])) };
            // The Dönem select sends a term only when one is chosen; a record without a term keeps its state.
            if (isValidAcademicTerm(draft.academic_term)) body.academic_term = draft.academic_term;
            await context.api.metadata(intake.id, body);
            await openDetail(context,intake.id);
            // The term may have moved the record between counts, so the queue snapshot is refreshed too.
            try { storeQueueResult(context, await context.api.query(buildPhysicalQuery(context.state.query))); }
            catch { /* The detail stays current; the queue reloads on the next query. */ }
        }),

    };
}

async function downloadReceiptPdf(context) {
    const receipt=await preparePhysicalReceiptDocument(context);
    deliverPhysicalReceiptPdf({ document: context.root.ownerDocument, preview: null,
        intake: context.state.detail.intake, receipt, autoDownload: true });
    showMessage(context,'A4 indirme başlatıldı.');
}
