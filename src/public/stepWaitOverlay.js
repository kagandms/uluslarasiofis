import { createTopi, ensureTopiStyles } from './topiMascot.js';

// Shown only when "Devam et" takes noticeably long, so quick steps never flash it (owner request 2026-12-09).
export const STEP_WAIT_DELAY_MS = 600;

export const STEP_WAIT_MESSAGES = Object.freeze({
    tr: 'Bir saniye, işleminiz devam ediyor…',
    en: 'One moment, we are processing your request…',
    ru: 'Секунду, ваш запрос обрабатывается…',
    tk: 'Bir salym, haýyşyňyz işlenýär…',
    ar: 'لحظة من فضلك، جارٍ معالجة طلبك…'
});

export const HOME_TRANSITION_MESSAGES = Object.freeze({
    tr: 'Ana sayfaya yönlendiriliyorsunuz…',
    en: 'Returning to the home page…',
    ru: 'Переход на главную страницу…',
    tk: 'Baş sahypa geçilýär…',
    ar: 'جارٍ الانتقال إلى الصفحة الرئيسية…'
});

const STYLE_ID ='step-wait-overlay-styles';
const STYLES = `
.step-wait-overlay{position:fixed;inset:0;z-index:1000;display:grid;place-items:center;
  background:rgba(255,255,255,.72);backdrop-filter:blur(2px)}
.step-wait-card{display:grid;justify-items:center;gap:.75rem;padding:1.5rem 1.75rem;max-width:min(22rem,86vw);
  background:#fff;border:1px solid var(--public-burgundy-border,#e2c0c8);border-radius:1rem;
  box-shadow:0 12px 32px rgba(36,27,34,.14);text-align:center}
.step-wait-text{margin:0;font-weight:600;color:var(--public-burgundy,#7e1830);line-height:1.4}
`;

function ensureStyles(document) {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLES;
    document.head.append(style);
}

/**
 * Schedules a centred Topi "one moment" overlay that appears only if the work is still running after the delay.
 * @param {Document} document Page document.
 * @param {string} locale Active UI language.
 * @param {{ delayMs?: number }} [options]
 * @returns {() => void} Call when the work ends; removes the overlay or cancels it before it appears.
 */
export function scheduleStepWaitOverlay(document, locale, { delayMs = STEP_WAIT_DELAY_MS } = {}) {
    const view = document?.defaultView;
    if (!view || !document.body) return () => {};
    let hide = null;
    const timer = view.setTimeout(() => {
        hide = showStepWaitOverlay(document, locale);
    }, delayMs);
    return () => {
        view.clearTimeout(timer);
        hide?.();
        hide = null;
    };
}

/**
 * Shows the centred Topi overlay immediately (no delay).
 * @param {Document} document Page document.
 * @param {string} locale Active UI language.
 * @param {{ message?: string, state?: string }} [options] Custom sentence and Topi state.
 * @returns {() => void} Removes the overlay.
 */
export function showStepWaitOverlay(document, locale, { message, state = 'thinking' } = {}) {
    if (!document?.body) return () => {};
    ensureStyles(document);
    ensureTopiStyles(document);
    const overlay = document.createElement('div');
    overlay.className = 'step-wait-overlay';
    overlay.dataset.stepWaitOverlay = 'true';
    overlay.dir = locale === 'ar' ? 'rtl' : 'ltr';
    const card = document.createElement('div');
    card.className = 'step-wait-card';
    const text = document.createElement('p');
    text.className = 'step-wait-text';
    // Only the sentence is announced; the mascot is decoration.
    text.setAttribute('role', 'status');
    text.setAttribute('aria-live', 'polite');
    text.textContent = message || STEP_WAIT_MESSAGES[locale] || STEP_WAIT_MESSAGES.tr;
    card.append(createTopi(document, { state, size: 72 }), text);
    overlay.append(card);
    document.body.append(overlay);
    return () => overlay.remove();
}
