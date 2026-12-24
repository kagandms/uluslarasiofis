import { escapeHtml } from './html.js';

// A little longer than the CSS transition: closing must finish even if no end event ever arrives.
const CLOSE_FALLBACK_MS = 280;
const STEP_ANIMATION = { duration: 200, easing: 'ease' };

let dialogCount = 0;

function allowsMotion(view) {
    return Boolean(view.matchMedia?.('(prefers-reduced-motion: no-preference)').matches);
}

function isOutside(element, { clientX, clientY }) {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return clientX < left || clientX > right || clientY < top || clientY > bottom;
}

/**
 * Opens a labelled native modal dialog with a fixed header, a message line and a scrolling body.
 *
 * @param {Document} doc
 * @param {{ title: string, guard?: () => string, returnFocus?: () => HTMLElement | null }} options
 *   `guard` applies to every step, in addition to the guard of the step itself.
 *   `returnFocus` is resolved on close because the opening button may have been rendered again.
 */
export function openDialog(doc, { title, guard: dialogGuard, returnFocus }) {
    const view = doc.defaultView;
    dialogCount += 1;
    const titleId = `work-hours-dialog-title-${dialogCount}`;
    const element = doc.createElement('dialog');
    element.className = 'work-hours-dialog';
    element.setAttribute('aria-labelledby', titleId);
    element.innerHTML = `<div class="work-hours-dialog-frame"><header class="work-hours-dialog-header"><h3 id="${titleId}">${escapeHtml(title)}</h3><button class="work-hours-dialog-x" type="button" data-dialog-close aria-label="Kapat"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"></path></svg></button></header><p class="work-hours-dialog-status" data-dialog-status role="status" aria-live="polite"></p><div class="work-hours-dialog-leave" data-dialog-leave role="group" aria-label="Kaydedilmemiş değişiklik" hidden><span data-leave-text role="alert"></span><button class="btn btn-danger" type="button" data-leave-confirm>Kaydetmeden çık</button><button class="btn btn-outline" type="button" data-leave-cancel>Devam et</button></div><div class="work-hours-dialog-body" data-dialog-content></div></div>`;
    const content = element.querySelector('[data-dialog-content]');
    const status = element.querySelector('[data-dialog-status]');
    const leave = element.querySelector('[data-dialog-leave]');
    let isBusy = false;
    let isClosing = false;
    let closeGuard = null;
    let focusBeforeLeave = null;

    const finish = () => {
        if (!element.isConnected) return;
        if (typeof element.close === 'function' && element.open) element.close();
        element.remove();
        returnFocus?.()?.focus();
    };

    const hideLeave = () => {
        if (leave.hidden) return;
        leave.hidden = true;
        if (focusBeforeLeave?.isConnected) focusBeforeLeave.focus();
    };

    const shell = {
        element,
        content,
        /** @param {'' | 'success' | 'error'} [tone] */
        setStatus(text, tone = '') {
            status.dataset.tone = tone;
            status.textContent = text;
        },
        setTitle(text) {
            element.querySelector('h3').textContent = text;
        },
        /** Replaces the visible step. `guard` returns a message while closing would lose entries. */
        show(html, { guard = null } = {}) {
            const isStepChange = content.childElementCount > 0;
            const oldHeight = element.offsetHeight;
            leave.hidden = true;
            content.innerHTML = html;
            content.scrollTop = 0;
            closeGuard = guard;
            if (!isStepChange || typeof element.animate !== 'function' || !allowsMotion(view)) return;
            element.animate([{ height: `${oldHeight}px` }, { height: `${element.offsetHeight}px` }], STEP_ANIMATION);
            content.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], STEP_ANIMATION);
        },
        close() {
            if (isBusy || isClosing) return;
            isClosing = true;
            element.classList.remove('is-open');
            element.classList.add('is-closing');
            if (!allowsMotion(view)) {
                finish();
                return;
            }
            element.addEventListener('transitionend', (event) => {
                if (event.target === element && event.propertyName === 'opacity') finish();
            });
            view.setTimeout(finish, CLOSE_FALLBACK_MS);
        },
        /** Runs one action at a time, so a double click can never send twice. */
        async run(action) {
            if (isBusy || isClosing) return;
            isBusy = true;
            hideLeave();
            const focused = doc.activeElement;
            const controls = [...element.querySelectorAll('button, input, select')].filter((control) => !control.disabled);
            for (const control of controls) control.disabled = true;
            element.setAttribute('aria-busy', 'true');
            try {
                await action();
            } catch (error) {
                shell.setStatus(error.message || 'İşlem tamamlanamadı. Tekrar deneyin.', 'error');
            } finally {
                isBusy = false;
                element.removeAttribute('aria-busy');
                for (const control of controls) control.disabled = false;
                if (element.isConnected && !element.contains(doc.activeElement)) {
                    (element.contains(focused) ? focused : content.querySelector('button'))?.focus();
                }
            }
        }
    };

    /** Closes at once, or asks first while entries would be lost. */
    const requestClose = () => {
        if (isClosing) return;
        if (isBusy) {
            shell.setStatus('İşlem sürüyor, lütfen bekleyin.');
            return;
        }
        const warning = closeGuard?.() || dialogGuard?.();
        if (!warning) {
            shell.close();
            return;
        }
        if (leave.hidden) focusBeforeLeave = doc.activeElement;
        leave.hidden = false;
        leave.querySelector('[data-leave-text]').textContent = warning;
        leave.querySelector('[data-leave-cancel]').focus();
    };

    element.querySelector('[data-dialog-close]').addEventListener('click', requestClose);
    leave.querySelector('[data-leave-confirm]').addEventListener('click', shell.close);
    leave.querySelector('[data-leave-cancel]').addEventListener('click', hideLeave);
    element.addEventListener('cancel', (event) => {
        event.preventDefault();
        requestClose();
    });
    // Handling the key itself keeps Chromium from force-closing the dialog on a second Escape.
    element.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (leave.hidden) requestClose();
        else hideLeave();
    });
    element.addEventListener('close', finish);

    // Selecting text can start inside and end outside; only a press that also starts outside closes.
    let pressStartedOutside = false;
    element.addEventListener('pointerdown', (event) => {
        pressStartedOutside = event.target === element && isOutside(element, event);
    });
    element.addEventListener('click', (event) => {
        if (event.target === element && pressStartedOutside && isOutside(element, event)) requestClose();
        pressStartedOutside = false;
    });

    // A masked text field would otherwise allow what a real password field does not.
    for (const type of ['copy', 'cut', 'dragstart']) {
        element.addEventListener(type, (event) => {
            if (event.target.matches?.('[data-pin]')) event.preventDefault();
        });
    }

    doc.body.append(element);
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    // Reading the layout makes the browser start from the closed state, so the opening is animated.
    void element.offsetHeight;
    element.classList.add('is-open');
    return shell;
}

/** Attributes that keep browsers and password managers from filling or remembering a field. */
export const NO_AUTOFILL = 'autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-1p-ignore data-bwignore data-lpignore="true" data-form-type="other" data-protonpass-ignore="true"';

/**
 * PIN field. Browsers treat every type=password field as a login and fill the saved user name into the
 * field before it, whatever `autocomplete` says. So this is a text field masked by the browser itself;
 * only a browser that cannot mask text gets a real password field, so the PIN is never readable.
 */
export function renderPinField(doc, id) {
    const canMask = Boolean(doc.defaultView.CSS?.supports?.('-webkit-text-security', 'disc'));
    const kind = canMask ? 'type="text" style="-webkit-text-security:disc"' : 'type="password"';
    return `<label class="work-hours-dialog-field" for="${id}"><span>Şifre</span><input id="${id}" ${kind} name="${id}" inputmode="numeric" ${NO_AUTOFILL} maxlength="64" data-pin></label>`;
}

/** Reads the PIN once and clears the field, so it never outlives the request. */
export function takePin(input) {
    const pin = input.value;
    input.value = '';
    return pin;
}
