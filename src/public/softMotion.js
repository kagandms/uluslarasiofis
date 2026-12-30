/**
 * @fileoverview Short, calm motion for parts that open, close or replace each other. The right state never depends on
 * an animation: without the Web Animations API, with reduced motion or in a hidden tab the change is immediate.
 */

export const SOFT_MOTION = Object.freeze({
    openMs: 300,
    closeMs: 240,
    enterMs: 300,
    // Not the steeper curve of the wizard steps: it covers a third of the way in its first frame, which reads as a jump here.
    easing: 'ease'
});

// A lost `finish` event must not leave a part half open.
const SETTLE_GRACE_MS = 150;

const slides = new WeakMap();
const entrances = new WeakMap();

function canMove(element) {
    const { hidden, defaultView: view } = element.ownerDocument;
    return typeof element.animate === 'function' && element.isConnected && !hidden
        && !view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
}

function readFrame(box) {
    const { opacity, marginTop } = box.ownerDocument.defaultView.getComputedStyle(box);
    return { height: `${box.getBoundingClientRect().height}px`, opacity, marginTop };
}

/** Keeps the lower edge in view while the box grows; the student's own scrolling ends it. */
function followGrowth(box, slide) {
    const view = box.ownerDocument.defaultView;
    let isFollowing = true;
    const stop = () => { isFollowing = false; };
    const step = () => {
        if (!isFollowing) return;
        box.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        if (slides.get(box) === slide) view.requestAnimationFrame(step);
    };
    view.addEventListener('wheel', stop, { passive: true, once: true });
    view.addEventListener('touchmove', stop, { passive: true, once: true });
    slide.cleanups.push(() => {
        view.removeEventListener('wheel', stop);
        view.removeEventListener('touchmove', stop);
    });
    view.requestAnimationFrame(step);
}

/**
 * Opens or closes a box by its height. A box that is still moving turns round from where it is.
 * @param {HTMLElement} box Has no padding or border of its own.
 * @param {boolean} shouldOpen
 * @param {object} options
 * @param {(isShown: boolean) => void} options.setShown Shows or hides the box for good; called at once when it opens and
 *   after the motion when it closes.
 * @param {HTMLElement} options.control Takes the focus when it is inside a box that closes.
 * @param {boolean} [options.shouldFollow] Scrolls as far as needed to show the opening box.
 */
export function slideBox(box, shouldOpen, { setShown, control, shouldFollow = false }) {
    const document = box.ownerDocument;
    const view = document.defaultView;
    const previous = slides.get(box);
    const start = previous ? readFrame(box) : null;
    previous?.stop();
    if (!shouldOpen && box.contains(document.activeElement)) control.focus({ preventScroll: true });
    if (!canMove(box)) {
        setShown(shouldOpen);
        if (shouldOpen && shouldFollow) box.scrollIntoView?.({ block: 'nearest' });
        return;
    }
    if (shouldOpen) setShown(true);
    const open = readFrame(box);
    // The gap of the grid around the box would otherwise appear and go in one jump.
    const gap = Number.parseFloat(view.getComputedStyle(box.parentElement).rowGap) || 0;
    const closed = { height: '0px', opacity: '0', marginTop: `${-gap}px` };
    const duration = shouldOpen ? SOFT_MOTION.openMs : SOFT_MOTION.closeMs;
    box.style.overflow = 'hidden';
    // What is going away is out of reach for the keyboard, a tap and a screen reader at once.
    if (!shouldOpen) box.setAttribute('inert', '');
    const animation = box.animate([start || (shouldOpen ? closed : open), shouldOpen ? open : closed],
        { duration, easing: SOFT_MOTION.easing, fill: 'both' });
    const slide = { cleanups: [] };
    slide.stop = () => {
        slides.delete(box);
        slide.cleanups.forEach((clean) => clean());
        box.style.overflow = '';
        box.removeAttribute('inert');
        animation.cancel();
    };
    const settle = () => {
        if (slides.get(box) !== slide) return;
        if (!shouldOpen) setShown(false);
        slide.stop();
    };
    const settleWhenHidden = () => { if (document.hidden) settle(); };
    const timer = view.setTimeout(settle, duration + SETTLE_GRACE_MS);
    document.addEventListener('visibilitychange', settleWhenHidden);
    slide.cleanups.push(() => view.clearTimeout(timer), () => document.removeEventListener('visibilitychange', settleWhenHidden));
    slides.set(box, slide);
    animation.onfinish = settle;
    if (shouldOpen && shouldFollow) followGrowth(box, slide);
}

/**
 * Makes a `<details>` open and close softly. Everything but the summary moves into one box. While it closes the element
 * keeps `open` and carries `data-closing`, so CSS can show the closed look at once.
 * @param {HTMLDetailsElement} details Complete, with its summary.
 * @returns {HTMLDetailsElement} The same element.
 */
export function softenDetails(details) {
    const summary = details.querySelector('summary');
    const box = details.ownerDocument.createElement('div');
    box.className = 'soft-details-box';
    box.append(...[...details.childNodes].filter((node) => node !== summary));
    details.append(box);
    summary.addEventListener('click', (event) => {
        event.preventDefault();
        const shouldOpen = !details.open || details.hasAttribute('data-closing');
        details.toggleAttribute('data-closing', !shouldOpen);
        slideBox(box, shouldOpen, {
            control: summary,
            setShown(isShown) {
                details.open = isShown;
                details.removeAttribute('data-closing');
            }
        });
    });
    return details;
}

/**
 * For work that blocks the page and would tear an entrance apart.
 * @returns {Promise<void>} Resolves at once when `element` is not coming in.
 */
export function waitForEntrance(element) {
    if (entrances.get(element)?.playState !== 'running') return Promise.resolve();
    // A timer, not the animation: this one also ends in a hidden tab.
    return new Promise((resolve) => { setTimeout(resolve, SOFT_MOTION.enterMs); });
}

/** Lets new content come in the way the wizard steps do. It is complete and usable from the first moment. */
export function enterSoftly(element) {
    entrances.get(element)?.cancel();
    entrances.delete(element);
    if (!canMove(element)) return;
    // Without a fill the element is simply itself once the motion ends, or if it never runs.
    entrances.set(element, element.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'translateY(0)' }],
        { duration: SOFT_MOTION.enterMs, easing: SOFT_MOTION.easing }));
}
