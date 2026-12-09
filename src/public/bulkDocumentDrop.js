import { DETECTION_CONFIDENCE_THRESHOLD, detectDocumentKind } from '../shared/documentKindDetector.js';
import { readBulkDocumentDropMessages } from './i18n/bulk-document-drop-messages.js';

const ACCEPTED_FILE_EXTENSIONS = '.pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp';
const SUPPORTED_MEDIA_TYPES = Object.freeze(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const SUPPORTED_EXTENSION_PATTERN = /\.(?:pdf|jpe?g|png|webp)$/i;

function isSupportedDocumentFile(file) {
    if (SUPPORTED_MEDIA_TYPES.includes(file?.type)) return true;
    return !file?.type && SUPPORTED_EXTENSION_PATTERN.test(file?.name || '');
}
const SUPPORTED_LOCALES = Object.freeze(['tr', 'en', 'ru', 'tk', 'ar']);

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

function resolveRequirementMatch(detection, requirementCodes) {
    if (!detection?.kind || detection.confidence < DETECTION_CONFIDENCE_THRESHOLD) {
        return null;
    }
    if (requirementCodes.has(detection.kind)) {
        return detection.kind;
    }
    if (detection.kind === 'address_residence_certificate' && requirementCodes.has('host_residence_certificate')) {
        return 'host_residence_certificate';
    }
    if (detection.kind === 'visa' && requirementCodes.has('passport')) {
        return 'passport';
    }
    return null;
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
            return {
                text: typeof result.text === 'string' ? result.text : '',
                mrzText: typeof result.mrzText === 'string' ? result.mrzText : '',
                pageCount: typeof result.pageCount === 'number' ? result.pageCount : undefined
            };
        }
        return { text: '' };
    } catch {
        return { text: '' };
    }
}

/**
 * Mounts the standalone bulk drag-and-drop document matcher component into `element`.
 * Nothing is uploaded by the component itself; confirmed assignments are handed off via `onAssign(code, files)`.
 *
 * @param {HTMLElement} element Target container element.
 * @param {object} [options]
 * @param {Array<{ code: string, label: string }>} [options.requirements] Available document slots for this application.
 * @param {(file: File) => Promise<string|{ text: string, mrzText?: string, pageCount?: number }>} [options.readFileText] Extracts text from a file.
 * @param {(code: string, files: File[]) => void|object|Promise<void|object>} [options.onAssign] Callback invoked per assigned code on confirmation; may return `{ uploadedFiles?, skippedFiles?, failedFiles?, errorMessage? }`.
 * @param {string} [options.locale] UI locale (`tr`, `en`, `ru`, `tk`, `ar`).
 * @returns {{ destroy: () => void, addFiles: (files: FileList|File[]) => Promise<void>, getItems: () => Array<object> }}
 */
export function mountBulkDocumentDrop(element, { requirements = [], readFileText, onAssign, locale } = {}) {
    if (!element || typeof element.append !== 'function') {
        throw new TypeError('element must be a DOM element');
    }

    const doc = element.ownerDocument;
    const activeLocale = resolveLocale(locale, doc);
    const messages = readBulkDocumentDropMessages(activeLocale);
    const normalizedRequirements = (Array.isArray(requirements) ? requirements : [])
        .filter((req) => req && typeof req.code === 'string' && req.code.trim())
        .map((req) => ({ code: req.code, label: typeof req.label === 'string' && req.label.trim() ? req.label : req.code }));
    const requirementCodes = new Set(normalizedRequirements.map((req) => req.code));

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
    root.append(dropZone, statusNode, errorNode, groupsContainer, actionsBar);
    element.replaceChildren(root);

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

        const selectWrap = doc.createElement('div');
        selectWrap.className = 'bulk-drop-select-wrap';
        const selectId = `${instanceId}-select-${item.id}`;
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

        const emptyOption = doc.createElement('option');
        emptyOption.value = '';
        emptyOption.textContent = messages.unmatchedOption;
        select.append(emptyOption);

        for (const req of normalizedRequirements) {
            const option = doc.createElement('option');
            option.value = req.code;
            option.textContent = req.label;
            select.append(option);
        }
        select.value = item.assignedCode || '';
        selectWrap.append(label, select);

        const removeBtn = doc.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'bulk-drop-button bulk-drop-button-ghost';
        removeBtn.dataset.action = 'remove-file';
        removeBtn.dataset.fileId = item.id;
        removeBtn.disabled = state.isConfirming;
        removeBtn.setAttribute('aria-label', formatTemplate(messages.removeFileAria, { file: item.file?.name || '' }));
        removeBtn.textContent = messages.removeFileAction;

        li.append(meta, selectWrap, removeBtn);
        return li;
    }

    function createGroupSection(groupKey, headingText, items) {
        const section = doc.createElement('section');
        section.className = groupKey === 'unmatched' ? 'bulk-drop-group bulk-drop-group-unmatched' : 'bulk-drop-group';
        section.dataset.group = groupKey;
        const heading = doc.createElement('h4');
        heading.className = 'bulk-drop-group-heading';
        heading.textContent = headingText;
        const list = doc.createElement('ul');
        list.className = 'bulk-drop-list';
        items.forEach((item) => list.append(createItemRow(item)));
        section.append(heading, list);
        return section;
    }

    function render({ preserveFocusId = null } = {}) {
        if (state.destroyed) return;

        statusNode.hidden = !state.statusText;
        statusNode.textContent = state.statusText;
        statusNode.classList.toggle('is-success', state.statusSuccess);

        errorNode.hidden = !state.errorText;
        errorNode.textContent = state.errorText;

        const matchedItems = state.items.filter((item) => item.assignedCode !== '');
        const unmatchedItems = state.items.filter((item) => item.assignedCode === '');

        const groupElements = [];
        if (matchedItems.length > 0) {
            groupElements.push(createGroupSection('matched', messages.matchedGroupHeading, matchedItems));
        }
        if (unmatchedItems.length > 0) {
            groupElements.push(createGroupSection('unmatched', messages.unmatchedGroupHeading, unmatchedItems));
        }
        groupsContainer.replaceChildren(...groupElements);

        actionsBar.hidden = state.items.length === 0;
        clearButton.disabled = state.isConfirming || state.isProcessing || state.items.length === 0;
        confirmButton.disabled = state.isConfirming || state.isProcessing || matchedItems.length === 0;
        confirmButton.textContent = matchedItems.length > 0
            ? formatTemplate(messages.confirmAction, { count: matchedItems.length })
            : messages.confirmEmptyAction;

        pickButton.disabled = state.isConfirming;
        fileInput.disabled = state.isConfirming;

        if (preserveFocusId) {
            const target = groupsContainer.querySelector(`[data-bulk-select][data-file-id="${preserveFocusId}"]`);
            target?.focus?.({ preventScroll: true });
        }
    }

    function updateSummaryStatus() {
        if (state.items.length === 0) {
            state.statusText = '';
            state.statusSuccess = false;
            return;
        }
        const matchedCount = state.items.filter((item) => item.assignedCode !== '').length;
        const unmatchedCount = state.items.length - matchedCount;
        state.statusText = formatTemplate(messages.resultsSummary, {
            matched: matchedCount,
            unmatched: unmatchedCount
        });
        state.statusSuccess = false;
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

        state.errorText = rejected.length > 0
            ? formatTemplate(messages.unsupportedFiles, { names: rejected.map((file) => file.name).join(', ') })
            : '';
        state.statusSuccess = false;
        state.isProcessing = true;
        state.statusText = formatTemplate(messages.processingStatus, { count: files.length });
        render();

        const analyzed = [];
        for (const file of files) {
            if (state.destroyed) return;
            const content = await safeReadFileContent(readFileText, file);
            if (state.destroyed) return;
            const detection = detectDocumentKind({
                text: content.text,
                fileName: file.name || '',
                mrzText: content.mrzText,
                pageCount: content.pageCount
            });
            const suggestedCode = resolveRequirementMatch(detection, requirementCodes);
            analyzed.push({
                id: `item-${state.nextItemNumber++}`,
                file,
                suggestedCode,
                assignedCode: suggestedCode || '',
                confidence: detection.confidence
            });
        }

        state.items.push(...analyzed);
        state.isProcessing = false;
        updateSummaryStatus();
        render();
    }

    async function handleConfirm() {
        if (state.isConfirming || state.isProcessing) return;
        const assignedItems = state.items.filter((item) => item.assignedCode !== '');
        if (assignedItems.length === 0) return;

        state.errorText = '';
        state.isConfirming = true;
        state.statusText = messages.confirmingStatus;
        state.statusSuccess = false;
        render();

        const grouped = new Map();
        for (const req of normalizedRequirements) {
            grouped.set(req.code, []);
        }
        for (const item of assignedItems) {
            if (!grouped.has(item.assignedCode)) grouped.set(item.assignedCode, []);
            grouped.get(item.assignedCode).push(item);
        }

        const uploadedItemIds = new Set();
        const errorMessages = [];
        let hasIncompleteAssignment = false;

        try {
            if (typeof onAssign === 'function') {
                for (const [code, itemsForCode] of grouped.entries()) {
                    if (itemsForCode.length === 0) continue;
                    const result = await onAssign(code, itemsForCode.map((item) => item.file));
                    if (state.destroyed) return;
                    const hasDetailedResult = result && typeof result === 'object'
                        && (Array.isArray(result.uploadedFiles) || Array.isArray(result.skippedFiles) || Array.isArray(result.failedFiles));
                    if (hasDetailedResult) {
                        const remainingUploaded = [...(result.uploadedFiles || [])];
                        for (const item of itemsForCode) {
                            const matchIndex = remainingUploaded.indexOf(item.file);
                            if (matchIndex !== -1) {
                                remainingUploaded.splice(matchIndex, 1);
                                uploadedItemIds.add(item.id);
                            }
                        }
                        if (typeof result.errorMessage === 'string' && result.errorMessage.trim()) {
                            errorMessages.push(result.errorMessage.trim());
                            hasIncompleteAssignment = true;
                        } else if ((result.failedFiles?.length > 0) || (result.skippedFiles?.length > 0)) {
                            hasIncompleteAssignment = true;
                        }
                    } else {
                        for (const item of itemsForCode) {
                            uploadedItemIds.add(item.id);
                        }
                    }
                }
            } else {
                for (const item of assignedItems) {
                    uploadedItemIds.add(item.id);
                }
            }
            if (state.destroyed) return;
            state.items = state.items.filter((item) => !uploadedItemIds.has(item.id));
            const uploadedCount = uploadedItemIds.size;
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
            state.items = state.items.filter((item) => !uploadedItemIds.has(item.id));
            state.errorText = messages.confirmError;
            updateSummaryStatus();
        } finally {
            if (!state.destroyed) {
                state.isConfirming = false;
                render();
            }
        }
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
        const select = event.target.closest?.('[data-bulk-select]');
        if (!select) return;
        const item = state.items.find((entry) => entry.id === select.dataset.fileId);
        if (!item) return;
        const nextCode = select.value;
        item.assignedCode = nextCode && requirementCodes.has(nextCode) ? nextCode : '';
        state.errorText = '';
        updateSummaryStatus();
        const shouldPreserveFocus = doc.activeElement === select;
        render({ preserveFocusId: shouldPreserveFocus ? item.id : null });
    };
    const onGroupsClick = (event) => {
        const removeBtn = event.target.closest?.('[data-action="remove-file"]');
        if (!removeBtn) return;
        state.items = state.items.filter((entry) => entry.id !== removeBtn.dataset.fileId);
        state.errorText = '';
        updateSummaryStatus();
        render();
    };
    const onClearClick = () => {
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
        getItems() {
            return state.items.map((item) => ({ ...item }));
        },
        destroy() {
            state.destroyed = true;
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
