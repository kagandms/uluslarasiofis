(() => {
    if (window.YknZkForm?.version === '3.4.1') return;
    const confirmedSelections = new WeakMap();
    const attemptedSelections = new Set();
    const COUNTRY_ALIAS_GROUPS = [
        ['afghanistan', 'afganistan'],
        ['albania', 'arnavutluk'],
        ['azerbaijan', 'azerbaycan'],
        ['bosniaandherzegovina', 'bosnahersek'],
        ['bulgaria', 'bulgaristan'],
        ['china', 'cin'],
        ['croatia', 'hirvatistan'],
        ['egypt', 'misir'],
        ['georgia', 'gurcistan'],
        ['greece', 'yunanistan'],
        ['india', 'hindistan'],
        ['iran', 'iran'],
        ['iraq', 'irak'],
        ['kazakhstan', 'kazakistan'],
        ['kyrgyzstan', 'kirgizistan'],
        ['lebanon', 'lubnan'],
        ['libya', 'libya'],
        ['morocco', 'fas'],
        ['nigeria', 'nijerya'],
        ['northmacedonia', 'kuzeymakedonya'],
        ['pakistan', 'pakistan'],
        ['palestine', 'filistin'],
        ['romania', 'romanya'],
        ['russia', 'rusya'],
        ['saudiarabia', 'suudiarabistan'],
        ['somalia', 'somali'],
        ['sudan', 'sudan'],
        ['syria', 'suriye'],
        ['tajikistan', 'tacikistan'],
        ['turkmenistan', 'turkmenistan'],
        ['ukraine', 'ukrayna'],
        ['unitedarabemirates', 'birlesikarapemirlikleri'],
        ['unitedkingdom', 'birlesikkrallik'],
        ['unitedstates', 'amerika'],
        ['uzbekistan', 'ozbekistan'],
        ['yemen', 'yemen'],
        ['zimbabwe', 'zimbabwe']
    ];

    const COUNTRY_FIELDS = Object.freeze({
        nationality: ['Uyruğu', 'Nationality'],
        birthNationality: ['Doğum Uyruğu', 'Birth Nationality'],
        birthCountry: ['Doğum Yeri Ülkesi', 'Birth Country', 'Born Country'],
        issuerCountry: ['Belgeyi Veren Ülke', 'Document Issuing Country'],
        documentType: ['Belge Türü']
    });

    function normalizeLabel(value) {
        return String(value || '').toLocaleLowerCase('tr-TR').normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').trim();
    }

    function normalizeCompact(value) {
        return normalizeLabel(value)
            .replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
            .replace(/[^a-z0-9]/g, '');
    }

    function isElementVisible(control) {
        if (!control?.isConnected) return false;
        for (let ancestor = control; ancestor; ancestor = ancestor.parentElement) {
            const style = ancestor.ownerDocument?.defaultView?.getComputedStyle?.(ancestor);
            if (ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true'
                || style?.display === 'none' || style?.visibility === 'hidden') return false;
        }
        return true;
    }

    function isVisible(control) {
        return Boolean(control && !control.disabled && isElementVisible(control));
    }

    function collectDocuments(root = document) {
        const documents = [root];
        for (const frame of root.querySelectorAll('iframe, frame')) {
            try {
                if (frame.contentDocument) documents.push(...collectDocuments(frame.contentDocument));
            } catch { /* Cross-origin frames are outside the permitted target form. */ }
        }
        return documents;
    }

    function findZkWidget(element, targetWindow) {
        if (!element || !targetWindow?.zk?.Widget?.$) return null;
        for (let current = element, depth = 0; current && depth < 6; current = current.parentElement, depth += 1) {
            try {
                const widget = targetWindow.zk.Widget.$(current);
                if (widget) return widget;
            } catch { /* Continue walking ancestors */ }
        }
        const nested = element.querySelector?.('table.z-button, .z-button, button, input');
        if (nested) {
            try {
                return targetWindow.zk.Widget.$(nested);
            } catch { /* Ignore */ }
        }
        return null;
    }

    function resolveButtonRoot(candidate) {
        return candidate?.querySelector?.('table.z-button')
            || candidate?.closest('table.z-button')
            || candidate?.closest('button, input[type="button"], input[type="submit"], .z-button, .z-toolbarbutton, .z-button-os, .form-btn, a, [role="button"]')
            || candidate?.closest('[class*="z-button"]:not([class*="z-button-"])')
            || candidate;
    }

    function findAcceptanceControls(expectedCode = '') {
        const inputSelector = 'input:not([type="button"]):not([type="submit"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"])';
        const clickableSelector = 'button, a, input[type="button"], input[type="submit"], [role="button"], .z-button, .z-toolbarbutton, [class*="z-button"]';
        const expectedNorm = normalizeCompact(expectedCode);
        for (const targetDocument of collectDocuments()) {
            const targetWindow = targetDocument.defaultView;
            if (!targetWindow) continue;
            const inputs = Array.from(targetDocument.querySelectorAll(inputSelector)).filter((input) => !input.readOnly && isVisible(input));
            let idInput = expectedNorm
                ? inputs.find((input) => !input.closest('.z-grid-body, .z-listbox-body') && normalizeCompact(input.value) === expectedNorm)
                : null;
            if (!idInput) {
                idInput = inputs.find((input) => {
                    if (input.closest('.z-grid-body, .z-listbox-body')) return false;
                    const meta = normalizeCompact([input.placeholder, input.getAttribute('placeholder'), input.title, input.name, input.id, input.labels?.[0]?.textContent].join(' '));
                    const isChdextr = /(?:-|_)chdextr$/i.test(input.id || '');
                    return (isChdextr || meta.includes('kabul')) && !meta.includes('pasaport') && !meta.includes('tc') && !meta.includes('dogum') && !meta.includes('tarih');
                });
            }
            if (!idInput) {
                const textNodes = targetDocument.querySelectorAll('span, td, div, label, b, strong, th, p, a, legend, caption, .z-caption, .z-groupbox-header');
                for (const node of textNodes) {
                    if (node.children.length > 3 || !isVisible(node)) continue;
                    const txt = normalizeCompact(node.innerText || node.textContent || '');
                    if (!txt.includes('kabul') || txt.includes('kabultarih')
                        || (!txt.includes('id') && !txt.includes('sorgula') && !txt.includes('mektup') && !txt.includes('kod') && !txt.includes('no'))) {
                        continue;
                    }
                    const td = node.closest('td');
                    if (td?.nextElementSibling) {
                        const siblingInput = Array.from(td.nextElementSibling.querySelectorAll(inputSelector)).find((input) => !input.readOnly && isVisible(input));
                        if (siblingInput) {
                            idInput = siblingInput;
                            break;
                        }
                    }
                    const box = node.closest('.z-groupbox, .z-panel, fieldset, table, form, div.z-window') || node.parentElement;
                    if (box) {
                        const boxInput = Array.from(box.querySelectorAll(inputSelector)).find((input) => {
                            if (input.readOnly || !isVisible(input)) return false;
                            const meta = normalizeCompact([input.placeholder, input.getAttribute('placeholder'), input.title, input.name, input.id].join(' '));
                            return !meta.includes('pasaport') && !meta.includes('tc') && !meta.includes('dogum') && !meta.includes('tarih');
                        });
                        if (boxInput) {
                            idInput = boxInput;
                            break;
                        }
                    }
                }
            }
            if (!idInput) {
                for (const row of targetDocument.querySelectorAll('tr, .z-row, .form-row, .z-hbox, .z-vbox')) {
                    if (!isVisible(row)) continue;
                    const text = normalizeCompact(row.textContent || '');
                    if (!text.includes('kabul') || !text.includes('id') || text.includes('tarih')) continue;
                    idInput = Array.from(row.querySelectorAll(inputSelector)).find((input) => !input.readOnly && isVisible(input)) || null;
                    if (idInput) break;
                }
            }
            if (!idInput) continue;

            const scoreButton = (candidate) => {
                if (!isVisible(candidate) || candidate.closest('.z-menu, .z-menuitem, .z-menu-item, .z-menupopup, .z-caption, .z-tab, nav')) return -1;
                const root = resolveButtonRoot(candidate);
                if (!isVisible(root)) return -1;
                const text = normalizeCompact(root.innerText || root.textContent || root.value || root.getAttribute?.('aria-label') || root.getAttribute?.('title') || '');
                if (!text || text.length > 60 || text.includes('pasaport') || text.includes('belge') || text.includes('tckimlik')
                    || text.includes('temizle') || text.includes('kaydet') || text.includes('iptal') || text.includes('vazgec')) return -1;
                const hasKabul = text.includes('kabul');
                if (!hasKabul) return -1;
                const hasAra = text.includes('ara');
                const hasSorgula = text.includes('sorgula');
                const hasGetir = text.includes('getir');
                if (!hasAra && !hasSorgula && !hasGetir) return -1;
                let score = 0;
                if (hasKabul && hasAra) score += 220;
                else if (hasKabul && (hasSorgula || hasGetir)) score += 180;
                else if (hasKabul) score += 100;
                if (text.includes('mektup')) score += 30;
                if (text.includes('id')) score += 20;
                if (root.tagName !== 'A') score += 25;
                if (idInput.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING) score += 30;
                return score;
            };

            let searchBtn = null;
            let bestScore = 0;
            const rowScope = idInput.closest('tr, .z-row, .form-row, .z-hbox, .z-vbox');
            if (rowScope) {
                for (let sib = rowScope, hop = 0; sib && hop < 4; sib = sib.nextElementSibling, hop += 1) {
                    for (const candidate of sib.querySelectorAll(clickableSelector)) {
                        const score = scoreButton(candidate);
                        if (score > bestScore) {
                            bestScore = score;
                            searchBtn = resolveButtonRoot(candidate);
                        }
                    }
                    if (bestScore >= 200) break;
                }
            }
            for (let scope = rowScope || idInput.parentElement, depth = 0;
                scope && scope !== targetDocument.body && depth < 12 && bestScore < 200; scope = scope.parentElement, depth += 1) {
                for (const candidate of scope.querySelectorAll(clickableSelector)) {
                    const score = scoreButton(candidate);
                    if (score > bestScore) {
                        bestScore = score;
                        searchBtn = resolveButtonRoot(candidate);
                    }
                }
            }
            if (!searchBtn) {
                for (const candidate of targetDocument.querySelectorAll(clickableSelector)) {
                    const score = scoreButton(candidate);
                    if (score >= 180 && score > bestScore) {
                        bestScore = score;
                        searchBtn = resolveButtonRoot(candidate);
                    }
                }
            }
            return { idInput, searchBtn, targetWindow };
        }
        return null;
    }

    function findResetControl() {
        const clickableSelector = 'button, .z-button, [class*="z-button"], a, input[type="button"], [role="button"], table.z-button';
        for (const targetDocument of collectDocuments()) {
            const targetWindow = targetDocument.defaultView;
            if (!targetWindow) continue;
            const clickables = Array.from(targetDocument.querySelectorAll(clickableSelector)).filter(isVisible);
            let kaydetBtn = null;
            for (const c of clickables) {
                const txt = normalizeCompact(c.innerText || c.textContent || c.value || c.getAttribute?.('title') || '');
                if (txt === 'kaydet' || txt.startsWith('kaydet')) {
                    kaydetBtn = resolveButtonRoot(c);
                    break;
                }
            }
            if (kaydetBtn) {
                for (let parent = kaydetBtn.parentElement, depth = 0; parent && parent !== targetDocument.body && depth < 8; depth += 1, parent = parent.parentElement) {
                    const parentTxt = normalizeCompact(parent.innerText || parent.textContent || '');
                    if (parentTxt.includes('excel')) break;
                    for (const c of parent.querySelectorAll(clickableSelector)) {
                        if (c === kaydetBtn || kaydetBtn.contains(c) || !isVisible(c)) continue;
                        const cTxt = normalizeCompact(c.innerText || c.textContent || c.value || c.getAttribute?.('title') || '');
                        if (cTxt === 'temizle') {
                            return { resetBtn: resolveButtonRoot(c), targetWindow };
                        }
                    }
                }
            }
            for (const c of clickables) {
                const txt = normalizeCompact(c.innerText || c.textContent || c.value || c.getAttribute?.('title') || '');
                if (txt !== 'temizle' && txt !== 'yenikayit') continue;
                const root = resolveButtonRoot(c);
                let isFilterBar = false;
                for (let anc = root.parentElement, hop = 0; anc && anc !== targetDocument.body && hop < 4; anc = anc.parentElement, hop += 1) {
                    const ancTxt = normalizeCompact(anc.innerText || anc.textContent || '');
                    if (ancTxt.includes('excel') || ancTxt.includes('yil') || ancTxt.includes('ykn')) {
                        isFilterBar = true;
                        break;
                    }
                }
                if (!isFilterBar) {
                    return { resetBtn: root, targetWindow };
                }
            }
        }
        return null;
    }

    function getRadioLabel(radio) {
        const label = radio.labels?.[0] || radio.closest('label')
            || radio.closest('.z-radio')?.querySelector('label, .z-radio-cnt, .z-radio-content');
        return normalizeLabel(label?.textContent || '');
    }

    function getFieldOptions(field) {
        if (field === 'gender') return [['erkek', 'male'], ['kadin', 'female']];
        if (field === 'marital') return [['bekar', 'single'], ['evli', 'married']];
        return [];
    }

    function findRadio(options) {
        const choices = getFieldOptions(options.field);
        const requested = choices.find((labels) => labels.includes(normalizeLabel(options.value)));
        if (!requested) return null;
        const candidates = [];
        for (const targetDocument of collectDocuments()) {
            for (const radio of targetDocument.querySelectorAll('input[type="radio"]')) {
                if (!isVisible(radio) || !requested.includes(getRadioLabel(radio))) continue;
                const scope = radio.closest('.z-radiogroup, tr, .z-row, fieldset');
                if (!scope) continue;
                const labels = Array.from(scope.querySelectorAll('input[type="radio"]')).map(getRadioLabel);
                if (!choices.every((aliases) => labels.some((label) => aliases.includes(label)))) continue;
                const targetWindow = targetDocument.defaultView;
                const widget = targetWindow?.zk?.Widget?.$(radio)
                    || targetWindow?.zk?.Widget?.$(radio.closest('.z-radio'));
                candidates.push({ radio, widget, targetWindow });
            }
        }
        return candidates.length === 1 ? candidates[0] : null;
    }

    function isBusy(targetWindow) {
        if (!targetWindow) return false;
        const zk = targetWindow.zk;
        if (zk?.processing || zk?.mounting || zk?.loading > 0 || targetWindow.zAu?.processing?.()) return true;
        const desktops = Object.values(zk?.Desktop?.all || {});
        // ZK retains deferred, ignorable window events until the next real AU action.
        // Waiting for those events before allowing that action deadlocks serial transfers.
        return desktops.some((desktop) => (targetWindow.zAu?.getAuRequests?.(desktop) || [])
            .some(request => !(request.opts?.defer === true && request.opts?.ignorable === true)));
    }

    function isActivelyProcessing(targetWindow) {
        if (!targetWindow) return false;
        const zk = targetWindow.zk;
        return Boolean(zk?.processing || zk?.mounting || zk?.loading > 0 || targetWindow.zAu?.processing?.());
    }

    function flushDeferredSelections(targetWindow) {
        const au = targetWindow?.zAu;
        if (!au?.sendNow || !au.getAuRequests) return;
        for (const desktop of Object.values(targetWindow.zk?.Desktop?.all || {})) {
            const hasPendingSelection = au.getAuRequests(desktop).some(request =>
                ['onSelect', 'onCheck'].includes(request.name) && request.opts?.defer === true);
            // These important ZK events deliberately wait for another AU request. Our
            // serial response verification must send that existing queue without replaying it.
            if (hasPendingSelection) au.sendNow(desktop);
        }
    }

    function waitForIdle() {
        for (const targetDocument of collectDocuments()) flushDeferredSelections(targetDocument.defaultView);
        if (collectDocuments().every((targetDocument) => !isBusy(targetDocument.defaultView))) {
            return Promise.resolve({ success: true });
        }
        const deadline = Date.now() + 8_000;
        return new Promise((resolve, reject) => {
            const timer = setInterval(() => {
                if (collectDocuments().every((targetDocument) => !isBusy(targetDocument.defaultView))) {
                    clearInterval(timer);
                    resolve({ success: true });
                } else if (Date.now() >= deadline) {
                    clearInterval(timer);
                    reject(new Error('YÖKSİS güncellemesi tamamlanmadı; işlem durduruldu.'));
                }
            }, 25);
        });
    }

    function waitForActiveProcessing(timeoutMs = 2_500) {
        if (collectDocuments().every((targetDocument) => !isActivelyProcessing(targetDocument.defaultView))) {
            return Promise.resolve({ success: true });
        }
        const deadline = Date.now() + timeoutMs;
        return new Promise((resolve) => {
            const timer = setInterval(() => {
                if (collectDocuments().every((targetDocument) => !isActivelyProcessing(targetDocument.defaultView))
                    || Date.now() >= deadline) {
                    clearInterval(timer);
                    resolve({ success: true });
                }
            }, 20);
        });
    }

    // A single MAIN-world owner prevents a fast reset response from causing a second click.
    async function resetStudentForm(options) {
        await waitForIdle();
        const resetKey = `reset:${options.requestId || ''}`;
        if (!options.requestId || attemptedSelections.has(resetKey)) return { success: false, resetPerformed: false };
        const control = findResetControl();
        if (!control) return { success: false, resetPerformed: false };
        const widget = findZkWidget(control.resetBtn, control.targetWindow);
        const observer = widget?.fire ? observeResponse(control.targetWindow) : null;
        attemptedSelections.add(resetKey);
        if (attemptedSelections.size > 100) attemptedSelections.delete(attemptedSelections.values().next().value);
        try {
            if (widget?.fire) widget.fire('onClick', null, { toServer: true });
            if (!widget?.fire) control.resetBtn.click();
            if (observer) await waitForResponse(observer);
            await waitForIdle();
            return { success: true, resetPerformed: true };
        } finally { observer?.dispose(); }
    }

    async function settleAndSyncSearch(options = {}) {
        const isSearchAction = Boolean(options.syncSearchInput || options.triggerSearchClick || options.resetStudentForm || options.kabulId || ('triggerSearchClick' in options));
        if (!isSearchAction) {
            return await waitForIdle();
        }
        await waitForActiveProcessing();

        if (options.resetStudentForm) return await resetStudentForm(options);

        const controls = findAcceptanceControls(options.kabulId);
        if (!controls?.targetWindow?.zk?.Widget?.$) return { success: true };
        const { idInput, searchBtn, targetWindow } = controls;
        const code = String(idInput?.value || options.kabulId || '').trim();
        const inputWidget = findZkWidget(idInput, targetWindow);

        if (options.syncSearchInput && code && inputWidget && inputWidget._value !== code) {
            try {
                if (typeof inputWidget.setValue === 'function') inputWidget.setValue(code);
                inputWidget._value = code;
                inputWidget._lastValue = code;
                if (typeof inputWidget.fire === 'function') {
                    inputWidget.fire('onChange', { value: code }, { toServer: true });
                }
            } catch { /* Ignore widget sync error and continue */ }
            await new Promise((resolve) => setTimeout(resolve, 15));
            await waitForActiveProcessing();
        }

        if (options.triggerSearchClick && searchBtn) {
            const attemptKey = options.requestId ? `search:${options.requestId}` : '';
            if (!attemptKey || !attemptedSelections.has(attemptKey)) {
                let sawResponse = false;
                const listener = { onResponse() { sawResponse = true; } };
                try { targetWindow.zWatch?.listen?.({ onResponse: listener }); } catch { /* Optional */ }
                try {
                    if (!isActivelyProcessing(targetWindow)) {
                        await new Promise((resolve) => setTimeout(resolve, 15));
                    }
                    if (!isActivelyProcessing(targetWindow) && !sawResponse) {
                        if (attemptKey) {
                            attemptedSelections.add(attemptKey);
                            if (attemptedSelections.size > 100) attemptedSelections.delete(attemptedSelections.values().next().value);
                        }
                        if (code && inputWidget) {
                            try {
                                const needsChange = inputWidget._value !== code;
                                if (typeof inputWidget.setValue === 'function') inputWidget.setValue(code);
                                inputWidget._value = code;
                                inputWidget._lastValue = code;
                                if (needsChange && typeof inputWidget.fire === 'function') {
                                    inputWidget.fire('onChange', { value: code }, { toServer: true });
                                }
                            } catch { /* Ignore */ }
                        }
                        const buttonWidget = findZkWidget(searchBtn, targetWindow);
                        if (buttonWidget && typeof buttonWidget.fire === 'function') {
                            buttonWidget.fire('onClick', null, { toServer: true });
                            await new Promise((resolve) => setTimeout(resolve, 20));
                        }
                    }
                } finally {
                    try { targetWindow.zWatch?.unlisten?.({ onResponse: listener }); } catch { /* Optional */ }
                }
                await waitForActiveProcessing();
            }
        }
        return { success: true };
    }

    const DOCUMENT_QUERY_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [class*="z-window"], [class*="z-messagebox"]';
    const DOCUMENT_QUERY_BUTTON_SELECTOR = 'button, a, input[type="button"], input[type="submit"], [role="button"], .z-button, .z-toolbarbutton, [class*="z-button"]';
    const DOCUMENT_QUERY_RESPONSE_TIMEOUT_MS = 30_000;

    /** Finds YÖKSİS's own "moved to the Belge Sorgula section" notice; the innermost matching window wins. */
    function findDocumentQueryNotice() {
        for (const targetDocument of collectDocuments()) {
            const notices = Array.from(targetDocument.querySelectorAll(DOCUMENT_QUERY_DIALOG_SELECTOR)).filter((dialog) => {
                const rawText = dialog.textContent || '';
                if (rawText.length > 2_000) return false;
                const text = normalizeCompact(rawText);
                return text.includes('belgesorgulabolumuneaktarildi')
                    && text.includes('giristarihi') && isElementVisible(dialog);
            });
            const notice = notices.find((dialog) => !notices.some((other) => other !== dialog && dialog.contains(other)));
            if (notice) return { notice, targetWindow: targetDocument.defaultView };
        }
        return null;
    }

    function clickZkButton(button, targetWindow) {
        const widget = findZkWidget(button, targetWindow);
        if (typeof widget?.fire !== 'function') throw new Error('document_query_button_unavailable');
        widget.fire('onClick', null, { toServer: true });
    }

    async function closeDocumentQueryNotice() {
        const found = findDocumentQueryNotice();
        if (!found) return;
        // The message box may keep its buttons beside the text; never look outside the notice's own window.
        let button = null;
        for (let scope = found.notice; scope && !button; scope = scope.parentElement?.closest(DOCUMENT_QUERY_DIALOG_SELECTOR)) {
            if (scope.textContent.length > 2_000) break;
            const candidate = Array.from(scope.querySelectorAll(DOCUMENT_QUERY_BUTTON_SELECTOR)).find((element) => isVisible(element)
                && ['tamam', 'ok', 'kapat'].includes(normalizeCompact(element.textContent || element.value)));
            button = candidate ? resolveButtonRoot(candidate) : null;
        }
        if (!button) throw new Error('document_query_notice_not_closed');
        clickZkButton(button, found.targetWindow);
        const deadline = Date.now() + 8_000;
        while (findDocumentQueryNotice()) {
            if (Date.now() >= deadline) throw new Error('document_query_notice_not_closed');
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        await waitForIdle();
    }

    function findDocumentQueryButton(dateInput) {
        for (let scope = dateInput.parentElement; scope; scope = scope.parentElement) {
            const buttons = new Set(Array.from(scope.querySelectorAll(DOCUMENT_QUERY_BUTTON_SELECTOR))
                .filter((element) => isVisible(element) && !element.closest('.z-caption, .z-tab, .z-menu, .z-menuitem, .z-menupopup, nav, legend')
                    && normalizeCompact(element.textContent || element.value) === 'belgesorgula')
                .map(resolveButtonRoot));
            if (buttons.size === 1) return [...buttons][0];
            if (buttons.size > 1) return null;
        }
        return null;
    }

    /** Covers a label placed above its date box: accepts only the single date box beside the label and the query button. */
    function findStackedDateInput(targetDocument) {
        const labels = Array.from(targetDocument.querySelectorAll('label, span, td, div'))
            .filter((node) => node.childElementCount === 0 && normalizeCompact(node.textContent) === 'ulkeyegiristarihi' && isElementVisible(node));
        if (labels.length !== 1) return null;
        for (let scope = labels[0].parentElement; scope; scope = scope.parentElement) {
            const inputs = Array.from(scope.querySelectorAll('.z-datebox input')).filter(isVisible);
            if (inputs.length > 1) return null;
            if (inputs.length === 1) return findDocumentQueryButton(inputs[0]) ? inputs[0] : null;
        }
        return null;
    }

    function findDocumentQueryControls() {
        const targets = collectDocuments().map((targetDocument) => {
            const dateInput = window.YknFieldTargets?.find?.({
                root: targetDocument, labels: ['Ülkeye Giriş Tarihi'], kind: 'text', wholeDocument: true
            }) || findStackedDateInput(targetDocument);
            return dateInput ? { dateInput, queryButton: findDocumentQueryButton(dateInput), targetWindow: targetDocument.defaultView } : null;
        }).filter(Boolean);
        return targets.length === 1 ? targets[0] : null;
    }

    function hasDateError(dateInput) {
        const scope = dateInput.closest('td, .z-cell') || dateInput.closest('.z-datebox') || dateInput.parentElement;
        return dateInput.getAttribute('aria-invalid') === 'true' || /invalid/.test(dateInput.className)
            || Boolean(scope?.querySelector('.z-errorbox, [aria-invalid="true"]'));
    }

    async function writeDocumentQueryDate(target, isoDate) {
        const widget = findZkWidget(target.dateInput, target.targetWindow);
        if (typeof widget?.fire !== 'function') throw new Error('document_query_date_unavailable');
        const [year, month, day] = isoDate.split('-');
        const format = String(widget.getFormat?.() || '');
        const dayFirstSeparator = format.match(/^d{1,2}([./-])M{1,2}\1y{4}$/)?.[1];
        const separator = dayFirstSeparator || '.';
        const text = [day, month, year].join(separator);
        const observer = observeResponse(target.targetWindow);
        try {
            Object.getOwnPropertyDescriptor(target.targetWindow.HTMLInputElement.prototype, 'value').set.call(target.dateInput, text);
            // Unlike the student form writer, the widget's own parser stays intact: staff may still correct this date by hand.
            const parsed = widget.coerceFromString_?.(text);
            if (parsed?.error) throw new Error('document_query_date_rejected');
            // The official date must be read back as the same day; an unverifiable format stops instead of guessing.
            const isDate = typeof parsed?.getFullYear === 'function';
            const isSameDay = isDate && parsed.getFullYear() === Number(year)
                && parsed.getMonth() + 1 === Number(month) && parsed.getDate() === Number(day);
            if (isDate ? !isSameDay : Boolean(format && !dayFirstSeparator)) throw new Error('document_query_date_rejected');
            if (parsed) widget._value = parsed;
            widget.fire('onChange', { value: text, rawValue: text, start: text.length }, { toServer: true });
            flushDeferredSelections(target.targetWindow);
            await waitForResponse(observer, 8_000, 'document_query_date_no_response');
            await waitForIdle();
        } finally { observer.dispose(); }
        return text;
    }

    /**
     * Closes the YÖKSİS notice, enters the last entry date and presses "Belge Sorgula" exactly once per request.
     * It never fills the date from another source and never touches "Kaydet".
     */
    async function submitDocumentQuery(options) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(options.entryDate || '') || typeof options.requestId !== 'string' || !options.requestId) {
            throw new Error('document_query_bad_input');
        }
        const attemptKey = `documentQuery:${options.requestId}`;
        if (attemptedSelections.has(attemptKey)) throw new Error('document_query_already_sent');
        await waitForIdle();
        await closeDocumentQueryNotice();
        const target = findDocumentQueryControls();
        if (!target) throw new Error('document_query_date_missing');
        if (!target.queryButton) throw new Error('document_query_button_missing');
        const text = await writeDocumentQueryDate(target, options.entryDate);
        // ZK may replace the nodes after onChange; click only the current button next to the retained date.
        const current = findDocumentQueryControls();
        if (!current?.queryButton) throw new Error('document_query_button_missing');
        if (current.dateInput.value !== text || hasDateError(current.dateInput)) throw new Error('document_query_date_rejected');
        const observer = observeResponse(current.targetWindow);
        attemptedSelections.add(attemptKey);
        if (attemptedSelections.size > 100) attemptedSelections.delete(attemptedSelections.values().next().value);
        try {
            clickZkButton(current.queryButton, current.targetWindow);
            await waitForResponse(observer, DOCUMENT_QUERY_RESPONSE_TIMEOUT_MS, 'document_query_no_response');
            await waitForIdle();
        } finally { observer.dispose(); }
        return { success: true };
    }

    function observeResponse(targetWindow) {
        if (!targetWindow.zWatch?.listen || !targetWindow.zWatch?.unlisten) {
            throw new Error('YÖKSİS sunucu yanıtı doğrulanamıyor.');
        }
        let hasResponse = false;
        const listener = { onResponse() { hasResponse = true; } };
        targetWindow.zWatch.listen({ onResponse: listener });
        return {
            hasResponse: () => hasResponse,
            dispose: () => targetWindow.zWatch.unlisten({ onResponse: listener })
        };
    }

    function waitForResponse(
        observer,
        timeoutMs = 8_000,
        errorMessage = 'YÖKSİS seçimi sunucu yanıtıyla doğrulanamadı.'
    ) {
        if (observer.hasResponse()) return Promise.resolve();
        const deadline = Date.now() + timeoutMs;
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            let unsubscribe = null;
            const finish = (callback) => {
                if (settled) return;
                settled = true;
                if (timer !== null) clearInterval(timer);
                unsubscribe?.();
                callback();
            };
            const check = () => {
                if (observer.hasResponse()) {
                    finish(resolve);
                } else if (Date.now() >= deadline) {
                    finish(() => reject(new Error(errorMessage)));
                }
            };
            timer = setInterval(check, 25);
            unsubscribe = observer.subscribe?.(check) || null;
        });
    }

    async function setGocnetPhone(options) {
        if (!/^\d{7,10}$/.test(options.phoneNational || '') || typeof options.requestId !== 'string'
            || options.requestId.length < 1 || options.requestId.length > 128) throw new Error('GöçNet telefonu doğrulanamadı.');
        await waitForIdle();
        const targets = collectDocuments().flatMap((targetDocument) => Array.from(
            targetDocument.querySelectorAll('input[placeholder="5XXXXXXXXX"][maxlength="10"]'))
            .filter((input) => isVisible(input) && !input.readOnly)
            .map((input) => ({ input, targetWindow: targetDocument.defaultView })));
        if (targets.length !== 1) throw new Error('GöçNet telefon alanı tekil değil.');
        const target = targets[0];
        const widget = findZkWidget(target.input, target.targetWindow);
        if (!widget?.setValue || !widget?.fire) throw new Error('GöçNet telefon alanının ZK bileşeni bulunamadı.');
        const observer = observeResponse(target.targetWindow);
        try {
            widget.setValue(options.phoneNational);
            widget.fire('onChange', { value: options.phoneNational }, { toServer: true });
            flushDeferredSelections(target.targetWindow);
            await waitForResponse(observer);
            await waitForIdle();
        } finally { observer.dispose(); }
        return { success: target.input.value === options.phoneNational && widget.getValue?.() === options.phoneNational,
            verified: target.input.value === options.phoneNational && widget.getValue?.() === options.phoneNational };
    }

    const GOCNET_HEADING_SELECTOR = 'h1, h2, h3, h4, h5, legend, .z-caption, .z-groupbox-legend';

    // GöçNet geçmiş sorgusu başarısız olduğunda kişisel veri veya URL içermeyen kısa özet üretir.
    function summarizeGocnetQueryContext(documents) {
        let headingCount = 0;
        let listboxCount = 0;
        let hasScreenHeading = false;
        for (const targetDocument of documents) {
            const visibleHeadings = Array.from(targetDocument.querySelectorAll(GOCNET_HEADING_SELECTOR)).filter(isVisible);
            headingCount += visibleHeadings.filter((heading) =>
                normalizeCompact(heading.textContent).startsWith('kayitliikametislemlerilistesi')).length;
            if (!hasScreenHeading && visibleHeadings.some((heading) =>
                normalizeCompact(heading.textContent).startsWith('ikametiznibasvurubelgeleriningocneteiletilmesi'))) {
                hasScreenHeading = true;
            }
            listboxCount += targetDocument.querySelectorAll('.z-listbox').length;
        }
        return {
            documentCount: documents.length,
            headingCount,
            listboxCount,
            hasScreenHeading,
            summary: `belge: ${documents.length}, başlık: ${headingCount}, liste: ${listboxCount}, ekran başlığı: ${hasScreenHeading ? 'var' : 'yok'}`
        };
    }

    const STUDENT_NUMBER_PATTERN = /^[A-Za-z0-9_-]{4,32}$/;

    function findGocnetHistorySections(documents) {
        return documents.map((targetDocument) => {
            const headings = Array.from(targetDocument.querySelectorAll(GOCNET_HEADING_SELECTOR))
                .filter((heading) => isVisible(heading)
                    && normalizeCompact(heading.textContent).startsWith('kayitliikametislemlerilistesi'));
            if (headings.length !== 1) return null;
            const hasHistoryHeaders = (list) => Array.from(list.querySelectorAll('.z-listbox-header th'))
                .map((cell) => normalizeCompact(cell.textContent))
                .filter((header) => ['eikametbasvuruno', 'ogrencino', 'gocnetkayitno'].includes(header)).length === 3;
            let section = headings[0];
            let lists = [];
            for (let depth = 0; section && depth < 8; section = section.parentElement, depth += 1) {
                lists = Array.from(section.querySelectorAll('.z-listbox')).filter(hasHistoryHeaders);
                if (lists.length) break;
            }
            if (lists.length !== 1) return null;
            return { targetDocument, section, list: lists[0] };
        }).filter(Boolean);
    }

    async function clearGocnetFilterInput(input, targetWindow) {
        if (!input || !input.value) return;
        const widget = findZkWidget(input, targetWindow);
        if (widget?.setValue && widget?.fire) {
            const observer = observeResponse(targetWindow);
            try {
                widget.setValue('');
                widget.fire('onChange', { value: '' }, { toServer: true });
                flushDeferredSelections(targetWindow);
                await waitForResponse(observer);
                await waitForIdle();
            } finally { observer.dispose(); }
        } else {
            input.value = '';
            if (targetWindow?.Event) {
                input.dispatchEvent(new targetWindow.Event('input', { bubbles: true }));
                input.dispatchEvent(new targetWindow.Event('change', { bubbles: true }));
            }
        }
    }

    async function uncheckGocnetFilterCheckbox(checkbox, targetWindow) {
        if (!checkbox || !checkbox.checked) return;
        const widget = findZkWidget(checkbox, targetWindow);
        if (widget?.setChecked && widget?.fire) {
            const observer = observeResponse(targetWindow);
            try {
                widget.setChecked(false);
                checkbox.checked = false;
                widget.fire('onCheck', { checked: false }, { toServer: true });
                flushDeferredSelections(targetWindow);
                await waitForResponse(observer);
                await waitForIdle();
            } finally { observer.dispose(); }
        } else {
            checkbox.checked = false;
            if (targetWindow?.Event) {
                checkbox.dispatchEvent(new targetWindow.Event('change', { bubbles: true }));
            }
        }
    }

    async function resetGocnetProcessFilter(select, targetWindow) {
        if (!select) return;
        const selectedText = select.options?.[select.selectedIndex]?.textContent || '';
        if (normalizeCompact(selectedText) === 'tumu') return;
        const options = Array.from(select.options || []);
        const tumuOption = options.find((option) => !option.disabled && normalizeCompact(option.textContent) === 'tumu');
        if (!tumuOption) return;
        const widget = findZkWidget(select, targetWindow);
        const previousIndex = select.selectedIndex;
        tumuOption.selected = true;
        select.selectedIndex = options.indexOf(tumuOption);
        if (widget && (widget._doChange || widget.fire)) {
            const observer = observeResponse(targetWindow);
            try {
                if (typeof widget._doChange === 'function') {
                    widget._doChange();
                } else if (typeof widget.fire === 'function') {
                    widget.fire('onSelect', {
                        items: tumuOption.id ? [tumuOption.id] : [],
                        reference: tumuOption.id || null
                    }, { toServer: true });
                }
                if (widget.getSelectedIndex?.() === previousIndex && typeof widget.fire === 'function' && tumuOption.id) {
                    widget.fire('onSelect', { items: [tumuOption.id], reference: tumuOption.id }, { toServer: true });
                }
                flushDeferredSelections(targetWindow);
                await waitForResponse(observer);
                await waitForIdle();
            } finally { observer.dispose(); }
        } else if (targetWindow?.Event) {
            select.dispatchEvent(new targetWindow.Event('input', { bubbles: true }));
            select.dispatchEvent(new targetWindow.Event('change', { bubbles: true }));
        }
    }

    async function queryGocnetRecords(options) {
        if (!/^20\d{2}-\d{2}-\d{5,8}$/.test(options.applicationNumber || '')
            || typeof options.requestId !== 'string' || options.requestId.length < 1 || options.requestId.length > 128) {
            throw new Error('GöçNet sorgu isteği doğrulanamadı.');
        }
        await waitForIdle();
        const documents = collectDocuments();
        const targets = findGocnetHistorySections(documents).map(({ targetDocument, section, list }) => {
            const numbers = Array.from(section.querySelectorAll('input[placeholder="Tüm veya kısmi no..."]')).filter(isVisible);
            const students = Array.from(section.querySelectorAll('input[placeholder="Öğrenci no..."]')).filter(isVisible);
            const processFilters = Array.from(section.querySelectorAll('select')).filter(isVisible);
            const buttons = Array.from(section.querySelectorAll('button.z-button, button, .z-button'))
                .filter((button) => isVisible(button) && normalizeCompact(button.textContent.replace(/^\W+/, '')) === 'kayitlarilistele');
            if (numbers.length !== 1 || students.length !== 1 || students[0].value.trim() || processFilters.length !== 1
                || normalizeCompact(processFilters[0].selectedOptions?.[0]?.textContent) !== 'tumu'
                || buttons.length !== 1 || buttons[0].disabled) {
                return null;
            }
            return { targetDocument, list, number: numbers[0], process: processFilters[0], button: buttons[0] };
        }).filter(Boolean);
        if (targets.length !== 1) {
            const context = summarizeGocnetQueryContext(documents);
            if (context.headingCount === 0) {
                const reasonCode = context.hasScreenHeading ? 'history_section_missing' : 'not_on_gocnet_screen';
                throw new Error(`${reasonCode} (${context.summary})`);
            }
            throw new Error(`GöçNet kayıt listesi belirsiz veya filtreleri kısıtlı. (${context.summary})`);
        }
        const target = targets[0];
        const targetWindow = target.targetDocument.defaultView;
        const numberWidget = findZkWidget(target.number, targetWindow);
        const listButtonWidget = findZkWidget(target.button, targetWindow);
        if (!numberWidget?.setValue || !numberWidget?.fire || !listButtonWidget?.fire || target.number.readOnly) {
            throw new Error('GöçNet ZK filtreleri doğrulanamadı.');
        }
        const filterObserver = observeResponse(targetWindow);
        try {
            numberWidget.setValue(options.applicationNumber);
            numberWidget.fire('onChange', { value: options.applicationNumber }, { toServer: true });
            flushDeferredSelections(targetWindow);
            await waitForResponse(filterObserver);
            await waitForIdle();
        } finally { filterObserver.dispose(); }
        if (target.number.value !== options.applicationNumber || numberWidget.getValue?.() !== options.applicationNumber
            || normalizeCompact(target.process.selectedOptions?.[0]?.textContent) !== 'tumu') {
            throw new Error(`GöçNet filtre değeri sunucuda doğrulanamadı. [input=${target.number.value === options.applicationNumber} widget=${numberWidget.getValue?.() === options.applicationNumber} process=${JSON.stringify(String(target.process.selectedOptions?.[0]?.textContent || '').slice(0, 20))}]`);
        }
        const queryObserver = observeResponse(targetWindow);
        try {
            listButtonWidget.fire('onClick', null, { toServer: true });
            await waitForResponse(queryObserver);
            await waitForIdle();
        } finally { queryObserver.dispose(); }
        return { success: true, freshResponse: queryObserver.hasResponse() };
    }

    async function queryGocnetRecordsByStudent(options) {
        if (!STUDENT_NUMBER_PATTERN.test(options.studentNumber || '')
            || typeof options.requestId !== 'string' || options.requestId.length < 1 || options.requestId.length > 128) {
            throw new Error('bad_input');
        }
        await waitForIdle();
        const documents = collectDocuments();
        const targets = findGocnetHistorySections(documents).map(({ targetDocument, section, list }) => {
            const numbers = Array.from(section.querySelectorAll('input[placeholder="Tüm veya kısmi no..."]')).filter(isVisible);
            const students = Array.from(section.querySelectorAll('input[placeholder="Öğrenci no..."]')).filter(isVisible);
            const names = Array.from(section.querySelectorAll('input[placeholder="Ad, soyad veya ikisi..."]')).filter(isVisible);
            const checkboxes = Array.from(section.querySelectorAll('input[type="checkbox"]')).filter(isVisible);
            const processFilters = Array.from(section.querySelectorAll('select')).filter(isVisible);
            const rawButtons = Array.from(section.querySelectorAll('button.z-button, button, .z-button'))
                .filter((button) => isVisible(button)
                    && normalizeCompact(String(button.textContent || button.value || '').replace(/^[^\p{L}\p{N}]+/u, '')) === 'kayitlarilistele');
            const buttons = rawButtons.filter((candidate) => !rawButtons.some((other) => other !== candidate && other.contains(candidate)));
            if (numbers.length !== 1 || students.length !== 1 || buttons.length !== 1 || buttons[0].disabled) {
                return null;
            }
            return {
                targetDocument,
                list,
                number: numbers[0],
                student: students[0],
                name: names.length === 1 ? names[0] : null,
                checkboxes,
                process: processFilters.length === 1 ? processFilters[0] : null,
                button: buttons[0]
            };
        }).filter(Boolean);
        if (targets.length !== 1) {
            const context = summarizeGocnetQueryContext(documents);
            if (context.headingCount === 0) {
                const reasonCode = context.hasScreenHeading ? 'history_section_missing' : 'not_on_gocnet_screen';
                throw new Error(`${reasonCode} (${context.summary})`);
            }
            throw new Error(`GöçNet kayıt listesi belirsiz veya filtreleri kısıtlı. (${context.summary})`);
        }
        const target = targets[0];
        const targetWindow = target.targetDocument.defaultView;
        const studentWidget = findZkWidget(target.student, targetWindow);
        const listButtonWidget = findZkWidget(target.button, targetWindow);
        if (!studentWidget?.setValue || !studentWidget?.fire || !listButtonWidget?.fire
            || target.student.readOnly || target.number.readOnly) {
            throw new Error('GöçNet ZK filtreleri doğrulanamadı.');
        }

        await clearGocnetFilterInput(target.number, targetWindow);
        if (target.number.value.trim() !== '') {
            throw new Error('GöçNet başvuru numarası filtresi temizlenemedi.');
        }
        if (target.name) {
            await clearGocnetFilterInput(target.name, targetWindow);
        }
        for (const checkbox of target.checkboxes) {
            await uncheckGocnetFilterCheckbox(checkbox, targetWindow);
        }
        if (target.process) {
            await resetGocnetProcessFilter(target.process, targetWindow);
        }

        const filterObserver = observeResponse(targetWindow);
        try {
            studentWidget.setValue(options.studentNumber);
            studentWidget.fire('onChange', { value: options.studentNumber }, { toServer: true });
            flushDeferredSelections(targetWindow);
            await waitForResponse(filterObserver);
            await waitForIdle();
        } finally { filterObserver.dispose(); }
        const widgetValue = typeof studentWidget.getValue === 'function' ? studentWidget.getValue() : options.studentNumber;
        if (target.student.value !== options.studentNumber || widgetValue !== options.studentNumber) {
            throw new Error('form_value_not_retained');
        }
        const queryObserver = observeResponse(targetWindow);
        try {
            listButtonWidget.fire('onClick', null, { toServer: true });
            await waitForResponse(queryObserver);
            await waitForIdle();
        } finally { queryObserver.dispose(); }
        return { success: true, freshResponse: queryObserver.hasResponse() };
    }

    async function selectGocnetRecordRow(options) {
        if (!STUDENT_NUMBER_PATTERN.test(options.studentNumber || '')
            || !/^20\d{2}-\d{2}-\d{5,8}$/.test(options.applicationNumber || '')
            || typeof options.requestId !== 'string' || options.requestId.length < 1 || options.requestId.length > 128) {
            throw new Error('bad_input');
        }
        await waitForIdle();
        const documents = collectDocuments();
        const sections = findGocnetHistorySections(documents);
        if (sections.length !== 1) {
            const context = summarizeGocnetQueryContext(documents);
            if (context.headingCount === 0) {
                const reasonCode = context.hasScreenHeading ? 'history_section_missing' : 'not_on_gocnet_screen';
                throw new Error(`${reasonCode} (${context.summary})`);
            }
            throw new Error(`GöçNet kayıt listesi belirsiz. (${context.summary})`);
        }
        const { targetDocument, list } = sections[0];
        const targetWindow = targetDocument.defaultView;
        const headers = Array.from(list.querySelectorAll('.z-listbox-header th')).map((cell) => normalizeCompact(cell.textContent));
        const studentIndex = headers.indexOf('ogrencino');
        const appIndex = headers.indexOf('eikametbasvuruno');
        if (studentIndex < 0 || appIndex < 0) {
            throw new Error('GöçNet kayıt tablosu sütunları doğrulanamadı.');
        }
        const rows = Array.from(list.querySelectorAll('.z-listbox-body tr.z-listitem')).filter(isVisible);
        const matchingRows = rows.filter((row) => {
            const cells = Array.from(row.querySelectorAll('td'));
            return (cells[studentIndex]?.textContent || '').trim() === options.studentNumber
                && (cells[appIndex]?.textContent || '').trim() === options.applicationNumber;
        });
        if (matchingRows.length !== 1) {
            throw new Error(matchingRows.length === 0 ? 'row_not_found' : 'row_ambiguous');
        }
        const rawButtons = Array.from(matchingRows[0].querySelectorAll('button.z-button, button, .z-button, input[type="button"]'))
            .filter((button) => {
                if (!isVisible(button)) return false;
                const nestedDisabled = Array.from(button.querySelectorAll?.('button, input') || []).some((child) => child.disabled);
                if (button.disabled || nestedDisabled) return false;
                const label = normalizeCompact(String(button.textContent || button.value || '').replace(/^[^\p{L}\p{N}]+/u, ''));
                return label === 'secyukle';
            });
        const buttons = rawButtons.filter((candidate) => !rawButtons.some((other) => other !== candidate && other.contains(candidate)));
        if (buttons.length !== 1) {
            throw new Error('row_select_button_missing');
        }
        const button = buttons[0];
        const widget = findZkWidget(button, targetWindow);
        const observer = observeResponse(targetWindow);
        let dialogObserver = null;
        let dialogAppeared = false;
        let notifyWaiter = null;
        const hasSignal = () => {
            if (!dialogAppeared && hasVisibleFormDialog(targetDocument)) dialogAppeared = true;
            return observer.hasResponse() || dialogAppeared;
        };
        try {
            const Observer = targetWindow.MutationObserver;
            if (Observer && targetDocument?.documentElement) {
                dialogObserver = new Observer(() => {
                    if (hasVisibleFormDialog(targetDocument)) {
                        dialogAppeared = true;
                        notifyWaiter?.();
                    }
                });
                dialogObserver.observe(targetDocument.documentElement, {
                    childList: true, subtree: true, attributes: true
                });
            }
            if (widget?.fire) {
                widget.fire('onClick', null, { toServer: true });
            } else {
                button.click();
            }
            if (hasVisibleFormDialog(targetDocument)) dialogAppeared = true;
            await waitForResponse({
                hasResponse: hasSignal,
                subscribe: (onChange) => {
                    notifyWaiter = onChange;
                    return () => { notifyWaiter = null; };
                }
            }, 30_000, 'form_click_no_response');
            await waitForIdle();
        } finally {
            notifyWaiter = null;
            dialogObserver?.disconnect();
            observer.dispose();
        }
        return { success: true, freshResponse: observer.hasResponse() || dialogAppeared };
    }

    const GOCNET_FORM_BUTTON_SELECTOR = 'button, .z-button, input[type="button"], input[type="submit"]';
    const GOCNET_FORM_INPUT_SELECTOR = 'input:not([type]), input[type="text"]';

    function isGocnetFormQueryButton(button) {
        return isElementVisible(button)
            && normalizeCompact(String(button.textContent || button.value || '').replace(/^\W+/, '')) === 'basvurusorgula';
    }

    function findGocnetFormTargets(documents) {
        const seenScopeInputs = new Set();
        let totalButtons = 0;
        const targets = [];
        for (const targetDocument of documents) {
            const rawButtons = Array.from(targetDocument.querySelectorAll(GOCNET_FORM_BUTTON_SELECTOR))
                .filter(isGocnetFormQueryButton);
            const buttons = rawButtons.filter((candidate) =>
                !rawButtons.some((other) => other !== candidate && other.contains(candidate)));
            totalButtons += buttons.length;
            for (const button of buttons) {
                let scope = null;
                let scopeInputs = [];
                for (let current = button.parentElement, depth = 0; current && depth < 7;
                    current = current.parentElement, depth += 1) {
                    const inputs = Array.from(current.querySelectorAll(GOCNET_FORM_INPUT_SELECTOR))
                        .filter(isElementVisible);
                    if (inputs.length > 0) {
                        scope = current;
                        scopeInputs = inputs;
                        break;
                    }
                }
                if (!scope) continue;
                for (const input of scopeInputs) seenScopeInputs.add(input);
                if (scopeInputs.length !== 1) continue;
                if (!normalizeCompact(scope.textContent).includes('eikametbasvuruno')) continue;
                let hasHeading = false;
                for (let headingScope = scope, headingDepth = 0; headingScope && headingDepth <= 7;
                    headingScope = headingScope.parentElement, headingDepth += 1) {
                    if (normalizeCompact(headingScope.textContent).includes('1eikametbasvurusorgulama')) {
                        hasHeading = true;
                        break;
                    }
                }
                if (hasHeading) targets.push({ targetDocument, input: scopeInputs[0], button });
            }
        }
        return { targets, totalInputs: seenScopeInputs.size, totalButtons };
    }

    function hasVisibleFormDialog(targetDocument) {
        return Array.from(targetDocument?.querySelectorAll?.('[role="dialog"], .z-window-modal') || [])
            .some(isElementVisible);
    }

    async function queryGocnetForm(options) {
        const startedAt = Date.now();
        let valueMs = null;
        let clickMs = null;
        try {
            if (!/^20\d{2}-\d{2}-\d{5,8}$/.test(options.applicationNumber || '')
                || typeof options.requestId !== 'string' || options.requestId.length < 1 || options.requestId.length > 128) {
                throw new Error('bad_input');
            }
            await waitForIdle();
            const documents = collectDocuments();
            if (documents.some(hasVisibleFormDialog)) {
                throw new Error('form_dialog_already_open');
            }
            const { targets, totalInputs, totalButtons } = findGocnetFormTargets(documents);
            if (targets.length === 0) {
                throw new Error(`form_controls_missing (inputs: ${totalInputs}, buttons: ${totalButtons})`);
            }
            if (targets.length > 1) {
                throw new Error(`form_controls_ambiguous (targets: ${targets.length})`);
            }
            const target = targets[0];
            const buttonDisabled = Boolean(target.button.disabled
                || Array.from(target.button.querySelectorAll?.('button, input') || []).some((child) => child.disabled));
            if (target.input.disabled || target.input.readOnly || buttonDisabled) {
                throw new Error('form_controls_disabled');
            }
            const targetWindow = target.targetDocument.defaultView;
            const inputWidget = findZkWidget(target.input, targetWindow);
            const buttonWidget = findZkWidget(target.button, targetWindow);
            if (!inputWidget?.setValue || !inputWidget?.fire || !buttonWidget?.fire) {
                throw new Error('form_zk_widget_missing');
            }
            const valueObserver = observeResponse(targetWindow);
            const valueStartedAt = Date.now();
            try {
                inputWidget.setValue(options.applicationNumber);
                inputWidget.fire('onChange', { value: options.applicationNumber }, { toServer: true });
                flushDeferredSelections(targetWindow);
                await waitForResponse(valueObserver, 30_000, 'form_value_no_response');
                await waitForIdle();
            } finally {
                valueMs = Date.now() - valueStartedAt;
                valueObserver.dispose();
            }
            if (target.input.value !== options.applicationNumber || inputWidget.getValue?.() !== options.applicationNumber) {
                throw new Error('form_value_not_retained');
            }
            const queryObserver = observeResponse(targetWindow);
            let dialogObserver = null;
            let dialogAppeared = false;
            let notifyWaiter = null;
            const hasClickServerSignal = () => {
                if (!dialogAppeared && hasVisibleFormDialog(target.targetDocument)) dialogAppeared = true;
                return queryObserver.hasResponse() || dialogAppeared;
            };
            let clickStartedAt = null;
            try {
                const Observer = targetWindow.MutationObserver;
                if (Observer && target.targetDocument?.documentElement) {
                    dialogObserver = new Observer(() => {
                        if (hasVisibleFormDialog(target.targetDocument)) {
                            dialogAppeared = true;
                            notifyWaiter?.();
                        }
                    });
                    dialogObserver.observe(target.targetDocument.documentElement, {
                        childList: true, subtree: true, attributes: true
                    });
                }
                clickStartedAt = Date.now();
                buttonWidget.fire('onClick', null, { toServer: true });
                if (hasVisibleFormDialog(target.targetDocument)) dialogAppeared = true;
                await waitForResponse({
                    hasResponse: hasClickServerSignal,
                    subscribe: (onChange) => {
                        notifyWaiter = onChange;
                        return () => { notifyWaiter = null; };
                    }
                }, 110_000, 'form_click_no_response');
                await waitForIdle();
            } finally {
                if (clickStartedAt !== null) clickMs = Date.now() - clickStartedAt;
                notifyWaiter = null;
                dialogObserver?.disconnect();
                queryObserver.dispose();
            }
            return { success: true, freshResponse: queryObserver.hasResponse() || dialogAppeared };
        } finally {
            console?.info?.('[YKN][timing] gocnet form', {
                valueMs,
                clickMs,
                totalMs: Date.now() - startedAt
            });
        }
    }

    function isSelectionRetained(target) {
        const group = target?.widget?.getRadiogroup?.();
        const hasSelection = target?.radio.checked && target.widget?.isChecked?.() === true
            && group?.getSelectedItem?.() === target.widget;
        const scope = target?.radio.closest('tr, .z-row, fieldset') || target?.radio.parentElement;
        return Boolean(hasSelection && !scope?.querySelector('.z-errorbox, [aria-invalid="true"]'));
    }

    function commitSelection(target) {
        const group = target.widget?.getRadiogroup?.();
        if (!group?.setSelectedItem || !group.getSelectedItem || !target.widget?.setChecked
            || !target.widget.isChecked || !target.widget.fireOnCheck_) {
            throw new Error('YÖKSİS radio grubu güvenilir biçimde seçilemiyor.');
        }
        group.setSelectedItem(target.widget);
        target.widget.setChecked(true);
        // ZK Radio.fireOnCheck_ performs the framework's normal radio/group notification.
        // https://github.com/zkoss/zk/blob/v9.6.0/zul/src/archive/web/js/zul/wgt/Radio.js
        target.widget.fireOnCheck_(true);
    }

    async function selectRadio(options) {
        await waitForIdle();
        const target = findRadio(options);
        if (!target) return { success: false, verified: false };
        const previous = confirmedSelections.get(target.widget);
        if (previous === options.requestId && options.requestId && isSelectionRetained(target)) {
            return { success: true, verified: true, eventSent: false };
        }
        const attemptKey = `${options.requestId}:${options.field}`;
        if (attemptedSelections.has(attemptKey)) return { success: false, verified: false, eventSent: false };
        const observer = observeResponse(target.targetWindow);
        attemptedSelections.add(attemptKey);
        if (attemptedSelections.size > 100) attemptedSelections.delete(attemptedSelections.values().next().value);
        try {
            commitSelection(target);
            flushDeferredSelections(target.targetWindow);
            await waitForResponse(observer);
            await waitForIdle();
            const refreshed = findRadio(options);
            const verified = isSelectionRetained(refreshed);
            if (verified && options.requestId) confirmedSelections.set(refreshed.widget, options.requestId);
            return { success: verified, verified, eventSent: true };
        } finally { observer.dispose(); }
    }

    function readCountryVariants(value) {
        const normalized = normalizeCompact(value);
        return COUNTRY_ALIAS_GROUPS.find(aliases => aliases.includes(normalized)) || [normalized];
    }

    function findCountryOption(select, value, field) {
        if (field === 'documentType') {
            // Seçenek metninde ek açıklama olabilir; değer yalnız tek bir seçenekte geçiyorsa kabul edilir.
            const matches = Array.from(select.options).filter(option => !option.disabled && option.value
                && normalizeCompact(option.text).includes(normalizeCompact(value).replace(/pasaport$/, '')));
            return matches.length === 1 ? matches[0] : null;
        }
        const variants = readCountryVariants(value).filter(Boolean);
        if (!variants.length) return null;
        const options = Array.from(select.options).filter(option => !option.disabled && option.value && normalizeCompact(option.text));
        const matches = options.filter(option => variants.some(candidate =>
            readCountryVariants(option.text).includes(candidate) || normalizeCompact(option.value) === candidate));
        return matches.length === 1 ? matches[0] : null;
    }

    function findCountry(options) {
        const labels = COUNTRY_FIELDS[options.field];
        if (!labels || !window.YknFieldTargets?.find) return null;
        const candidates = collectDocuments().map(root => window.YknFieldTargets.find({ root, labels, kind: 'select' })).filter(Boolean);
        if (candidates.length !== 1) return null;
        const select = candidates[0];
        const targetWindow = select.ownerDocument.defaultView;
        const widget = targetWindow?.zk?.Widget?.$(select);
        const option = findCountryOption(select, options.value, options.field);
        if (!option || (targetWindow?.zk && widget?.className !== 'zul.sel.Select')) return null;
        return { select, option, widget, targetWindow };
    }

    function hasCountryWidgetSelection(target) {
        if (!target.widget) return true;
        const selectedIndex = target.widget.getSelectedIndex?.();
        let optionIndex = 0;
        for (let child = target.widget.firstChild; child; child = child.nextSibling) {
            const isOption = child.className === 'zul.sel.Option' || (target.targetWindow.zul?.sel?.Option
                && child.$instanceof?.(target.targetWindow.zul.sel.Option));
            if (!isOption) continue;
            if (optionIndex === selectedIndex) return child.uuid === target.option.id;
            optionIndex += 1;
        }
        return false;
    }

    function isCountrySelectionRetained(target) {
        if (!target || target.select.options[target.select.selectedIndex] !== target.option) return false;
        const scope = target.select.closest('td, .z-cell, label') || target.select.parentElement;
        return hasCountryWidgetSelection(target) && !scope?.querySelector('.z-errorbox, [aria-invalid="true"]');
    }

    function commitCountry(target) {
        const { select, option, widget, targetWindow } = target;
        if (widget && (!option.id || !widget._doChange || !widget.getSelectedIndex || !widget.fire)) {
            throw new Error('YÖKSİS ülke seçimi güvenilir biçimde gönderilemiyor.');
        }
        select.value = option.value;
        option.selected = true;
        if (!widget) {
            for (const name of ['input', 'change', 'blur']) select.dispatchEvent(new targetWindow.Event(name, { bubbles: true }));
            return;
        }
        const previousIndex = widget.getSelectedIndex();
        // Use the live Select handler to keep option/widget indices in sync, including hidden options.
        widget._doChange();
        if (widget.getSelectedIndex() === previousIndex) {
            // A DOM selection left by an earlier attempt still needs its first confirmed server event.
            widget.fire('onSelect', { items: [option.id], reference: option.id }, { toServer: true });
        }
    }

    async function selectCountry(options) {
        await waitForIdle();
        const target = findCountry(options);
        if (!target || !options.requestId) return { success: false, verified: false };
        const identity = target.widget || target.select;
        if (confirmedSelections.get(identity) === options.requestId && isCountrySelectionRetained(target)) {
            return { success: true, verified: true, eventSent: false };
        }
        const attemptKey = `${options.requestId}:country:${options.field}`;
        if (attemptedSelections.has(attemptKey)) return { success: false, verified: false, eventSent: false };
        const observer = target.widget ? observeResponse(target.targetWindow) : null;
        attemptedSelections.add(attemptKey);
        if (attemptedSelections.size > 100) attemptedSelections.delete(attemptedSelections.values().next().value);
        try {
            commitCountry(target);
            flushDeferredSelections(target.targetWindow);
            if (observer) await waitForResponse(observer);
            await waitForIdle();
            const refreshed = findCountry(options);
            const verified = isCountrySelectionRetained(refreshed);
            if (verified) {
                confirmedSelections.set(refreshed.widget || refreshed.select, options.requestId);
                attemptedSelections.delete(attemptKey);
            }
            return { success: verified, verified, eventSent: true };
        } finally { observer?.dispose(); }
    }

    async function verifyCountry(options) {
        await waitForIdle();
        const target = findCountry(options);
        const verified = Boolean(target && options.requestId
            && confirmedSelections.get(target.widget || target.select) === options.requestId && isCountrySelectionRetained(target));
        return { success: verified, verified };
    }

    /** Executes a bounded MAIN-world ZK operation without returning student values. */
    async function execute(options) {
        try {
            if (options.action === 'queryGocnetRecords') return await queryGocnetRecords(options);
            if (options.action === 'queryGocnetRecordsByStudent') return await queryGocnetRecordsByStudent(options);
            if (options.action === 'selectGocnetRecordRow') return await selectGocnetRecordRow(options);
            if (options.action === 'queryGocnetForm') return await queryGocnetForm(options);
            if (options.action === 'setGocnetPhone') return await setGocnetPhone(options);
            if (options.action === 'submitDocumentQuery') return await submitDocumentQuery(options);
            if (options.action === 'waitForIdle') return await settleAndSyncSearch(options);
            if (options.action === 'verifyRadio') {
                await waitForIdle();
                const target = findRadio(options);
                const verified = Boolean(target && options.requestId && confirmedSelections.get(target.widget) === options.requestId && isSelectionRetained(target));
                return { success: verified, verified };
            }
            if (options.action === 'selectRadio') return await selectRadio(options);
            if (options.action === 'selectCountry') return await selectCountry(options);
            if (options.action === 'verifyCountry') return await verifyCountry(options);
            return { success: false, verified: false };
        } catch (error) {
            console.warn('[YKN] ZK operation could not be verified.', { action: options.action, errorName: error?.name || 'Error' });
            return { success: false, verified: false, error: ['queryGocnetRecords', 'queryGocnetRecordsByStudent', 'selectGocnetRecordRow', 'queryGocnetForm', 'submitDocumentQuery'].includes(options.action) && typeof error?.message === 'string'
                ? error.message.slice(0, 200) : 'YÖKSİS seçimi veya sunucu güncellemesi doğrulanamadı.' };
        }
    }

    window.YknZkForm = Object.freeze({ version: '3.4.1', execute });
})();
