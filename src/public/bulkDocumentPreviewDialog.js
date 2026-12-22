const WIDE_STAGE_PX = 600;

function formatTemplate(template, values) {
    return Object.entries(values).reduce((out, [key, value]) => out.replaceAll(`{${key}}`, String(value)), template);
}

/**
 * Large on-device view of one dropped file, with the same document type box as its row.
 * The dialog keeps no selection of its own: `fillSelect` reads it from the list and `onTypeChange` writes it back.
 *
 * @param {object} options
 * @param {Document} options.document
 * @param {string} options.idPrefix Unique id prefix of the owning component.
 * @param {Record<string, string>} options.messages Localized messages.
 * @param {(file: File, options: { document: Document, signal: AbortSignal }) => Promise<object|null>} options.openPreview See `openBulkDocumentPreview`.
 * @param {(itemId: string) => { file: File, pageNumbers: number[]|null }|null} options.readTarget Current state of a listed file;
 *   `pageNumbers` is set for a combined PDF, where each page has its own type. `null` when the file left the list.
 * @param {(select: HTMLSelectElement, itemId: string, pageNumber: number) => void} options.fillSelect
 * @param {(itemId: string, pageNumber: number, code: string) => void} options.onTypeChange
 * @param {(itemId: string, pageNumber: number) => void} options.onClosed Returns focus to the list.
 * @returns {{ element: HTMLDialogElement, open: (itemId: string, pageNumber?: number) => void, sync: () => void, destroy: () => void }}
 */
export function createBulkDocumentPreviewDialog({
    document: doc, idPrefix, messages, openPreview, readTarget, fillSelect, onTypeChange, onClosed
}) {
    let current = null;

    const createButton = (action, text, className = 'bulk-drop-button bulk-drop-button-secondary') => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = className;
        button.dataset.action = action;
        button.textContent = text;
        return button;
    };

    const dialog = doc.createElement('dialog');
    dialog.className = 'bulk-preview';
    dialog.dataset.bulkPreview = 'true';
    dialog.setAttribute('aria-labelledby', `${idPrefix}-preview-title`);

    const header = doc.createElement('header');
    header.className = 'bulk-preview-header';
    const title = doc.createElement('h4');
    title.className = 'bulk-preview-title';
    title.id = `${idPrefix}-preview-title`;
    title.dir = 'auto';
    const closeButton = createButton('preview-close', messages.previewClose, 'bulk-drop-button bulk-drop-button-ghost');
    header.append(title, closeButton);

    const stage = doc.createElement('div');
    stage.className = 'bulk-preview-stage';
    stage.tabIndex = 0;
    stage.setAttribute('role', 'group');
    stage.setAttribute('aria-labelledby', title.id);

    const status = doc.createElement('p');
    status.className = 'bulk-preview-status';
    status.setAttribute('role', 'status');

    const toolbar = doc.createElement('div');
    toolbar.className = 'bulk-preview-toolbar';
    const pager = doc.createElement('div');
    pager.className = 'bulk-preview-pager';
    const previousButton = createButton('preview-previous', messages.previewPrevious);
    const counter = doc.createElement('span');
    counter.className = 'bulk-preview-counter';
    counter.setAttribute('aria-live', 'polite');
    const nextButton = createButton('preview-next', messages.previewNext);
    pager.append(previousButton, counter, nextButton);
    const zoomButton = createButton('preview-zoom', messages.previewZoomIn);
    toolbar.append(pager, zoomButton);

    const footer = doc.createElement('div');
    footer.className = 'bulk-preview-type';
    const selectLabel = doc.createElement('label');
    selectLabel.className = 'bulk-preview-type-label';
    selectLabel.htmlFor = `${idPrefix}-preview-select`;
    const select = doc.createElement('select');
    select.className = 'bulk-drop-select';
    select.id = selectLabel.htmlFor;
    select.dataset.previewSelect = 'true';
    footer.append(selectLabel, select);

    // Everything sits in one inner box, so a click on the dialog itself is always a click outside the box.
    const box = doc.createElement('div');
    box.className = 'bulk-preview-box';
    box.append(header, stage, status, toolbar, footer);
    dialog.append(box);

    function clearStage() {
        for (const canvas of stage.querySelectorAll('canvas')) {
            canvas.width = 0;
            canvas.height = 0;
        }
        stage.replaceChildren();
    }

    function showStatus(text) {
        status.textContent = text;
        status.hidden = !text;
    }

    function setZoom(isZoomed) {
        dialog.classList.toggle('is-zoomed', isZoomed);
        zoomButton.textContent = isZoomed ? messages.previewZoomOut : messages.previewZoomIn;
    }

    function updateControls() {
        const index = current.pageNumbers.indexOf(current.pageNumber);
        const focused = doc.activeElement;
        pager.hidden = current.pageNumbers.length < 2;
        previousButton.disabled = index <= 0;
        nextButton.disabled = index >= current.pageNumbers.length - 1;
        // A disabled button loses keyboard focus, so the first and last page hand it to the other direction.
        if (focused === nextButton && nextButton.disabled) previousButton.focus();
        else if (focused === previousButton && previousButton.disabled) nextButton.focus();
        counter.textContent = formatTemplate(messages.previewPageCounter, {
            page: current.pageNumber,
            total: current.pageNumbers.at(-1)
        });
        // Only a combined PDF has a separate type per page.
        selectLabel.textContent = current.isPerPage
            ? `${formatTemplate(messages.pageNumberLabel, { page: current.pageNumber })} · ${messages.previewTypeLabel}`
            : messages.previewTypeLabel;
        fillSelect(select, current.itemId, current.pageNumber);
    }

    async function showPage(pageNumber) {
        const view = current;
        view.pageNumber = pageNumber;
        view.renderController?.abort();
        const renderController = new AbortController();
        view.renderController = renderController;
        clearStage();
        setZoom(false);
        zoomButton.disabled = true;
        showStatus(messages.previewLoading);
        updateControls();

        const canvas = view.session
            ? await view.session.renderPage(pageNumber, { signal: renderController.signal })
            : null;
        if (current !== view || renderController.signal.aborted) {
            if (canvas) canvas.width = canvas.height = 0;
            return;
        }
        if (!canvas) {
            showStatus(messages.previewFailed);
            return;
        }
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', formatTemplate(messages.pageThumbnailAlt, { file: view.file.name, page: pageNumber }));
        stage.replaceChildren(canvas);
        zoomButton.disabled = false;
        showStatus('');
        // On a wide screen the full width is readable at once; a phone first shows the whole page.
        setZoom(stage.clientWidth >= WIDE_STAGE_PX && canvas.width >= stage.clientWidth);
        stage.scrollTop = 0;
    }

    function step(offset) {
        const next = current?.pageNumbers[current.pageNumbers.indexOf(current.pageNumber) + offset];
        if (next !== undefined) showPage(next);
    }

    // Safe to run twice: `close()` calls it directly and the browser also fires `close` (for example after Esc).
    function finish() {
        if (!current) return;
        const view = current;
        current = null;
        view.controller.abort();
        view.renderController?.abort();
        view.session?.destroy();
        clearStage();
        select.replaceChildren();
        onClosed(view.itemId, view.pageNumber);
    }

    function close() {
        if (!current) return;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        finish();
    }

    async function open(itemId, pageNumber = 1) {
        close();
        const target = readTarget(itemId);
        if (!target) return;
        const view = {
            itemId,
            file: target.file,
            isPerPage: Boolean(target.pageNumbers),
            pageNumbers: target.pageNumbers || [1],
            pageNumber,
            controller: new AbortController(),
            renderController: null,
            session: null
        };
        current = view;
        title.textContent = target.file.name;
        clearStage();
        setZoom(false);
        zoomButton.disabled = true;
        showStatus(messages.previewLoading);
        updateControls();
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        closeButton.focus();

        let session = null;
        try {
            session = await openPreview(target.file, { document: doc, signal: view.controller.signal });
        } catch {
            // A file that cannot be opened still keeps its type box; the message below explains it.
        }
        if (current !== view) {
            session?.destroy();
            return;
        }
        view.session = session;
        if (!view.isPerPage && session) {
            view.pageNumbers = Array.from({ length: session.pageCount }, (_, index) => index + 1);
        }
        await showPage(view.pageNumber);
    }

    function sync() {
        if (!current) return;
        const target = readTarget(current.itemId);
        if (!target || (target.pageNumbers && !target.pageNumbers.includes(current.pageNumber))) {
            close();
            return;
        }
        if (target.pageNumbers) current.pageNumbers = target.pageNumbers;
        updateControls();
    }

    const onClick = (event) => {
        if (event.target === dialog) {
            close();
            return;
        }
        const action = event.target.closest?.('[data-action]')?.dataset.action;
        if (action === 'preview-close') close();
        else if (action === 'preview-previous') step(-1);
        else if (action === 'preview-next') step(1);
        else if (action === 'preview-zoom') setZoom(!dialog.classList.contains('is-zoomed'));
    };
    const onKeydown = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
            return;
        }
        // Arrow keys belong to the type box, and they scroll a page that is wider than the screen.
        if (event.target === select || stage.scrollWidth > stage.clientWidth) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const isRtl = Boolean(dialog.closest('[dir="rtl"]'));
        event.preventDefault();
        step((event.key === 'ArrowRight') === isRtl ? -1 : 1);
    };
    const onNativeClose = () => {
        if (!dialog.open) finish();
    };
    const onChange = () => {
        if (current) onTypeChange(current.itemId, current.pageNumber, select.value);
    };
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('keydown', onKeydown);
    dialog.addEventListener('close', onNativeClose);
    select.addEventListener('change', onChange);

    return {
        element: dialog,
        open,
        sync,
        destroy() {
            close();
            dialog.remove();
        }
    };
}
