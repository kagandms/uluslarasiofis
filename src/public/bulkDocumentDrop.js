import { detectDocumentKind } from '../shared/documentKindDetector.js';
import {
    MAX_COMBINED_PDF_PAGES,
    groupDetectedPages,
    groupPagesByAssignedSlot,
    resolveRequirementSlotMatch,
    splitPdfBySlotAssignments
} from './bulkPdfSplit.js';
import { createBulkDocumentPreviewOpener } from './bulkDocumentText.js';
import { createBulkDocumentPreviewDialog } from './bulkDocumentPreviewDialog.js';
import { readBulkDocumentDropMessages } from './i18n/bulk-document-drop-messages.js';

const ACCEPTED_FILE_EXTENSIONS = '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp';
const IMAGE_MEDIA_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp']);
const SUPPORTED_MEDIA_TYPES = Object.freeze(['application/pdf', ...IMAGE_MEDIA_TYPES]);
const IMAGE_EXTENSION_PATTERN = /\.(?:jpe?g|png|webp)$/i;
const SUPPORTED_EXTENSION_PATTERN = /\.(?:pdf|jpe?g|png|webp)$/i;
const DEFAULT_MAX_SLOT_BYTES = 10 * 1024 * 1024;
const SUPPORTED_LOCALES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);

function isImageFile(file) {
    if (IMAGE_MEDIA_TYPES.includes(file?.type)) return true;
    return !file?.type && IMAGE_EXTENSION_PATTERN.test(file?.name || '');
}

function isPdfFile(file) {
    if (file?.type === 'application/pdf') return true;
    return !file?.type && /\.pdf$/i.test(file?.name || '');
}

function isSupportedDocumentFile(file) {
    if (SUPPORTED_MEDIA_TYPES.includes(file?.type)) return true;
    return !file?.type && SUPPORTED_EXTENSION_PATTERN.test(file?.name || '');
}

function resolveLocale(locale, document) {
    const candidate = String(locale || document?.documentElement?.lang || 'tr').trim().toLowerCase();
    return SUPPORTED_LOCALES.includes(candidate) ? candidate : 'tr';
}

function formatTemplate(template, values = {}) {
    return Object.entries(values).reduce(
        (out, [key, value]) => out.replaceAll(`{${key}}`, String(value)),
        String(template || '')
    );
}

function formatFileSize(bytes, locale) {
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString(locale)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function safeReadFileContent(readFileText, file) {
    if (typeof readFileText !== 'function') {
        return { text: '' };
    }
    try {
        const result = await readFileText(file);
        if (typeof result === 'string') {
            return { text: result };
        }
        if (result && typeof result === 'object') {
            const pageTexts = Array.isArray(result.pageTexts)
                ? result.pageTexts.map((entry) => (typeof entry === 'string' ? entry : ''))
                : undefined;
            const joinedText = typeof result.text === 'string'
                ? result.text
                : (pageTexts ? pageTexts.filter(Boolean).join('\n') : '');
            return {
                text: joinedText,
                mrzText: typeof result.mrzText === 'string' ? result.mrzText : '',
                pageCount: typeof result.pageCount === 'number' ? result.pageCount : undefined,
                pageTexts,
                truncated: Boolean(result.truncated),
                readFailed: result.readFailed === true
            };
        }
        return { text: '' };
    } catch {
        // A PDF that could not be read must not look like an empty document, so the caller can explain it.
        return isPdfFile(file) ? { text: '', readFailed: true } : { text: '' };
    }
}

/** True for a readable PDF that yielded no text at all (typically a scanned/image-only PDF). */
function isTextlessPdf(file, content) {
    return isPdfFile(file) && content?.readFailed !== true && !(content?.text || '').trim();
}

function abortThumbnailTasks(items) {
    for (const item of items) {
        item.thumbnailAbortController?.abort();
        item.thumbnailAbortController = null;
    }
}

// Row thumbnails are shown at 72 CSS px; this keeps them sharp on high-density phone screens.
const ROW_THUMBNAIL_WIDTH_PX = 200;
// Slots uploaded at the same time on confirm (each slot's upload is independent).
const BULK_UPLOAD_CONCURRENCY = 3;
// The biometric photo slot may hold up to two dropped image files together, or pages of one combined PDF.
const PHOTO_SLOT_CODE = 'photographs';
const MAX_PHOTO_SLOT_IMAGES = 2;

/**
 * Mounts the standalone bulk drag-and-drop document matcher component into `element`.
 * Nothing is uploaded by the component itself; confirmed assignments are handed off via `onAssign(code, files)`.
 *
 * @param {HTMLElement} element Target container element.
 * @param {object} [options]
 * @param {Array<{ code: string, label: string, maxByteSize?: number, max_byte_size?: number, acceptedMediaTypes?: string[], accepted_media_types?: string[] }>} [options.requirements] Available document slots for this application.
 * @param {(file: File) => Promise<string|{ text: string, mrzText?: string, pageCount?: number, pageTexts?: string[], truncated?: boolean }>} [options.readFileText] Extracts text from a file.
 * @param {(file: File, pageNumbers: number[], callOptions?: object) => Promise<Map<number, string>>} [options.renderThumbnails] Lazily renders small page thumbnails (page 1 for single files).
 * @param {(file: File, options: { document: Document, signal: AbortSignal }) => Promise<object|null>} [options.openPreview] Opens a file for the large on-device view.
 * @param {(code: string, files: File[]) => void|object|Promise<void|object>} [options.onAssign] Callback invoked per assigned code on confirmation; may return `{ uploadedFiles?, skippedFiles?, failedFiles?, errorMessage? }`.
 * @param {string[]} [options.closedCodes] Slots that already hold a document or receive one now; see `setClosedCodes`.
 * @param {string} [options.locale] UI locale (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {{ destroy: () => void, addFiles: (files: FileList|File[]) => Promise<void>, setClosedCodes: (codes: string[]) => void, getItems: () => Array<object> }}
 */
export function mountBulkDocumentDrop(element, {
    requirements = [], readFileText, renderThumbnails, openPreview = createBulkDocumentPreviewOpener(), onAssign, closedCodes = [], locale
} = {}) {
    if (!element || typeof element.append !== 'function') {
        throw new TypeError('element must be a DOM element');
    }

    const doc = element.ownerDocument;
    const activeLocale = resolveLocale(locale, doc);
    const messages = readBulkDocumentDropMessages(activeLocale);
    const normalizedRequirements = (Array.isArray(requirements) ? requirements : [])
        .filter((req) => req && typeof req.code === 'string' && req.code.trim())
        .map((req) => ({
            code: req.code,
            label: typeof req.label === 'string' && req.label.trim() ? req.label : req.code,
            maxByteSize: Number.isSafeInteger(req.maxByteSize)
                ? req.maxByteSize
                : (Number.isSafeInteger(req.max_byte_size) ? req.max_byte_size : null),
            acceptedMediaTypes: Array.isArray(req.acceptedMediaTypes)
                ? req.acceptedMediaTypes
                : (Array.isArray(req.accepted_media_types) ? req.accepted_media_types : null)
        }));
    const requirementCodes = new Set(normalizedRequirements.map((req) => req.code));
    const requirementByCode = new Map(normalizedRequirements.map((req) => [req.code, req]));
    let closed = new Set(closedCodes);
    const slotLabelsByCode = new Map(normalizedRequirements.map((req) => [req.code, req.label]));

    const instanceId = `bulk-drop-${Math.random().toString(36).slice(2, 8)}`;
    const state = {
        items: [],
        nextItemNumber: 1,
        isProcessing: false,
        isConfirming: false,
        statusText: '',
        statusSuccess: false,
        errorText: '',
        destroyed: false
    };
    // Thumbnails are produced one after another so many large files never decode at the same time.
    let thumbnailQueue = Promise.resolve();

    const root = doc.createElement('section');
    root.className = 'bulk-drop';
    root.dataset.bulkDocumentDrop = 'true';
    root.lang = activeLocale;
    root.dir = activeLocale === 'ar' ? 'rtl' : 'ltr';
    root.setAttribute('aria-label', messages.regionLabel);

    const dropZone = doc.createElement('div');
    dropZone.className = 'bulk-drop-zone';
    dropZone.dataset.dropZone = 'true';

    const title = doc.createElement('h3');
    title.className = 'bulk-drop-title';
    title.id = `${instanceId}-title`;
    title.textContent = messages.dropZoneTitle;

    const hint = doc.createElement('p');
    hint.className = 'bulk-drop-hint';
    hint.id = `${instanceId}-hint`;
    hint.textContent = messages.dropZoneHint;

    const fileInput = doc.createElement('input');
    fileInput.type = 'file';
    fileInput.multiple = true;
    fileInput.accept = ACCEPTED_FILE_EXTENSIONS;
    fileInput.className = 'bulk-drop-file-input';
    fileInput.id = `${instanceId}-input`;
    fileInput.setAttribute('aria-labelledby', `${instanceId}-title`);
    fileInput.setAttribute('aria-describedby', `${instanceId}-hint`);

    const pickButton = doc.createElement('button');
    pickButton.type = 'button';
    pickButton.className = 'bulk-drop-button bulk-drop-button-secondary';
    pickButton.dataset.action = 'pick-files';
    pickButton.textContent = messages.pickFilesAction;

    dropZone.append(title, hint, fileInput, pickButton);

    const statusNode = doc.createElement('p');
    statusNode.className = 'bulk-drop-status';
    statusNode.setAttribute('role', 'status');
    statusNode.setAttribute('aria-live', 'polite');
    statusNode.hidden = true;

    const errorNode = doc.createElement('p');
    errorNode.className = 'bulk-drop-error';
    errorNode.setAttribute('role', 'alert');
    errorNode.hidden = true;

    const groupsContainer = doc.createElement('div');
    groupsContainer.className = 'bulk-drop-groups';

    const actionsBar = doc.createElement('div');
    actionsBar.className = 'bulk-drop-actions';
    actionsBar.hidden = true;

    const clearButton = doc.createElement('button');
    clearButton.type = 'button';
    clearButton.className = 'bulk-drop-button bulk-drop-button-ghost';
    clearButton.dataset.action = 'clear-all';
    clearButton.textContent = messages.clearAllAction;

    const confirmButton = doc.createElement('button');
    confirmButton.type = 'button';
    confirmButton.className = 'bulk-drop-button bulk-drop-button-primary';
    confirmButton.dataset.action = 'confirm-assignments';

    actionsBar.append(clearButton, confirmButton);
    // Shows both ways to upload above the drop area (owner-approved wording, 2026-12-10).
    const twoWays = doc.createElement('div');
    twoWays.className = 'bulk-drop-two-ways';
    twoWays.dataset.bulkTwoWays = 'true';
    const twoWaysTitle = doc.createElement('p');
    twoWaysTitle.className = 'bulk-drop-two-ways-title';
    twoWaysTitle.textContent = messages.twoWaysTitle;
    const twoWaysList = doc.createElement('ol');
    twoWaysList.className = 'bulk-drop-two-ways-list';
    for (const [label, text] of [
        [messages.twoWaysAllAtOnceLabel, messages.twoWaysAllAtOnceText],
        [messages.twoWaysOneByOneLabel, messages.twoWaysOneByOneText]
    ]) {
        const item = doc.createElement('li');
        const strong = doc.createElement('strong');
        strong.textContent = label;
        item.append(strong, ` ${text}`);
        twoWaysList.append(item);
    }
    twoWays.append(twoWaysTitle, twoWaysList);

    const previewDialog = createBulkDocumentPreviewDialog({
        document: doc,
        idPrefix: instanceId,
        messages,
        openPreview,
        readTarget(itemId) {
            const item = state.items.find((entry) => entry.id === itemId);
            if (!item) return null;
            return {
                file: item.file,
                pageNumbers: item.kind === 'combined-pdf' ? item.pages.map((page) => page.pageNumber) : null
            };
        },
        fillSelect(select, itemId, pageNumber) {
            const item = state.items.find((entry) => entry.id === itemId);
            const page = item.kind === 'combined-pdf'
                ? item.pages.find((entry) => entry.pageNumber === pageNumber)
                : null;
            select.replaceChildren();
            select.disabled = state.isConfirming;
            appendRequirementOptions(
                select,
                page ? messages.skipPageOption : messages.unmatchedOption,
                (page || item).assignedCode,
                item.id
            );
        },
        onTypeChange(itemId, pageNumber, code) {
            const item = state.items.find((entry) => entry.id === itemId);
            const target = item?.kind === 'combined-pdf'
                ? item.pages.find((entry) => entry.pageNumber === pageNumber)
                : item;
            if (target) assignType(item, target, code);
        },
        onClosed(itemId, pageNumber) {
            // The list may have been redrawn while the large view was open, so the button is looked up again.
            const opener = groupsContainer.querySelector(`[data-action="preview-file"][data-file-id="${itemId}"][data-page-number="${pageNumber}"]`)
                || groupsContainer.querySelector(`[data-action="preview-file"][data-file-id="${itemId}"]`);
            (opener || pickButton).focus({ preventScroll: Boolean(opener) });
        }
    });

    root.append(twoWays, dropZone, statusNode, errorNode, groupsContainer, actionsBar, previewDialog.element);
    element.replaceChildren(root);

    function readPhotoHolders(excludeId) {
        let imageCount = 0;
        let hasNonImageHolder = false;
        for (const entry of state.items) {
            if (entry.id === excludeId) continue;
            if (entry.kind === 'combined-pdf') {
                if (entry.pages.some((page) => page.assignedCode === PHOTO_SLOT_CODE)) {
                    hasNonImageHolder = true;
                }
            } else if (entry.assignedCode === PHOTO_SLOT_CODE) {
                if (isImageFile(entry.file)) imageCount += 1;
                else hasNonImageHolder = true;
            }
        }
        return { imageCount, hasNonImageHolder };
    }

    // One slot belongs to one dropped file: a second file in the same slot replaced the first on upload
    // (owner review 2026-12-09). Pages of one combined PDF may still share their own slot.
    // The photo slot may hold at most 2 dropped images together, or pages of one combined PDF;
    // a non-image file is offered the photo slot only when nothing else holds it.
    function readSlotsTakenByOthers(ownerId) {
        const owner = state.items.find((entry) => entry.id === ownerId) || null;
        const ownerIsSingleImage = Boolean(owner && owner.kind === 'file' && isImageFile(owner.file));
        // An uploaded document is only replaced in its own box (owner report 2026-12-28).
        const taken = new Set(closed);
        for (const other of state.items) {
            if (other.id === ownerId) continue;
            if (other.kind === 'combined-pdf') {
                for (const page of other.pages) {
                    if (page.assignedCode && page.assignedCode !== PHOTO_SLOT_CODE) taken.add(page.assignedCode);
                }
            } else if (other.assignedCode && other.assignedCode !== PHOTO_SLOT_CODE) {
                taken.add(other.assignedCode);
            }
        }
        const { imageCount, hasNonImageHolder } = readPhotoHolders(ownerId);
        const photoSlotTaken = ownerIsSingleImage
            ? (hasNonImageHolder || imageCount >= MAX_PHOTO_SLOT_IMAGES)
            : (hasNonImageHolder || imageCount > 0);
        if (photoSlotTaken) taken.add(PHOTO_SLOT_CODE);
        return taken;
    }

    function appendRequirementOptions(select, emptyLabel, selectedValue, ownerId = null) {
        const emptyOption = doc.createElement('option');
        emptyOption.value = '';
        emptyOption.textContent = emptyLabel;
        select.append(emptyOption);

        const takenByOthers = ownerId ? readSlotsTakenByOthers(ownerId) : new Set();
        for (const req of normalizedRequirements) {
            if (takenByOthers.has(req.code) && req.code !== selectedValue) continue;
            const option = doc.createElement('option');
            option.value = req.code;
            option.textContent = req.label;
            select.append(option);
        }
        select.value = selectedValue || '';
    }

    // Earlier files keep their slot; a later file suggested for a taken slot is left for the student to choose.
    // The photo slot is never suggested, so whatever is in it was chosen by the student and stays.
    function releaseDuplicateSuggestions() {
        const claimed = new Set();
        for (const item of state.items) {
            const own = new Set();
            for (const target of item.kind === 'combined-pdf' ? item.pages : [item]) {
                if (!target.assignedCode || target.assignedCode === PHOTO_SLOT_CODE) continue;
                if (claimed.has(target.assignedCode)) target.assignedCode = '';
                else own.add(target.assignedCode);
            }
            own.forEach((code) => claimed.add(code));
        }
    }

    // Takes closed slots off the files and remembers them, so they come back when the slot opens again: after a delete
    // or a failed upload. A file that is being sent right now keeps its slot until its result is known.
    function applyClosedCodes() {
        if (state.isConfirming) return;
        for (const item of state.items) {
            for (const target of item.kind === 'combined-pdf' ? item.pages : [item]) {
                if (closed.has(target.assignedCode)) {
                    target.closedCode = target.assignedCode;
                    target.assignedCode = '';
                } else if (target.closedCode && !closed.has(target.closedCode)) {
                    if (!target.assignedCode && !readSlotsTakenByOthers(item.id).has(target.closedCode)) target.assignedCode = target.closedCode;
                    target.closedCode = '';
                }
            }
        }
    }

    function createAlreadyUploadedNote(target) {
        const note = doc.createElement('span');
        note.className = 'bulk-drop-already-uploaded';
        note.dataset.alreadyUploaded = target.closedCode;
        note.textContent = formatTemplate(messages.alreadyUploadedNote, { label: slotLabelsByCode.get(target.closedCode) || target.closedCode });
        return note;
    }

    function readFocusSelector() {
        const active = doc.activeElement;
        if (!active || !groupsContainer.contains(active)) return null;
        const attributes = ['data-bulk-select', 'data-page-select', 'data-assign-all-select', 'data-action', 'data-file-id', 'data-page-number'];
        return attributes.filter((name) => active.hasAttribute(name)).map((name) => `[${name}="${active.getAttribute(name)}"]`).join('') || null;
    }

    function setClosedCodes(codes) {
        const next = new Set(codes);
        if (state.destroyed || (next.size === closed.size && [...next].every((code) => closed.has(code)))) return;
        closed = next;
        if (state.isConfirming || state.items.length === 0) return;
        applyClosedCodes();
        if (!state.isProcessing && !state.statusSuccess) updateSummaryStatus();
        render({ preserveFocusSelector: readFocusSelector() });
    }

    function createRemoveButton(item) {
        const removeBtn = doc.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'bulk-drop-button bulk-drop-button-ghost';
        removeBtn.dataset.action = 'remove-file';
        removeBtn.dataset.fileId = item.id;
        removeBtn.disabled = state.isConfirming;
        removeBtn.setAttribute('aria-label', formatTemplate(messages.removeFileAria, { file: item.file?.name || '' }));
        removeBtn.textContent = messages.removeFileAction;
        return removeBtn;
    }

    function createThumbnailElement(item, page) {
        if (page.thumbnailUrl) {
            const img = doc.createElement('img');
            img.className = 'bulk-drop-page-thumb';
            img.src = page.thumbnailUrl;
            img.alt = formatTemplate(messages.pageThumbnailAlt, {
                file: item.file?.name || 'PDF',
                page: page.pageNumber
            });
            img.width = 120;
            img.loading = 'lazy';
            return img;
        }
        const placeholder = doc.createElement('span');
        placeholder.className = 'bulk-drop-page-thumb-placeholder';
        placeholder.setAttribute('aria-hidden', 'true');
        const text = doc.createElement('span');
        text.textContent = item.kind === 'combined-pdf'
            ? String(page.pageNumber)
            : (isPdfFile(item.file) ? 'PDF' : item.file.name.split('.').pop().toUpperCase());
        placeholder.append(text);
        return placeholder;
    }

    // `page` is a combined PDF page, or the file row itself, whose thumbnail shows its first page.
    function createPreviewButton(item, page) {
        const pageNumber = page.pageNumber || 1;
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'bulk-drop-preview-button';
        button.dataset.action = 'preview-file';
        button.dataset.fileId = item.id;
        button.dataset.pageNumber = String(pageNumber);
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-label', formatTemplate(
            item.kind === 'combined-pdf' ? messages.previewPageAria : messages.previewFileAria,
            { file: item.file?.name || '', page: pageNumber }
        ));
        const thumb = doc.createElement('span');
        thumb.className = 'bulk-drop-preview-thumb';
        thumb.append(createThumbnailElement(item, { thumbnailUrl: page.thumbnailUrl, pageNumber }));
        const caption = doc.createElement('span');
        caption.className = 'bulk-drop-preview-caption';
        caption.textContent = messages.previewAction;
        button.append(thumb, caption);
        return button;
    }

    function createItemRow(item) {
        const li = doc.createElement('li');
        li.className = 'bulk-drop-item';
        li.dataset.fileId = item.id;

        const meta = doc.createElement('div');
        meta.className = 'bulk-drop-file-meta';

        const name = doc.createElement('span');
        name.className = 'bulk-drop-file-name';
        name.textContent = item.file?.name || 'file';

        const details = doc.createElement('div');
        details.className = 'bulk-drop-file-details';
        const sizeText = formatFileSize(item.file?.size, activeLocale);
        if (sizeText) {
            const sizeSpan = doc.createElement('span');
            sizeSpan.textContent = sizeText;
            details.append(sizeSpan);
        }
        if (item.suggestedCode && item.assignedCode === item.suggestedCode) {
            const badge = doc.createElement('span');
            badge.className = 'bulk-drop-badge';
            badge.textContent = messages.suggestedBadge;
            details.append(badge);
        }
        meta.append(name, details);
        if (item.scannedPdfHint === true && item.assignedCode === '') {
            const hint = doc.createElement('span');
            hint.className = 'bulk-drop-scanned-hint';
            hint.dataset.scannedPdfHint = 'true';
            hint.textContent = item.splitSource && item.splitSource.pages.length >= 2
                ? messages.scannedMultiPagePdfHint
                : messages.scannedPdfHint;
            meta.append(hint);
        }

        const selectWrap = doc.createElement('div');
        selectWrap.className = 'bulk-drop-select-wrap';
        const selectId = `${instanceId}-select-${item.id}`;
        const requiredNote = item.closedCode ? createAlreadyUploadedNote(item) : doc.createElement('span');
        requiredNote.id = `${selectId}-required`;
        if (!item.closedCode) {
            requiredNote.className = 'bulk-drop-required-note';
            requiredNote.textContent = messages.selectRequiredLabel;
        }
        const label = doc.createElement('label');
        label.className = 'bulk-drop-select-label';
        label.htmlFor = selectId;
        label.textContent = formatTemplate(messages.requirementSelectLabel, { file: item.file?.name || '' });

        const select = doc.createElement('select');
        select.className = 'bulk-drop-select';
        select.id = selectId;
        select.dataset.bulkSelect = 'true';
        select.dataset.fileId = item.id;
        select.disabled = state.isConfirming;
        appendRequirementOptions(select, messages.unmatchedOption, item.assignedCode, item.id);
        selectWrap.append(label, select);
        if (item.assignedCode === '') {
            select.setAttribute('aria-describedby', requiredNote.id);
            selectWrap.prepend(requiredNote);
        }
        li.append(createPreviewButton(item, item));

        if (item.splitSource) {
            const splitBtn = doc.createElement('button');
            splitBtn.type = 'button';
            splitBtn.className = 'bulk-drop-button bulk-drop-button-ghost';
            splitBtn.dataset.action = 'split-pages';
            splitBtn.dataset.fileId = item.id;
            splitBtn.disabled = state.isConfirming;
            splitBtn.textContent = formatTemplate(messages.splitPagesAction, { pages: item.splitSource.pages.length });
            li.append(meta, selectWrap, splitBtn, createRemoveButton(item));
        } else {
            li.append(meta, selectWrap, createRemoveButton(item));
        }
        return li;
    }

    function createCombinedItemRow(item) {
        const li = doc.createElement('li');
        li.className = 'bulk-drop-item bulk-drop-item-combined';
        li.dataset.fileId = item.id;
        li.dataset.combinedPdf = 'true';

        const header = doc.createElement('div');
        header.className = 'bulk-drop-combined-header';

        const meta = doc.createElement('div');
        meta.className = 'bulk-drop-file-meta';

        const combinedTitle = doc.createElement('span');
        combinedTitle.className = 'bulk-drop-combined-title';
        combinedTitle.textContent = formatTemplate(messages.combinedPdfTitle, {
            count: item.totalPageCount || item.pages.length
        });

        const fileName = doc.createElement('span');
        fileName.className = 'bulk-drop-file-name';
        fileName.textContent = item.file?.name || 'combined.pdf';

        const details = doc.createElement('div');
        details.className = 'bulk-drop-file-details';
        const sizeText = formatFileSize(item.file?.size, activeLocale);
        if (sizeText) {
            const sizeSpan = doc.createElement('span');
            sizeSpan.textContent = sizeText;
            details.append(sizeSpan);
        }
        const assignedPagesCount = item.pages.filter((page) => page.assignedCode !== '').length;
        const summarySpan = doc.createElement('span');
        summarySpan.className = 'bulk-drop-combined-summary';
        summarySpan.textContent = formatTemplate(messages.combinedPagesAssignedSummary, {
            assigned: assignedPagesCount,
            total: item.pages.length
        });
        details.append(summarySpan);
        meta.append(combinedTitle, fileName, details);
        if (item.scannedPdfHint === true && assignedPagesCount === 0) {
            const hint = doc.createElement('span');
            hint.className = 'bulk-drop-scanned-hint';
            hint.dataset.scannedPdfHint = 'true';
            hint.textContent = messages.combinedScannedPdfHint;
            meta.append(hint);
        }

        const pagesBodyId = `${instanceId}-pages-${item.id}`;
        const controls = doc.createElement('div');
        controls.className = 'bulk-drop-combined-controls';

        const toggleBtn = doc.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'bulk-drop-button bulk-drop-button-secondary';
        toggleBtn.dataset.action = 'toggle-combined';
        toggleBtn.dataset.fileId = item.id;
        toggleBtn.setAttribute('aria-expanded', item.expanded ? 'true' : 'false');
        toggleBtn.setAttribute('aria-controls', pagesBodyId);
        toggleBtn.textContent = item.expanded ? messages.collapsePagesAction : messages.expandPagesAction;

        controls.append(toggleBtn, createRemoveButton(item));
        header.append(meta, controls);
        li.append(header);

        if (item.truncated) {
            const warning = doc.createElement('p');
            warning.className = 'bulk-drop-combined-warning';
            warning.setAttribute('role', 'status');
            warning.textContent = formatTemplate(messages.pdfPageLimitWarning, {
                file: item.file?.name || 'PDF',
                total: item.totalPageCount,
                limit: item.analyzedPageCount
            });
            li.append(warning);
        }

        const body = doc.createElement('div');
        body.className = 'bulk-drop-combined-body';
        body.id = pagesBodyId;
        body.hidden = !item.expanded;

        const toolbar = doc.createElement('div');
        toolbar.className = 'bulk-drop-combined-toolbar';
        const assignAllId = `${instanceId}-assign-all-${item.id}`;
        const assignAllLabel = doc.createElement('label');
        assignAllLabel.className = 'bulk-drop-combined-toolbar-label';
        assignAllLabel.htmlFor = assignAllId;
        assignAllLabel.textContent = messages.assignAllPagesLabel;

        const assignedCodes = new Set(item.pages.map((page) => page.assignedCode));
        const uniformCode = assignedCodes.size === 1 ? item.pages[0]?.assignedCode || '' : '';

        const assignAllSelect = doc.createElement('select');
        assignAllSelect.className = 'bulk-drop-select bulk-drop-assign-all-select';
        assignAllSelect.id = assignAllId;
        assignAllSelect.dataset.assignAllSelect = 'true';
        assignAllSelect.dataset.fileId = item.id;
        assignAllSelect.disabled = state.isConfirming;
        appendRequirementOptions(assignAllSelect, messages.assignAllPagesOption, uniformCode, item.id);
        toolbar.append(assignAllLabel, assignAllSelect);

        const pageList = doc.createElement('ul');
        pageList.className = 'bulk-drop-page-list';

        for (const page of item.pages) {
            const pageLi = doc.createElement('li');
            pageLi.className = 'bulk-drop-page-card';
            pageLi.dataset.pageNumber = String(page.pageNumber);

            const thumbWrap = doc.createElement('div');
            thumbWrap.className = 'bulk-drop-page-thumb-wrap';
            thumbWrap.append(createPreviewButton(item, page));

            const pageBody = doc.createElement('div');
            pageBody.className = 'bulk-drop-page-body';

            const pageHeader = doc.createElement('div');
            pageHeader.className = 'bulk-drop-page-header';
            const pageNumSpan = doc.createElement('span');
            pageNumSpan.className = 'bulk-drop-page-number';
            pageNumSpan.textContent = formatTemplate(messages.pageNumberLabel, { page: page.pageNumber });
            pageHeader.append(pageNumSpan);

            if (page.assignedCode && page.assignedCode === page.defaultCode) {
                const badge = doc.createElement('span');
                badge.className = page.isForwardFilled
                    ? 'bulk-drop-badge bulk-drop-badge-continued'
                    : 'bulk-drop-badge';
                badge.textContent = page.isForwardFilled ? messages.continuedBadge : messages.suggestedBadge;
                pageHeader.append(badge);
            }

            const selectWrap = doc.createElement('div');
            selectWrap.className = 'bulk-drop-select-wrap';
            const pageSelectId = `${instanceId}-page-${item.id}-${page.pageNumber}`;
            const pageLabel = doc.createElement('label');
            pageLabel.className = 'bulk-drop-select-label';
            pageLabel.htmlFor = pageSelectId;
            pageLabel.textContent = formatTemplate(messages.pageSelectLabel, {
                file: item.file?.name || 'PDF',
                page: page.pageNumber
            });

            const pageSelect = doc.createElement('select');
            pageSelect.className = 'bulk-drop-select bulk-drop-page-select';
            pageSelect.id = pageSelectId;
            pageSelect.dataset.pageSelect = 'true';
            pageSelect.dataset.fileId = item.id;
            pageSelect.dataset.pageNumber = String(page.pageNumber);
            pageSelect.disabled = state.isConfirming;
            appendRequirementOptions(pageSelect, messages.skipPageOption, page.assignedCode, item.id);
            selectWrap.append(pageLabel, pageSelect);
            if (page.closedCode && !page.assignedCode) {
                const note = createAlreadyUploadedNote(page);
                note.id = `${pageSelectId}-closed`;
                pageSelect.setAttribute('aria-describedby', note.id);
                selectWrap.prepend(note);
            }

            pageBody.append(pageHeader, selectWrap);
            pageLi.append(thumbWrap, pageBody);
            pageList.append(pageLi);
        }

        body.append(toolbar, pageList);
        li.append(body);
        return li;
    }

    function createGroupSection(groupKey, headingText, items) {
        const section = doc.createElement('section');
        section.className = groupKey === 'unmatched'
            ? 'bulk-drop-group bulk-drop-group-unmatched'
            : (groupKey === 'combined' ? 'bulk-drop-group bulk-drop-group-combined' : 'bulk-drop-group');
        section.dataset.group = groupKey;
        const heading = doc.createElement('h4');
        heading.className = 'bulk-drop-group-heading';
        heading.textContent = headingText;
        const list = doc.createElement('ul');
        list.className = 'bulk-drop-list';
        items.forEach((item) => {
            list.append(item.kind === 'combined-pdf' ? createCombinedItemRow(item) : createItemRow(item));
        });
        section.append(heading);
        if (groupKey === 'unmatched') {
            const warning = doc.createElement('p');
            warning.className = 'bulk-drop-group-warning';
            warning.textContent = messages.unmatchedGroupWarning;
            section.append(warning);
        }
        section.append(list);
        return section;
    }

    function countPendingConfirmTargets() {
        const singleCount = state.items.filter((item) => item.kind === 'file' && item.assignedCode !== '').length;
        let combinedSlotCount = 0;
        for (const item of state.items) {
            if (item.kind !== 'combined-pdf') continue;
            combinedSlotCount += groupPagesByAssignedSlot(item.pages).length;
        }
        return singleCount + combinedSlotCount;
    }

    function render({ preserveFocusSelector = null } = {}) {
        if (state.destroyed) return;

        statusNode.hidden = !state.statusText;
        statusNode.textContent = state.statusText;
        statusNode.classList.toggle('is-success', state.statusSuccess);

        errorNode.hidden = !state.errorText;
        errorNode.textContent = state.errorText;

        const combinedItems = state.items.filter((item) => item.kind === 'combined-pdf');
        const singleItems = state.items.filter((item) => item.kind === 'file');
        const matchedItems = singleItems.filter((item) => item.assignedCode !== '');
        const unmatchedItems = singleItems.filter((item) => item.assignedCode === '');

        // Files that still need a decision come first.
        const groupElements = [];
        if (unmatchedItems.length > 0) {
            groupElements.push(createGroupSection('unmatched', messages.unmatchedGroupHeading, unmatchedItems));
        }
        if (combinedItems.length > 0) {
            groupElements.push(createGroupSection('combined', messages.combinedGroupHeading, combinedItems));
        }
        if (matchedItems.length > 0) {
            groupElements.push(createGroupSection('matched', messages.matchedGroupHeading, matchedItems));
        }
        groupsContainer.replaceChildren(...groupElements);

        const pendingConfirmCount = countPendingConfirmTargets();
        actionsBar.hidden = state.items.length === 0;
        clearButton.disabled = state.isConfirming || state.isProcessing || state.items.length === 0;
        confirmButton.disabled = state.isConfirming || state.isProcessing || pendingConfirmCount === 0;
        confirmButton.textContent = pendingConfirmCount > 0
            ? formatTemplate(messages.confirmAction, { count: pendingConfirmCount })
            : messages.confirmEmptyAction;

        pickButton.disabled = state.isConfirming;
        fileInput.disabled = state.isConfirming;

        if (preserveFocusSelector) {
            const target = groupsContainer.querySelector(preserveFocusSelector);
            target?.focus?.({ preventScroll: true });
        }
        previewDialog.sync();
    }

    function updateSummaryStatus() {
        if (state.items.length === 0) {
            state.statusText = '';
            state.statusSuccess = false;
            return;
        }
        const singleItems = state.items.filter((item) => item.kind === 'file');
        const combinedItems = state.items.filter((item) => item.kind === 'combined-pdf');
        const matchedCount = singleItems.filter((item) => item.assignedCode !== '').length;
        const unmatchedCount = singleItems.length - matchedCount;
        if (combinedItems.length === 0) {
            state.statusText = formatTemplate(messages.resultsSummary, {
                matched: matchedCount,
                unmatched: unmatchedCount
            });
        } else {
            const assignedPages = combinedItems.reduce(
                (sum, item) => sum + item.pages.filter((page) => page.assignedCode !== '').length,
                0
            );
            state.statusText = formatTemplate(messages.resultsSummaryWithCombined, {
                matched: matchedCount,
                unmatched: unmatchedCount,
                combined: combinedItems.length,
                assignedPages
            });
        }
        state.statusSuccess = false;
    }

    function scheduleThumbnails(item) {
        if (typeof renderThumbnails !== 'function' || state.destroyed || item.thumbnailStatus !== 'idle') {
            return;
        }
        const isCombined = item.kind === 'combined-pdf';
        if (isCombined && !item.expanded) return;
        // A single file keeps its first-page thumbnail on the item itself.
        const readThumbnailTarget = (pageNumber) => (isCombined
            ? item.pages.find((entry) => entry.pageNumber === pageNumber)
            : item);
        const missingPageNumbers = isCombined
            ? item.pages.filter((page) => !page.thumbnailUrl).map((page) => page.pageNumber)
            : [1];
        if (missingPageNumbers.length === 0) {
            item.thumbnailStatus = 'done';
            return;
        }

        item.thumbnailStatus = 'loading';
        const abortController = new AbortController();
        item.thumbnailAbortController = abortController;

        thumbnailQueue = thumbnailQueue
            .then(() => {
                if (abortController.signal.aborted) return undefined;
                return renderThumbnails(item.file, missingPageNumbers, {
                    document: doc,
                    signal: abortController.signal,
                    ...(isCombined ? {} : { width: ROW_THUMBNAIL_WIDTH_PX }),
                    onThumbnail: (pageNumber, dataUrl) => {
                        if (state.destroyed || abortController.signal.aborted || !dataUrl) return;
                        const target = readThumbnailTarget(pageNumber);
                        if (!target) return;
                        target.thumbnailUrl = dataUrl;
                        groupsContainer.querySelector(
                            `[data-action="preview-file"][data-file-id="${item.id}"][data-page-number="${pageNumber}"] .bulk-drop-preview-thumb`
                        )?.replaceChildren(createThumbnailElement(item, { thumbnailUrl: dataUrl, pageNumber }));
                    }
                });
            })
            .catch(() => {
                // Keep the placeholders if thumbnail rendering fails.
            })
            .finally(() => {
                // A split file starts a new task of its own, so an older task must not touch its status.
                if (item.thumbnailAbortController !== abortController) return;
                item.thumbnailAbortController = null;
                item.thumbnailStatus = 'done';
            });
    }

    async function addFiles(fileList) {
        const allFiles = Array.from(fileList || []).filter(Boolean);
        // Drag-and-drop bypasses the picker's accept list, so unsupported files (e.g. .md, .docx) are filtered here.
        const files = allFiles.filter(isSupportedDocumentFile);
        const rejected = allFiles.filter((file) => !isSupportedDocumentFile(file));
        if (state.destroyed) return;
        if (files.length === 0) {
            if (rejected.length > 0) {
                state.errorText = formatTemplate(messages.unsupportedFiles, { names: rejected.map((file) => file.name).join(', ') });
                render();
            }
            return;
        }

        const errorMessages = [];
        if (rejected.length > 0) {
            errorMessages.push(formatTemplate(messages.unsupportedFiles, { names: rejected.map((file) => file.name).join(', ') }));
        }
        state.errorText = errorMessages.join(' ');
        state.statusSuccess = false;
        state.isProcessing = true;
        state.statusText = formatTemplate(messages.processingStatus, { count: files.length });
        render();

        const analyzed = [];
        for (const file of files) {
            if (state.destroyed) return;
            const content = await safeReadFileContent(readFileText, file);
            if (state.destroyed) return;
            if (content.readFailed) {
                errorMessages.push(formatTemplate(messages.pdfReadFailedWarning, { file: file.name || 'PDF' }));
            }

            if (Array.isArray(content.pageTexts) && content.pageTexts.length > 1) {
                const perPageDetections = content.pageTexts.map((pageText) => detectDocumentKind({
                    text: pageText,
                    fileName: '',
                    pageCount: 1
                }));
                const grouped = groupDetectedPages(perPageDetections, { requirementCodes });
                const totalPageCount = typeof content.pageCount === 'number'
                    ? content.pageCount
                    : content.pageTexts.length;
                const isTruncated = Boolean(content.truncated) || totalPageCount > MAX_COMBINED_PDF_PAGES;

                if (grouped.isCombined) {
                    analyzed.push({
                        id: `item-${state.nextItemNumber++}`,
                        kind: 'combined-pdf',
                        file,
                        totalPageCount,
                        analyzedPageCount: grouped.pages.length,
                        truncated: isTruncated,
                        expanded: true,
                        pages: grouped.pages.map((page) => ({ ...page, thumbnailUrl: '' })),
                        thumbnailStatus: 'idle',
                        thumbnailAbortController: null,
                        scannedPdfHint: isTextlessPdf(file, content)
                    });
                    continue;
                }

                if (isTruncated) {
                    errorMessages.push(formatTemplate(messages.pdfPageLimitWarning, {
                        file: file.name || 'PDF',
                        total: totalPageCount,
                        limit: content.pageTexts.length
                    }));
                }
                analyzed.push({
                    id: `item-${state.nextItemNumber++}`,
                    kind: 'file',
                    file,
                    suggestedCode: grouped.singleSlot,
                    assignedCode: grouped.singleSlot || '',
                    confidence: grouped.singleConfidence,
                    // Kept so the student can still split a multi-page PDF that is shown as one file.
                    splitSource: grouped.splittable ? {
                        totalPageCount,
                        truncated: isTruncated,
                        pages: grouped.pages
                    } : null,
                    thumbnailUrl: '',
                    thumbnailStatus: 'idle',
                    thumbnailAbortController: null,
                    scannedPdfHint: !grouped.singleSlot && isTextlessPdf(file, content)
                });
                continue;
            }

            const detection = detectDocumentKind({
                text: content.text,
                fileName: file.name || '',
                mrzText: content.mrzText,
                pageCount: content.pageCount
            });
            // An unrecognised image stays without a type: it may be a photographed document (owner decision 2026-12-22).
            const suggestedCode = resolveRequirementSlotMatch(detection, requirementCodes);
            analyzed.push({
                id: `item-${state.nextItemNumber++}`,
                kind: 'file',
                file,
                suggestedCode,
                assignedCode: suggestedCode || '',
                confidence: detection.confidence,
                thumbnailUrl: '',
                thumbnailStatus: 'idle',
                thumbnailAbortController: null,
                scannedPdfHint: !suggestedCode && isTextlessPdf(file, content)
            });
        }

        state.items.push(...analyzed);
        applyClosedCodes();
        releaseDuplicateSuggestions();
        state.isProcessing = false;
        state.errorText = errorMessages.join(' ');
        updateSummaryStatus();
        render();

        // One picture per file first; the pages of a combined PDF can take longer.
        for (const item of analyzed.filter((entry) => entry.kind === 'file')) scheduleThumbnails(item);
        for (const item of analyzed.filter((entry) => entry.kind === 'combined-pdf')) scheduleThumbnails(item);
    }

    async function handleConfirm() {
        if (state.isConfirming || state.isProcessing) return;
        const assignedSingleItems = state.items.filter((item) => item.kind === 'file' && item.assignedCode !== '');
        const combinedItemsWithPages = state.items.filter(
            (item) => item.kind === 'combined-pdf' && item.pages.some((page) => page.assignedCode !== '')
        );
        if (assignedSingleItems.length === 0 && combinedItemsWithPages.length === 0) return;

        state.errorText = '';
        state.isConfirming = true;
        state.statusText = messages.confirmingStatus;
        state.statusSuccess = false;
        render();

        const grouped = new Map();
        for (const req of normalizedRequirements) {
            grouped.set(req.code, []);
        }
        for (const item of assignedSingleItems) {
            if (!grouped.has(item.assignedCode)) grouped.set(item.assignedCode, []);
            grouped.get(item.assignedCode).push({
                kind: 'file',
                id: item.id,
                file: item.file
            });
        }

        const errorMessages = [];
        let hasIncompleteAssignment = false;
        const FileCtor = doc?.defaultView?.File || globalThis.File;

        for (const combinedItem of combinedItemsWithPages) {
            const slotGroups = groupPagesByAssignedSlot(combinedItem.pages);
            if (slotGroups.length === 0) continue;
            try {
                const splitResults = await splitPdfBySlotAssignments(combinedItem.file, slotGroups, {
                    originalName: combinedItem.file?.name,
                    slotLabelsByCode,
                    FileConstructor: FileCtor
                });
                if (state.destroyed) return;
                for (const splitResult of splitResults) {
                    const req = requirementByCode.get(splitResult.code);
                    const maxByteSize = req?.maxByteSize ?? DEFAULT_MAX_SLOT_BYTES;
                    if (splitResult.byteLength > maxByteSize) {
                        errorMessages.push(formatTemplate(messages.splitFileTooLarge, {
                            slot: req?.label || splitResult.code,
                            size: formatFileSize(splitResult.byteLength, activeLocale),
                            limit: formatFileSize(maxByteSize, activeLocale)
                        }));
                        hasIncompleteAssignment = true;
                        continue;
                    }
                    if (!grouped.has(splitResult.code)) grouped.set(splitResult.code, []);
                    grouped.get(splitResult.code).push({
                        kind: 'split-page-group',
                        combinedItemId: combinedItem.id,
                        pageNumbers: splitResult.pageNumbers,
                        file: splitResult.file
                    });
                }
            } catch {
                if (state.destroyed) return;
                errorMessages.push(formatTemplate(messages.splitPdfError, { file: combinedItem.file?.name || 'PDF' }));
                hasIncompleteAssignment = true;
            }
        }

        const uploadedItemIds = new Set();
        const uploadedPagesByCombinedId = new Map();
        let uploadedSplitFileCount = 0;

        function markEntryUploaded(entry) {
            if (entry.kind === 'file') {
                uploadedItemIds.add(entry.id);
                return;
            }
            uploadedSplitFileCount += 1;
            if (!uploadedPagesByCombinedId.has(entry.combinedItemId)) {
                uploadedPagesByCombinedId.set(entry.combinedItemId, new Set());
            }
            const pageSet = uploadedPagesByCombinedId.get(entry.combinedItemId);
            for (const pageNumber of entry.pageNumbers) {
                pageSet.add(pageNumber);
            }
        }

        try {
            if (typeof onAssign === 'function') {
                // Slots upload independently, so up to BULK_UPLOAD_CONCURRENCY run at once instead of one by one
                // (owner report 2026-12-09: many photos took very long).
                const assignOne = async (code, entriesForCode) => {
                    const result = await onAssign(code, entriesForCode.map((entry) => entry.file));
                    if (state.destroyed) return;
                    const hasDetailedResult = result && typeof result === 'object'
                        && (Array.isArray(result.uploadedFiles) || Array.isArray(result.skippedFiles) || Array.isArray(result.failedFiles));
                    if (hasDetailedResult) {
                        const remainingUploaded = [...(result.uploadedFiles || [])];
                        for (const entry of entriesForCode) {
                            const matchIndex = remainingUploaded.indexOf(entry.file);
                            if (matchIndex !== -1) {
                                remainingUploaded.splice(matchIndex, 1);
                                markEntryUploaded(entry);
                            }
                        }
                        if (typeof result.errorMessage === 'string' && result.errorMessage.trim()) {
                            errorMessages.push(result.errorMessage.trim());
                            hasIncompleteAssignment = true;
                        } else if ((result.failedFiles?.length > 0) || (result.skippedFiles?.length > 0)) {
                            hasIncompleteAssignment = true;
                        }
                    } else {
                        for (const entry of entriesForCode) {
                            markEntryUploaded(entry);
                        }
                    }
                };
                const pending = [...grouped.entries()].filter(([, entriesForCode]) => entriesForCode.length > 0);
                const workers = Array.from({ length: Math.min(BULK_UPLOAD_CONCURRENCY, pending.length) }, async () => {
                    while (pending.length > 0 && !state.destroyed) {
                        const [code, entriesForCode] = pending.shift();
                        await assignOne(code, entriesForCode);
                    }
                });
                await Promise.all(workers);
                if (state.destroyed) return;
            } else {
                for (const entriesForCode of grouped.values()) {
                    for (const entry of entriesForCode) {
                        markEntryUploaded(entry);
                    }
                }
            }
            if (state.destroyed) return;
            reconcileUploadedItems(uploadedItemIds, uploadedPagesByCombinedId);
            const uploadedCount = uploadedItemIds.size + uploadedSplitFileCount;
            if (hasIncompleteAssignment) {
                state.errorText = errorMessages.length > 0 ? errorMessages.join(' ') : messages.confirmError;
                if (uploadedCount > 0) {
                    state.statusText = formatTemplate(messages.confirmSuccess, { count: uploadedCount });
                    state.statusSuccess = true;
                } else {
                    updateSummaryStatus();
                }
            } else {
                state.statusText = formatTemplate(messages.confirmSuccess, { count: uploadedCount });
                state.statusSuccess = true;
            }
        } catch {
            if (state.destroyed) return;
            reconcileUploadedItems(uploadedItemIds, uploadedPagesByCombinedId);
            state.errorText = messages.confirmError;
            updateSummaryStatus();
        } finally {
            if (!state.destroyed) {
                state.isConfirming = false;
                applyClosedCodes();
                render();
            }
        }
    }

    function reconcileUploadedItems(uploadedItemIds, uploadedPagesByCombinedId) {
        const nextItems = [];
        for (const item of state.items) {
            if (item.kind === 'file') {
                if (uploadedItemIds.has(item.id)) abortThumbnailTasks([item]);
                else nextItems.push(item);
                continue;
            }
            const uploadedPages = uploadedPagesByCombinedId.get(item.id);
            if (!uploadedPages || uploadedPages.size === 0) {
                nextItems.push(item);
                continue;
            }
            item.pages = item.pages.filter((page) => !uploadedPages.has(page.pageNumber));
            if (item.pages.length > 0) {
                nextItems.push(item);
            } else {
                abortThumbnailTasks([item]);
            }
        }
        state.items = nextItems;
    }

    // `target` is the file itself, or one page of a combined PDF. The list and the large view both assign through here.
    function assignType(item, target, nextCode, preserveFocusSelector = null) {
        const takenByOthers = readSlotsTakenByOthers(item.id);
        target.closedCode = '';
        target.assignedCode = nextCode && requirementCodes.has(nextCode) && !takenByOthers.has(nextCode) ? nextCode : '';
        state.errorText = '';
        updateSummaryStatus();
        render({ preserveFocusSelector });
    }

    const onPickClick = () => {
        if (!state.isConfirming) fileInput.click();
    };
    const onInputChange = () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = '';
        if (files.length > 0) addFiles(files);
    };
    const onDragEnterOrOver = (event) => {
        event.preventDefault();
        dropZone.classList.add('is-dragover');
    };
    const onDragLeave = (event) => {
        if (!event.relatedTarget || !dropZone.contains(event.relatedTarget)) {
            dropZone.classList.remove('is-dragover');
        }
    };
    const onDrop = (event) => {
        event.preventDefault();
        dropZone.classList.remove('is-dragover');
        const files = event.dataTransfer?.files;
        if (files && files.length > 0) addFiles(files);
    };
    const onGroupsChange = (event) => {
        const singleSelect = event.target.closest?.('[data-bulk-select]');
        if (singleSelect) {
            const item = state.items.find((entry) => entry.kind === 'file' && entry.id === singleSelect.dataset.fileId);
            if (!item) return;
            assignType(item, item, singleSelect.value, doc.activeElement === singleSelect
                ? `[data-bulk-select][data-file-id="${item.id}"]`
                : null);
            return;
        }

        const pageSelect = event.target.closest?.('[data-page-select]');
        if (pageSelect) {
            const item = state.items.find((entry) => entry.kind === 'combined-pdf' && entry.id === pageSelect.dataset.fileId);
            const pageNumber = Number(pageSelect.dataset.pageNumber);
            const page = item?.pages.find((entry) => entry.pageNumber === pageNumber);
            if (!page) return;
            assignType(item, page, pageSelect.value, doc.activeElement === pageSelect
                ? `[data-page-select][data-file-id="${item.id}"][data-page-number="${pageNumber}"]`
                : null);
            return;
        }

        const assignAllSelect = event.target.closest?.('[data-assign-all-select]');
        if (assignAllSelect) {
            const item = state.items.find((entry) => entry.kind === 'combined-pdf' && entry.id === assignAllSelect.dataset.fileId);
            if (!item) return;
            const nextCode = assignAllSelect.value;
            const resolved = nextCode && requirementCodes.has(nextCode) ? nextCode : '';
            const takenByOthers = readSlotsTakenByOthers(item.id);
            for (const page of item.pages) {
                page.assignedCode = takenByOthers.has(resolved) ? '' : resolved;
                page.closedCode = '';
                page.isForwardFilled = false;
            }
            state.errorText = '';
            updateSummaryStatus();
            const shouldPreserveFocus = doc.activeElement === assignAllSelect;
            render({
                preserveFocusSelector: shouldPreserveFocus
                    ? `[data-assign-all-select][data-file-id="${item.id}"]`
                    : null
            });
        }
    };
    const onGroupsClick = (event) => {
        const previewBtn = event.target.closest?.('[data-action="preview-file"]');
        if (previewBtn) {
            previewDialog.open(previewBtn.dataset.fileId, Number(previewBtn.dataset.pageNumber));
            return;
        }

        const removeBtn = event.target.closest?.('[data-action="remove-file"]');
        if (removeBtn) {
            abortThumbnailTasks(state.items.filter((entry) => entry.id === removeBtn.dataset.fileId));
            state.items = state.items.filter((entry) => entry.id !== removeBtn.dataset.fileId);
            state.errorText = '';
            updateSummaryStatus();
            render();
            return;
        }

        const splitBtn = event.target.closest?.('[data-action="split-pages"]');
        if (splitBtn) {
            const item = state.items.find((entry) => entry.kind === 'file' && entry.id === splitBtn.dataset.fileId);
            if (!item?.splitSource) return;
            // Turn the one-file row into the page-by-page view; the slot the student chose carries to every page.
            const chosen = item.assignedCode || '';
            abortThumbnailTasks([item]);
            Object.assign(item, {
                kind: 'combined-pdf',
                totalPageCount: item.splitSource.totalPageCount,
                analyzedPageCount: item.splitSource.pages.length,
                truncated: item.splitSource.truncated,
                expanded: true,
                pages: item.splitSource.pages.map((page) => ({
                    ...page,
                    assignedCode: chosen || page.assignedCode || '',
                    thumbnailUrl: ''
                })),
                thumbnailStatus: 'idle',
                thumbnailAbortController: null,
                splitSource: null
            });
            applyClosedCodes();
            updateSummaryStatus();
            render();
            scheduleThumbnails(item);
            return;
        }

        const toggleBtn = event.target.closest?.('[data-action="toggle-combined"]');
        if (toggleBtn) {
            const item = state.items.find((entry) => entry.kind === 'combined-pdf' && entry.id === toggleBtn.dataset.fileId);
            if (!item) return;
            item.expanded = !item.expanded;
            const shouldPreserveFocus = doc.activeElement === toggleBtn;
            render({
                preserveFocusSelector: shouldPreserveFocus
                    ? `[data-action="toggle-combined"][data-file-id="${item.id}"]`
                    : null
            });
            if (item.expanded) {
                scheduleThumbnails(item);
            }
        }
    };
    const onClearClick = () => {
        abortThumbnailTasks(state.items);
        state.items = [];
        state.errorText = '';
        state.statusText = '';
        state.statusSuccess = false;
        render();
    };

    pickButton.addEventListener('click', onPickClick);
    fileInput.addEventListener('change', onInputChange);
    dropZone.addEventListener('dragenter', onDragEnterOrOver);
    dropZone.addEventListener('dragover', onDragEnterOrOver);
    dropZone.addEventListener('dragleave', onDragLeave);
    dropZone.addEventListener('drop', onDrop);
    groupsContainer.addEventListener('change', onGroupsChange);
    groupsContainer.addEventListener('click', onGroupsClick);
    clearButton.addEventListener('click', onClearClick);
    confirmButton.addEventListener('click', handleConfirm);

    render();

    return {
        addFiles,
        setClosedCodes,
        getItems() {
            return state.items.map((item) => (
                item.kind === 'combined-pdf'
                    ? { ...item, pages: item.pages.map((page) => ({ ...page })) }
                    : { ...item }
            ));
        },
        destroy() {
            state.destroyed = true;
            abortThumbnailTasks(state.items);
            state.items = [];
            previewDialog.destroy();
            pickButton.removeEventListener('click', onPickClick);
            fileInput.removeEventListener('change', onInputChange);
            dropZone.removeEventListener('dragenter', onDragEnterOrOver);
            dropZone.removeEventListener('dragover', onDragEnterOrOver);
            dropZone.removeEventListener('dragleave', onDragLeave);
            dropZone.removeEventListener('drop', onDrop);
            groupsContainer.removeEventListener('change', onGroupsChange);
            groupsContainer.removeEventListener('click', onGroupsClick);
            clearButton.removeEventListener('click', onClearClick);
            confirmButton.removeEventListener('click', handleConfirm);
            element.replaceChildren();
        }
    };
}
