(() => {
    if (globalThis.__YOKSIS_DOCUMENT_AUDIT_CONTROLLER_LOADED__) return;
    globalThis.__YOKSIS_DOCUMENT_AUDIT_CONTROLLER_LOADED__ = true;

    const reader = globalThis.YoksisDocumentAudit;
    const activeScans = new Map();
    const SELECTION_TIMEOUT_MS = 12_000;
    // YÖKSİS fills list rows from the server only after they are scrolled into view.
    const ROWS_TIMEOUT_MS = 5_000;
    const REPEATED_ROWS_TIMEOUT_MS = 1_500;
    const BOTTOM_QUIET_MS = 2_000;

    function isValidScanId(value) {
        return typeof value === 'string' && value.trim().length > 0 && value.length <= 128;
    }

    function isValidTargetEntries(entries) {
        if (!Array.isArray(entries) || entries.length < 1 || entries.length > 1000) return false;
        const applications = new Set();
        return entries.every((entry) => {
            if (!entry || typeof entry !== 'object'
                || !/^\d{4}-\d{2}-\d{7}$/.test(entry.applicationNumber)
                || !/^\d{8,14}$/.test(entry.studentNumber)
                || applications.has(entry.applicationNumber)) return false;
            applications.add(entry.applicationNumber);
            return true;
        });
    }

    function checkYoksisDocumentAuditReadiness(rootDocument) {
        return collectYoksisAuditQueueAcrossInnerScroll(rootDocument).then((queue) => ({
            ready: queue.status === 'complete' && queue.entries.length > 0,
            queueCount: queue.entries.length,
            ...(queue.status === 'incomplete' ? { reason: queue.reason } : {})
        }));
    }

    function findScrollableListContainer(rootDocument) {
        const table = reader.findYoksisAuditRecordTable(rootDocument);
        if (!table) return null;
        const ownerDoc = table.ownerDocument || rootDocument;
        const view = ownerDoc.defaultView || rootDocument.defaultView;
        let ancestor = table.parentElement;
        while (ancestor && ancestor !== ownerDoc.body && ancestor !== ownerDoc.documentElement) {
            const style = view?.getComputedStyle(ancestor);
            const overflow = `${style?.overflowY || ''} ${style?.overflow || ''}`;
            if (/(auto|scroll)/.test(overflow) && ancestor.clientHeight > 0) return ancestor;
            ancestor = ancestor.parentElement;
        }
        return null;
    }

    function waitForNextPaint(rootDocument) {
        const view = rootDocument.defaultView;
        // Background tabs pause animation frames; queue traversal must still yield and advance.
        if (rootDocument.visibilityState === 'hidden') {
            if (typeof view?.scheduler?.postTask === 'function') return view.scheduler.postTask(() => {});
            return new Promise((resolve) => view.setTimeout(resolve, 0));
        }
        if (typeof view?.requestAnimationFrame === 'function') {
            return new Promise((resolve) => view.requestAnimationFrame(() => resolve()));
        }
        return Promise.resolve();
    }

    function mergeQueueEntries(target, source) {
        for (const entry of source.entries) {
            if (!target.some((known) => known.applicationNumber === entry.applicationNumber)) target.push(entry);
        }
    }

    async function scrollListTo(rootDocument, container, top) {
        container.scrollTop = top;
        container.dispatchEvent(new rootDocument.defaultView.Event('scroll', { bubbles: true }));
        await waitForNextPaint(rootDocument);
    }

    function getMaxScrollTop(container) {
        return Math.max(0, container.scrollHeight - container.clientHeight);
    }

    /** True when every list row in view has its text; a list without layout data counts as filled. */
    function areVisibleRowsFilled(container) {
        const viewTop = container.getBoundingClientRect().top;
        const viewBottom = viewTop + container.clientHeight;
        let filledHeight = 0;
        let rowHeight = 0;
        for (const row of container.querySelectorAll('tbody tr')) {
            const rect = row.getBoundingClientRect();
            if (!rect.height) continue;
            rowHeight ||= rect.height;
            const visibleHeight = Math.min(rect.bottom, viewBottom) - Math.max(rect.top, viewTop);
            if (visibleHeight <= 1) continue;
            if (!row.textContent.trim()) return false;
            filledHeight += visibleHeight;
        }
        if (!rowHeight || getMaxScrollTop(container) === 0) return true;
        return filledHeight >= container.clientHeight - rowHeight;
    }

    /** Resolves true as soon as check() passes after a DOM change, or false after timeoutMs. */
    function waitForList(rootDocument, check, timeoutMs) {
        return new Promise((resolve) => {
            const Observer = rootDocument.defaultView?.MutationObserver || globalThis.MutationObserver;
            let timer;
            const observer = new Observer(() => { if (check()) finish(true); });
            function finish(matches) {
                clearTimeout(timer);
                observer.disconnect();
                resolve(matches);
            }
            timer = setTimeout(() => finish(check()), timeoutMs);
            observeAccessibleRoots(observer, rootDocument);
            if (check()) finish(true);
        });
    }

    function hasMorePages(container) {
        return Boolean(container.closest('.z-listbox')?.querySelector('.z-paging-next:not([disabled])'));
    }

    async function collectYoksisAuditQueueAcrossInnerScroll(rootDocument, targetEntries, {
        rowsTimeoutMs = ROWS_TIMEOUT_MS, bottomQuietMs = BOTTOM_QUIET_MS, shouldStop = () => false
    } = {}) {
        const container = findScrollableListContainer(rootDocument);
        if (!container) return { status: 'incomplete', entries: [], reason: 'record-list-scroll-container-not-found' };

        const originalScrollTop = container.scrollTop;
        const entries = [];
        const unfilledPositions = [];
        let incompleteReason = '';
        let reachedBottom = false;
        const maxSteps = 1000;

        const hasEveryTarget = () => Boolean(targetEntries?.every((target) => entries.some((entry) => (
            entry.applicationNumber === target.applicationNumber
            && entry.studentNumber === target.studentNumber
        ))));
        async function readVisibleRows() {
            const timeoutMs = unfilledPositions.length >= 3
                ? Math.min(rowsTimeoutMs, REPEATED_ROWS_TIMEOUT_MS) : rowsTimeoutMs;
            const filled = await waitForList(rootDocument, () => areVisibleRowsFilled(container), timeoutMs);
            const snapshot = reader.collectYoksisAuditQueue(rootDocument);
            mergeQueueEntries(entries, snapshot);
            if (snapshot.reason && snapshot.reason !== 'no-verifiable-records') incompleteReason ||= snapshot.reason;
            return filled;
        }

        try {
            await scrollListTo(rootDocument, container, 0);
            for (let step = 0; step < maxSteps && !shouldStop(); step += 1) {
                if (!await readVisibleRows()) unfilledPositions.push(container.scrollTop);
                if (hasEveryTarget()) break;

                const currentScrollTop = container.scrollTop;
                if (currentScrollTop >= getMaxScrollTop(container)) {
                    // More rows may still arrive once the bottom is reached.
                    const knownHeight = container.scrollHeight;
                    const grew = await waitForList(rootDocument, () => container.scrollHeight > knownHeight, bottomQuietMs);
                    if (grew) continue;
                    mergeQueueEntries(entries, reader.collectYoksisAuditQueue(rootDocument));
                    reachedBottom = true;
                    break;
                }
                await scrollListTo(rootDocument, container, Math.min(getMaxScrollTop(container),
                    currentScrollTop + Math.max(1, Math.floor(container.clientHeight * 0.75))));
            }

            // Go back up over the rows that were still empty on the way down.
            let stillUnfilled = false;
            if (reachedBottom) {
                for (const position of [...unfilledPositions].reverse()) {
                    if (shouldStop()) {
                        stillUnfilled = true;
                        break;
                    }
                    await scrollListTo(rootDocument, container, position);
                    if (!await readVisibleRows()) stillUnfilled = true;
                }
            }
            if (stillUnfilled) incompleteReason ||= 'record-rows-not-rendered';
        } finally {
            container.scrollTop = originalScrollTop;
            container.dispatchEvent(new rootDocument.defaultView.Event('scroll', { bubbles: true }));
        }

        if (hasEveryTarget()) {
            // Rows outside the requested targets do not matter once every target was found.
            if (incompleteReason && incompleteReason !== 'record-rows-not-rendered') {
                return { status: 'incomplete', entries, reason: incompleteReason };
            }
            return { status: 'complete', entries };
        }
        if (!reachedBottom) return { status: 'incomplete', entries, reason: 'record-list-bottom-not-confirmed' };
        if (hasMorePages(container)) incompleteReason ||= 'record-list-has-more-pages';
        if (incompleteReason) return { status: 'incomplete', entries, reason: incompleteReason };
        return entries.length ? { status: 'complete', entries } : { status: 'incomplete', entries, reason: 'no-verifiable-records' };
    }

    async function findRecordButtonThroughScroll(rootDocument, entry, startAtTop = false) {
        const container = findScrollableListContainer(rootDocument);
        if (!container) return null;
        const originalScrollTop = container.scrollTop;
        if (startAtTop) await scrollListTo(rootDocument, container, 0);
        const stepSize = Math.max(1, Math.floor(container.clientHeight * 0.75));
        for (let step = 0; step < 1000; step += 1) {
            const loadedButton = reader.findYoksisAuditRecordButton(rootDocument, entry);
            if (loadedButton?.isConnected) return loadedButton;
            await waitForList(rootDocument, () => areVisibleRowsFilled(container), REPEATED_ROWS_TIMEOUT_MS);
            const button = reader.findYoksisAuditRecordButton(rootDocument, entry);
            if (button?.isConnected) return button;
            const maxScrollTop = getMaxScrollTop(container);
            if (container.scrollTop >= maxScrollTop) break;
            await scrollListTo(rootDocument, container, Math.min(maxScrollTop, container.scrollTop + stepSize));
        }
        container.scrollTop = originalScrollTop;
        container.dispatchEvent(new rootDocument.defaultView.Event('scroll', { bubbles: true }));
        return null;
    }

    function observeAccessibleRoots(observer, rootDocument) {
        const docs = typeof reader.getAccessibleDocuments === 'function'
            ? reader.getAccessibleDocuments(rootDocument)
            : [rootDocument];
        for (const doc of docs) {
            if (doc?.documentElement) {
                observer.observe(doc.documentElement, {
                    attributes: true,
                    childList: true,
                    characterData: true,
                    subtree: true
                });
            }
        }
    }

    function waitForSelectedIdentity(rootDocument, expectedIdentity, timeoutMs = SELECTION_TIMEOUT_MS) {
        return new Promise((resolve) => {
            const Observer = rootDocument.defaultView?.MutationObserver || globalThis.MutationObserver;
            if (!Observer || !rootDocument.documentElement) {
                resolve(false);
                return;
            }
            let finished = false;
            const observer = new Observer(check);
            const timer = setTimeout(() => finish(false), timeoutMs);
            function finish(matches) {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                observer.disconnect();
                resolve(matches);
            }
            function check() {
                const selected = reader.readSelectedAuditIdentity(rootDocument);
                if (selected.applicationNumber === expectedIdentity.applicationNumber
                    && selected.studentNumber === expectedIdentity.studentNumber) finish(true);
            }
            observeAccessibleRoots(observer, rootDocument);
            check();
        });
    }

    function waitForSelectedRecord(rootDocument, entry, timeoutMs) {
        return new Promise((resolve) => {
            const Observer = rootDocument.defaultView?.MutationObserver || globalThis.MutationObserver;
            if (!Observer || !rootDocument.documentElement) {
                resolve({ status: 'unreadable', reason: 'page-observer-unavailable' });
                return;
            }

            let finished = false;
            const observer = new Observer(() => check());
            const timer = setTimeout(() => {
                const result = reader.readSelectedYoksisAuditRecord(rootDocument, entry);
                if (result.status === 'verified') finish(result);
                else if (result.status === 'unreadable') finish(result);
                else finish({ status: 'unreadable', reason: 'identity-mismatch' });
            }, timeoutMs);

            function finish(result) {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                observer.disconnect();
                resolve(result);
            }

            function check() {
                const result = reader.readSelectedYoksisAuditRecord(rootDocument, entry);
                if (result.status === 'verified'
                    || (result.status === 'unreadable' && ![
                        'application-status-missing',
                        'identity-fields-incomplete',
                        'missing-documents-section-not-found',
                        'missing-documents-table-empty'
                    ].includes(result.reason))) {
                    finish(result);
                }
            }

            observeAccessibleRoots(observer, rootDocument);
            check();
        });
    }

    async function startYoksisDocumentAudit(scanId, rootDocument, emitEvent, targetEntries) {
        if (!isValidScanId(scanId) || typeof emitEvent !== 'function') {
            return { status: 'rejected', completed: 0, remaining: 0, reason: 'invalid-scan-request' };
        }
        if (targetEntries !== undefined && !isValidTargetEntries(targetEntries)) {
            return { status: 'rejected', completed: 0, remaining: 0, reason: 'invalid-target-list' };
        }
        if (activeScans.has(scanId)) {
            return { status: 'rejected', completed: 0, remaining: 0, reason: 'scan-already-active' };
        }

        const scan = { stopRequested: false };
        activeScans.set(scanId, scan);
        let completed = 0;
        let remaining = 0;
        let total = 0;
        let completionStatus = 'complete';
        let initialSelectionRestored = null;
        const initialSelection = reader.readSelectedAuditIdentity(rootDocument);
        const initialListContainer = findScrollableListContainer(rootDocument);
        const initialListScrollTop = initialListContainer?.scrollTop ?? null;

        try {
            const queue = await collectYoksisAuditQueueAcrossInnerScroll(rootDocument, targetEntries, {
                shouldStop: () => scan.stopRequested
            });
            let entries = queue.entries;
            if (targetEntries) {
                entries = targetEntries.map((target) => queue.entries.find((entry) => (
                    entry.applicationNumber === target.applicationNumber
                    && entry.studentNumber === target.studentNumber
                )));
                if (entries.some((entry) => !entry) || queue.reason === 'duplicate-identity-conflict') {
                    return {
                        status: 'incomplete', completed: 0, remaining: targetEntries.length,
                        reason: queue.reason === 'duplicate-identity-conflict' ? queue.reason : 'retry-target-not-found'
                    };
                }
            } else if (queue.status !== 'complete') {
                completionStatus = 'incomplete';
            }
            total = entries.length;
            if (total === 0) {
                emitEvent({ type: 'progress', completed, total, remaining, status: 'queue-incomplete' });
                return { status: 'incomplete', completed, remaining, reason: queue.reason || 'empty-queue' };
            }

            if (initialListContainer?.isConnected) {
                initialListContainer.scrollTop = 0;
                initialListContainer.dispatchEvent(new rootDocument.defaultView.Event('scroll', { bubbles: true }));
                await waitForNextPaint(rootDocument);
            }

            emitEvent({ type: 'progress', completed, total, remaining: total, status: 'running' });
            for (let index = 0; index < entries.length; index += 1) {
                if (scan.stopRequested) {
                    if (completionStatus !== 'incomplete') completionStatus = 'stopped';
                    remaining = entries.length - index;
                    break;
                }

                const entry = entries[index];
                const button = await findRecordButtonThroughScroll(rootDocument, entry)
                    || await findRecordButtonThroughScroll(rootDocument, entry, true);
                let result;
                if (!button?.isConnected) {
                    result = { status: 'unreadable', reason: 'record-control-not-found' };
                } else {
                    button.click();
                    result = await waitForSelectedRecord(rootDocument, entry, SELECTION_TIMEOUT_MS);
                    if (result.status === 'identity-mismatch') {
                        result = { status: 'unreadable', reason: 'identity-mismatch' };
                    }
                }

                completed += 1;
                emitEvent({ type: 'record', index: index + 1, total, entry, result });
                emitEvent({
                    type: 'progress',
                    completed,
                    total,
                    remaining: total - completed,
                    status: 'running'
                });
            }

            const originalEntry = queue.entries.find((entry) => (
                entry.applicationNumber === initialSelection.applicationNumber
                && entry.studentNumber === initialSelection.studentNumber
            ));
            if (originalEntry) {
                const currentSelection = reader.readSelectedAuditIdentity(rootDocument);
                if (currentSelection.applicationNumber === originalEntry.applicationNumber
                    && currentSelection.studentNumber === originalEntry.studentNumber) {
                    initialSelectionRestored = true;
                } else {
                    const originalButton = await findRecordButtonThroughScroll(rootDocument, originalEntry, true);
                    if (originalButton?.isConnected) {
                        originalButton.click();
                        initialSelectionRestored = await waitForSelectedIdentity(rootDocument, originalEntry);
                    } else {
                        initialSelectionRestored = false;
                    }
                }
            }
            return {
                status: completionStatus,
                completed,
                remaining,
                ...(initialSelectionRestored === null ? {} : { selectionRestored: initialSelectionRestored })
            };
        } catch {
            remaining = Math.max(0, total - completed);
            return { status: 'failed', completed, remaining, reason: 'scan-failed' };
        } finally {
            if (initialListContainer?.isConnected && initialListScrollTop !== null) {
                initialListContainer.scrollTop = initialListScrollTop;
                initialListContainer.dispatchEvent(new rootDocument.defaultView.Event('scroll', { bubbles: true }));
            }
            activeScans.delete(scanId);
        }
    }

    function requestStopYoksisDocumentAudit(scanId) {
        const scan = activeScans.get(scanId);
        if (!scan) return false;
        scan.stopRequested = true;
        return true;
    }

    function sendAuditEvent(command, event) {
        chrome.runtime.sendMessage({
            source: 'YOKSIS_DOCUMENT_AUDIT',
            action: `YOKSIS_DOCUMENT_AUDIT_${event.type.toUpperCase()}`,
            requestId: command.requestId,
            scanId: command.scanId,
            portalTabId: command.portalTabId,
            data: event
        }, () => void chrome.runtime.lastError);
    }

    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage && location.hostname === 'yoksis.yok.gov.tr' && window === window.top) {
        chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
            // Service-worker messages have no tab or frameId; only the background routes audit commands.
            if (sender.id !== chrome.runtime.id || sender.tab || !isValidScanId(request?.scanId)) return false;
            if (request.action === 'YOKSIS_DOCUMENT_AUDIT_CHECK') {
                void checkYoksisDocumentAuditReadiness(document).then(sendResponse)
                    .catch(() => sendResponse({ ready: false, queueCount: 0, reason: 'readiness-check-failed' }));
                return true;
            }
            if (request.action === 'YOKSIS_DOCUMENT_AUDIT_STOP') {
                sendResponse({ success: requestStopYoksisDocumentAudit(request.scanId) });
                return false;
            }
            if (request.action !== 'YOKSIS_DOCUMENT_AUDIT_START'
                || !Number.isInteger(request.portalTabId)
                || typeof request.requestId !== 'string'
                || (request.entries !== undefined && !isValidTargetEntries(request.entries))) return false;

            sendResponse({ success: true, scanId: request.scanId });
            void startYoksisDocumentAudit(request.scanId, document, (event) => sendAuditEvent(request, event), request.entries)
                .then((result) => sendAuditEvent(request, { type: 'complete', ...result }));
            return false;
        });
    }

    globalThis.YoksisDocumentAuditController = Object.freeze({
        checkYoksisDocumentAuditReadiness,
        collectYoksisAuditQueueAcrossInnerScroll,
        isActive: () => activeScans.size > 0,
        startYoksisDocumentAudit,
        requestStopYoksisDocumentAudit
    });
})();
