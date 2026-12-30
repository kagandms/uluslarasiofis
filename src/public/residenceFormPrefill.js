import { getResidenceFormPrefillMessages } from './i18n/residence-form-prefill-messages.js';
import { PILOT_UX_MESSAGES } from './i18n/pilotUxMessages.js';
import { enterSoftly, slideBox, softenDetails, waitForEntrance } from './softMotion.js';
import { createTopi, ensureTopiStyles, setTopiState } from './topiMascot.js';

const FORM_SITE_URL = 'https://e-ikamet.goc.gov.tr';
const EXAMPLE_SMALL_URL = '/guide/residence-form-example-1-small.jpg';
const EXAMPLE_LARGE_URL = '/guide/residence-form-example-1.jpg';
const CODE_LOCATION_URL = '/guide/fingerprint-code-location.jpg';

const PAGE_COUNT = 4;
const MIN_PHOTOS = 2;
const MAX_PDF_MB = 10;
const MAX_PHOTO_MB = 25;
const BYTES_PER_MB = 1024 * 1024;
const PHOTO_TYPES = 'image/jpeg,image/png,image/webp';

const DEFAULT_MINIMUM_WAIT_MS = 1800;
const ESTIMATE_MS = 6000;
const MAX_TIMER_WAIT_MS = 1000;
const PHOTO_CHECK_LIMIT_MS = 3000;
const TOPI_SIZE = 130;
const WIDE_STAGE_PX = 600;

// A shorter wait is not worth a message about the queue.
const QUEUE_NOTICE_MS = 5000;
// "Almost done" is only true for a moment; then the student hears that it takes longer.
const ALMOST_DONE_MS = 8000;

const READ_STAGES = ['opening', 'reading', 'writing'];
const STAGE_BUBBLES = ['bubbleOpening', 'bubbleReading', 'bubbleWriting'];
const REJECTION_KEYS = new Map([
    ['not-form', 'errorNotForm'],
    ['encrypted', 'errorEncrypted'],
    ['corrupt', 'errorCorrupt']
]);

/** Step 1 fields that the form can fill, by input name and in the order of the step. */
export const PREFILL_FIELD_NAMES = Object.freeze([
    'student_number', 'first_name', 'last_name', 'passport_number', 'nationality',
    'date_of_birth', 'student_email', 'student_phone', 'application_type'
]);

function format(template, values) {
    return Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`{${key}}`, String(value)), template);
}

function createElement(document, tag, className = '', text = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
}

function createActionButton(document, action, text, kind = 'secondary') {
    const button = createElement(document, 'button', `application-button application-button-${kind}`, text);
    button.type = 'button';
    button.dataset.action = action;
    return button;
}

function createImage(document, { src, alt, width, height, className }) {
    const image = createElement(document, 'img', className);
    // Set before src, so a picture inside a closed disclosure is not downloaded.
    image.loading = 'lazy';
    image.alt = alt;
    image.width = width;
    image.height = height;
    image.src = src;
    return image;
}

function applyLanguage(element, locale) {
    element.lang = locale;
    element.dir = locale === 'ar' ? 'rtl' : 'ltr';
}

// --- Entry, photo and waiting screens -------------------------------------------------------------------------------

function createFreshState() {
    return { isChooserOpen: false, error: null, photos: [], read: null, mismatch: null };
}

/**
 * State of the form upload. Keep one object while the student is on the upload screens and pass it to every mount:
 * chosen photos and an ongoing read then survive a language change.
 * @param {{ minimumWaitMs?: number, photoCheckLimitMs?: number }} [options] `minimumWaitMs` is the shortest time the waiting
 *   screen stays, so a fast read does not flash; a photo check that takes longer than `photoCheckLimitMs` gives no warning.
 * @returns {object}
 */
export function createResidenceFormIntakeSession({ minimumWaitMs = DEFAULT_MINIMUM_WAIT_MS, photoCheckLimitMs = PHOTO_CHECK_LIMIT_MS } = {}) {
    return {
        ...createFreshState(),
        minimumWaitMs,
        photoCheckLimitMs,
        photoChecks: Promise.resolve(),
        activePhotoCheck: null,
        onReadChange: null,
        onPhotoWarning: null
    };
}

function isPdf(file) {
    return file.type === 'application/pdf' || (!file.type && /\.pdf$/iu.test(file.name));
}

// Some phones give a gallery file without a media type.
function isPhoto(file) {
    return PHOTO_TYPES.split(',').includes(file.type) || (!file.type && /\.(jpe?g|png|webp)$/iu.test(file.name));
}

function detectTouchDevice(view) {
    return Boolean(view?.matchMedia?.('(pointer: coarse)')?.matches);
}

async function openPhotoCropOnDevice(document, options) {
    const { openPhotoCrop } = await import('./photoCropDialog.js');
    return openPhotoCrop(document, options);
}

async function checkPhotoOnDevice(file, options) {
    const { checkPhotoQuality } = await import('./photoQualityCheck.js');
    return checkPhotoQuality(file, options);
}

function stopUnwantedPhotoCheck(session) {
    const active = session.activePhotoCheck;
    if (active && (!session.photos.includes(active.photo) || session.read)) active.controller.abort();
}

/**
 * Checks new photos one after the other, so only one is decoded at a time. Like a read it belongs to the session, so a
 * language change neither stops nor repeats it. A check that fails or takes too long gives no warning.
 * `ready` lets the photo screen come in first: a check holds the page for a moment.
 */
function queuePhotoChecks(session, photos, checkPhoto, document, ready) {
    session.photoChecks = session.photoChecks.then(() => ready);
    const isWanted = (photo) => session.photos.includes(photo) && !session.read;
    for (const photo of photos) {
        session.photoChecks = session.photoChecks.then(async () => {
            if (!isWanted(photo) || photo.isWarningDismissed) return;
            const controller = new AbortController();
            session.activePhotoCheck = { photo, controller };
            let timer;
            const limit = new Promise((resolve) => {
                timer = setTimeout(() => {
                    controller.abort();
                    resolve(null);
                }, session.photoCheckLimitMs);
                controller.signal.addEventListener('abort', () => resolve(null), { once: true });
            });
            try {
                const check = Promise.resolve()
                    .then(() => checkPhoto(photo.file, { document, signal: controller.signal }))
                    .catch(() => null);
                const result = await Promise.race([check, limit]);
                const isBlurred = result === 'blurred' || Boolean(result?.isBlurred);
                if (!isBlurred || !isWanted(photo) || photo.isWarningDismissed) return;
                photo.warning = 'blurred';
                session.onPhotoWarning?.(photo);
            } finally {
                clearTimeout(timer);
                controller.abort();
                if (session.activePhotoCheck?.controller === controller) session.activePhotoCheck = null;
            }
        }).catch(() => {});
    }
}

/** Seconds still shown at this moment; 0 when the expected time is over. */
function readCountdown({ from, startedAt, endsAt }, now) {
    return Math.max(0, Math.ceil(from * (endsAt - now) / (endsAt - startedAt)));
}

/**
 * The pages done so far tell how long the rest takes. The number never goes up: when the rest needs longer, it counts down
 * more slowly. Once the time was over it is not promised again.
 */
function adjustCountdown(scan, now) {
    const { countdown, grantedAt, page, pageCount, pageMs, waitMs } = scan;
    const shown = readCountdown(countdown, now);
    if (shown === 0) {
        scan.isLate = true;
        return;
    }
    // The wait in the queue may have been shorter than expected, so a page never counts as almost nothing.
    const measuredMs = Math.max(pageMs / 4, (now - grantedAt - waitMs) / (page - 1));
    const leftMs = measuredMs * (pageCount - page + 1);
    scan.countdown = { from: Math.min(shown, Math.ceil(leftMs / 1000)), startedAt: now, endsAt: now + leftMs };
}

/** Keeps where the read is. `scan` exists while the office PC reads pictures; its times are moments of the session's clock. */
function noteProgress(read, stage, { page, waitSeconds, pageSeconds, estimateSeconds, pageCount } = {}, now) {
    if (stage === 'received') read.scan = { startedAt: now, page: 0, waitUntil: null, countdown: null, isLate: false };
    else if (stage === 'granted') {
        Object.assign(read.scan, {
            waitUntil: waitSeconds * 1000 >= QUEUE_NOTICE_MS ? now + waitSeconds * 1000 : null,
            grantedAt: now, waitMs: waitSeconds * 1000, pageMs: pageSeconds * 1000, pageCount,
            countdown: { from: estimateSeconds, startedAt: now, endsAt: now + estimateSeconds * 1000 }
        });
    } else if (stage === 'page') {
        read.scan.page = page;
        if (page > 1) adjustCountdown(read.scan, now);
    } else read.stage = Math.max(read.stage, READ_STAGES.indexOf(stage));
}

/** The read belongs to the session, not to the view, so it goes on while another language is mounted. */
async function startRead(session, { files, source, readForm, readPhotos, readClock }) {
    const read = {
        source, files, stage: 0, startedAt: readClock(), settledAt: null, outcome: null, scan: null, controller: new AbortController()
    };
    session.error = null;
    session.read = read;
    stopUnwantedPhotoCheck(session);
    if (source === 'photo' && !readPhotos) {
        read.settledAt = read.startedAt;
        return;
    }
    let outcome;
    try {
        const options = {
            signal: read.controller.signal,
            onProgress(stage, details) {
                noteProgress(read, stage, details, readClock());
                if (session.read === read) session.onReadChange?.();
            }
        };
        outcome = await (source === 'photo' ? readPhotos(files, options) : readForm(files[0], options));
    } catch {
        // Uploading is required, reading is not: the student goes on and writes the details.
        outcome = { status: 'unreadable' };
    }
    if (session.read !== read) return;
    read.outcome = outcome || { status: 'unreadable' };
    read.settledAt = readClock();
    session.onReadChange?.();
}

function cancelRead(session) {
    const read = session.read;
    Object.assign(session, createFreshState(), { isChooserOpen: session.isChooserOpen });
    stopUnwantedPhotoCheck(session);
    read?.controller.abort();
}

/** The line below the bar while pictures are read: a number that goes down every second, never below 1. */
function describeEstimate({ countdown, isLate, page, pageCount }, now) {
    if (!countdown) return { key: '', seconds: 0, nextAt: null };
    const { from, startedAt, endsAt } = countdown;
    const seconds = readCountdown(countdown, now);
    if (isLate) return { key: 'estimateSlow', seconds, nextAt: null };
    if (seconds > 0) return { key: 'estimateSeconds', seconds, nextAt: endsAt - (seconds - 1) * (endsAt - startedAt) / from };
    const isAlmostDone = page === pageCount && now < endsAt + ALMOST_DONE_MS;
    return { key: isAlmostDone ? 'estimateAlmost' : 'estimateSlow', seconds, nextAt: isAlmostDone ? endsAt + ALMOST_DONE_MS : null };
}

/** The same as `describeRead`, while pictures are read: phase 'received', 'queue', 'page' or 'writing'. */
function describeScan({ read, minimumWaitMs }, now) {
    const { scan, settledAt } = read;
    const stepMs = minimumWaitMs / 5;
    if (settledAt !== null) {
        const isFilled = read.outcome?.status === 'filled';
        // The last step takes no time of its own; it stays long enough to be read.
        const shownFrom = Math.max(isFilled ? settledAt + stepMs : settledAt, scan.startedAt + stepMs * 2);
        if (now >= shownFrom) return { phase: 'settled', nextAt: shownFrom + stepMs * 2 };
        return { phase: isFilled ? 'writing' : 'received', estimate: null, nextAt: shownFrom };
    }
    const receivedUntil = scan.startedAt + stepMs;
    const isWaiting = scan.page < 2 && scan.waitUntil !== null && now < scan.waitUntil;
    const estimate = describeEstimate(scan, now);
    const moments = [receivedUntil, scan.waitUntil, estimate.nextAt].filter((moment) => moment !== null && moment > now);
    return {
        phase: now < receivedUntil || (scan.page === 0 && !isWaiting) ? 'received' : isWaiting ? 'queue' : 'page',
        estimate,
        nextAt: moments.length ? Math.min(...moments) : null
    };
}

/**
 * What the waiting screen shows at this moment. It depends only on the session and the clock, so a re-mounted view
 * continues exactly where the previous one stopped.
 */
function describeRead(session, now) {
    const { read, minimumWaitMs } = session;
    if (read.scan) return describeScan(session, now);
    const stepMs = minimumWaitMs / 5;
    if (read.settledAt !== null) {
        const shownFrom = read.source === 'photo' ? read.startedAt : Math.max(read.settledAt, read.startedAt + stepMs * 3);
        if (now >= shownFrom) {
            return { phase: 'settled', nextAt: Math.max(read.startedAt + minimumWaitMs, shownFrom + stepMs * 2) };
        }
    }
    const elapsed = now - read.startedAt;
    const reachable = stepMs > 0 ? Math.max(0, Math.floor(elapsed / stepMs)) : read.stage;
    const stage = Math.min(read.stage, reachable);
    const isSlow = elapsed >= ESTIMATE_MS;
    const waits = [];
    if (stage < read.stage) waits.push(read.startedAt + (stage + 1) * stepMs);
    if (read.settledAt !== null) waits.push(read.startedAt + stepMs * 3);
    if (!isSlow) waits.push(read.startedAt + ESTIMATE_MS);
    return { phase: 'working', stage, isSlow, nextAt: waits.length ? Math.min(...waits) : null };
}

/**
 * Shows the form upload that comes before step 1: entry screen, photo pages and the waiting screen with Topi.
 * @param {HTMLElement} root Container; its content is replaced.
 * @param {object} options
 * @param {string} options.locale Active UI language.
 * @param {object} options.session See `createResidenceFormIntakeSession`.
 * @param {(file: File, options: { signal: AbortSignal, onProgress: (stage: 'opening'|'reading'|'writing') => void }) => Promise<{ status: string }>} options.readForm
 *   Reads a PDF. Further stages come while pictures are read, see `readResidenceFormPhotos`.
 * @param {(files: File[], options: object) => Promise<{ status: string }>} [options.readPhotos] Reads photos; without it they are only taken.
 * @param {(result: { source: 'pdf'|'photo', files: File[], outcome: object|null }) => void} options.onComplete Called once, when step 1 may open.
 * @param {(result: { outcome: object|null }) => { label: string, saved: string, form: string }[]} [options.listDifferences] What shows
 *   that the form is somebody else's; the student is then asked before `onComplete`.
 * @param {() => void} [options.onBack] Offers a way back to the details; given only when step 1 was open before.
 * @param {(file: File, options: { document: Document, signal: AbortSignal }) => Promise<{ isBlurred?: boolean }|'blurred'|null>} [options.checkPhoto]
 *   Looks at a new photo; by default `checkPhotoQuality`, on the device.
 * @param {typeof openPhotoCropOnDevice} [options.openCrop] Opens the crop screen, see `openPhotoCrop`.
 * @param {boolean} [options.isTouchDevice] Offers the camera; detected when omitted.
 * @param {() => number} [options.now] Running clock in milliseconds.
 * @returns {{ destroy: () => void }}
 */
export function mountResidenceFormIntake(root, { locale, session, readForm, readPhotos, checkPhoto = checkPhotoOnDevice, openCrop = openPhotoCropOnDevice, onComplete, listDifferences = () => [], onBack = null, isTouchDevice, now = Date.now }) {
    const document = root.ownerDocument;
    const view = document.defaultView;
    const messages = getResidenceFormPrefillMessages(locale);
    const hasCamera = isTouchDevice ?? detectTouchDevice(view);
    const isMotionReduced = Boolean(view.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    const readClock = () => Number(now());
    const photoUrls = new Map();
    let timer = null;
    let replacedPhoto = null;
    let waiting = null;
    let isOver = false;
    let shownScreen = null;
    let backButton = null;
    let cropScreen = null;
    let isCropping = false;

    const container = createElement(document, 'section', 'residence-intake');
    applyLanguage(container, locale);
    container.setAttribute('aria-labelledby', 'residence-intake-title');
    const screen = createElement(document, 'div', 'residence-intake-screen');
    // Lives outside the screens: a live region is only announced when it was there before its text changed.
    const photoCount = createElement(document, 'p', 'residence-intake-live');
    photoCount.setAttribute('role', 'status');
    const photoNotice = createElement(document, 'p', 'residence-intake-live');
    photoNotice.setAttribute('role', 'status');

    function createFileInput(kind, accept, options = {}) {
        const input = document.createElement('input');
        input.type = 'file';
        input.hidden = true;
        input.accept = accept;
        input.dataset.intakeInput = kind;
        input.setAttribute('aria-label', options.label);
        if (options.capture) input.setAttribute('capture', options.capture);
        input.multiple = Boolean(options.multiple);
        return input;
    }

    const inputs = {
        pdf: createFileInput('pdf', 'application/pdf', { label: messages.choosePdf }),
        camera: createFileInput('camera', 'image/*', { label: messages.takePhoto, capture: 'environment' }),
        gallery: createFileInput('gallery', PHOTO_TYPES, { label: messages.choosePhoto, multiple: true })
    };

    function createTitle(text) {
        const title = createElement(document, 'h2', 'residence-intake-title', text);
        title.id = 'residence-intake-title';
        title.tabIndex = -1;
        return title;
    }

    function createError() {
        if (!session.error) return null;
        const error = createElement(document, 'p', 'residence-intake-error', format(messages[session.error.key], session.error.values));
        error.setAttribute('role', 'alert');
        error.tabIndex = -1;
        return error;
    }

    function createExample() {
        const details = createElement(document, 'details', 'residence-intake-example');
        const summary = document.createElement('summary');
        const text = createElement(document, 'span', 'residence-intake-example-text');
        text.append(
            createElement(document, 'strong', '', messages.exampleTitle),
            createElement(document, 'span', '', messages.exampleText),
            createElement(document, 'span', 'residence-intake-example-open', messages.exampleEnlarge),
            createElement(document, 'span', 'residence-intake-example-close', messages.exampleShrink)
        );
        summary.append(createImage(document, {
            src: EXAMPLE_SMALL_URL, alt: messages.exampleSmallAlt, width: 280, height: 395, className: 'residence-intake-example-small'
        }), text);
        details.append(summary, createImage(document, {
            src: EXAMPLE_LARGE_URL, alt: messages.exampleLargeAlt, width: 1241, height: 1754, className: 'residence-intake-example-large'
        }));
        return softenDetails(details);
    }

    function createPhotoButtons() {
        const gallery = createActionButton(document, 'choose-gallery', hasCamera ? messages.chooseGallery : messages.choosePhoto);
        return hasCamera ? [createActionButton(document, 'choose-camera', messages.takePhoto), gallery] : [gallery];
    }

    function createChooser() {
        const toggle = createActionButton(document, 'toggle-chooser', messages.uploadAction, 'primary');
        toggle.setAttribute('aria-expanded', String(session.isChooserOpen));
        toggle.setAttribute('aria-controls', 'residence-intake-options');
        const options = createElement(document, 'div', 'residence-intake-options');
        options.id = 'residence-intake-options';
        options.hidden = !session.isChooserOpen;
        const pdfButton = createActionButton(document, 'choose-pdf', messages.choosePdf);
        pdfButton.append(' ', createElement(document, 'span', 'residence-intake-tag', messages.recommended));
        options.append(pdfButton, ...createPhotoButtons());
        const chooser = createElement(document, 'div', 'residence-intake-chooser');
        chooser.append(toggle, createElement(document, 'p', 'residence-intake-tip', messages.pdfAdvice), options);
        return chooser;
    }

    function createNoFormHelp() {
        const details = createElement(document, 'details', 'residence-intake-no-form');
        const link = createElement(document, 'a', '', messages.noFormLink);
        link.href = FORM_SITE_URL;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        details.append(
            createElement(document, 'summary', '', messages.noFormQuestion),
            createElement(document, 'p', '', messages.noFormText),
            link
        );
        return softenDetails(details);
    }

    function renderEntry() {
        const error = createError();
        screen.replaceChildren(
            ...(error ? [error] : []),
            createTitle(messages.title),
            createElement(document, 'p', 'residence-intake-intro', messages.intro),
            createExample(),
            createChooser(),
            createNoFormHelp()
        );
    }

    function readPhotoUrl(photo) {
        if (!photoUrls.has(photo)) photoUrls.set(photo, view.URL.createObjectURL(photo.file));
        return photoUrls.get(photo);
    }

    function releasePhotoUrls(isStillUsed = () => false) {
        for (const [photo, url] of photoUrls) {
            if (isStillUsed(photo)) continue;
            view.URL.revokeObjectURL(url);
            photoUrls.delete(photo);
        }
    }

    function createPhotoSlot(index) {
        const photo = session.photos[index];
        const page = index + 1;
        const slot = createElement(document, 'li', 'residence-intake-page');
        const label = createElement(document, 'span', 'residence-intake-page-label', format(messages.pageLabel, { page }));
        if (!photo) {
            slot.classList.add('is-empty');
            slot.append(label);
            return slot;
        }
        const image = createElement(document, 'img', 'residence-intake-page-photo');
        image.alt = format(messages.photoAlt, { page });
        image.src = readPhotoUrl(photo);
        const crop = createActionButton(document, 'crop-photo', messages.cropAction);
        const replace = createActionButton(document, 'replace-photo', photo.isFromCamera ? messages.retakePhoto : messages.replacePhoto);
        const remove = createActionButton(document, 'remove-photo', messages.removePhoto);
        for (const button of [crop, replace, remove]) {
            button.dataset.index = String(index);
            button.setAttribute('aria-label', `${button.textContent}: ${label.textContent}`);
        }
        slot.append(label, image, crop, replace, remove);
        if (photo.warning && !photo.isWarningDismissed) addPhotoWarning(slot, index);
        return slot;
    }

    /** Added to the slot as it is, so a warning that comes late never takes the focus from a button of this page. */
    function addPhotoWarning(slot, index) {
        if (slot.classList.contains('has-warning')) return;
        const replace = slot.querySelector('[data-action="replace-photo"]');
        const image = slot.querySelector('.residence-intake-page-photo');
        const text = createElement(document, 'p', 'residence-intake-page-warning', messages.photoBlurred);
        text.id = `residence-intake-page-warning-${index + 1}`;
        const keep = createActionButton(document, 'keep-photo', messages.keepPhoto);
        keep.dataset.index = String(index);
        keep.setAttribute('aria-label', `${keep.textContent}: ${format(messages.pageLabel, { page: index + 1 })}`);
        for (const element of [slot, image, replace, keep]) addDescription(element, text.id);
        slot.classList.add('has-warning');
        image.after(text);
        replace.after(keep);
    }

    function showPhotoWarning(photo) {
        const index = session.photos.indexOf(photo);
        const slot = screen.querySelectorAll('.residence-intake-page')[index];
        if (!slot || !photo.warning || photo.isWarningDismissed) return;
        addPhotoWarning(slot, index);
        const page = format(messages.pageLabel, { page: index + 1 });
        photoNotice.textContent = `${page}: ${messages.photoBlurred}`;
    }

    function renderPhotos() {
        const error = createError();
        const pages = createElement(document, 'ol', 'residence-intake-pages');
        pages.append(...Array.from({ length: PAGE_COUNT }, (_, index) => createPhotoSlot(index)));
        const actions = createElement(document, 'div', 'residence-intake-actions');
        if (session.photos.length < PAGE_COUNT) actions.append(...createPhotoButtons());
        const next = createActionButton(document, 'finish-photos', messages.photosContinue, 'primary');
        next.disabled = session.photos.length < MIN_PHOTOS;
        if (next.disabled) actions.append(createElement(document, 'p', 'residence-intake-minimum', messages.photosMinimum));
        actions.append(next, createActionButton(document, 'cancel', messages.photosStartOver));
        screen.replaceChildren(
            createTitle(messages.photosTitle),
            createElement(document, 'p', 'residence-intake-intro', messages.photosHint),
            createElement(document, 'p', 'residence-intake-tip', messages.photoTip),
            ...(error ? [error] : []),
            pages,
            actions
        );
        photoCount.textContent = format(messages.photosAdded, { count: session.photos.length });
    }

    function renderWaiting() {
        ensureTopiStyles(document);
        const title = createTitle(session.read.source === 'photo' ? messages.photosReceivedTitle : messages.readingTitle);
        const bubble = createElement(document, 'p', 'residence-intake-bubble');
        bubble.setAttribute('role', 'status');
        bubble.setAttribute('aria-live', 'polite');
        const topi = createTopi(document, { state: 'thinking', size: TOPI_SIZE, calm: isMotionReduced });
        topi.classList.add('residence-intake-topi');
        const bar = createElement(document, 'div', 'residence-intake-bar');
        bar.setAttribute('aria-hidden', 'true');
        bar.append(document.createElement('span'));
        const estimate = createElement(document, 'p', 'residence-intake-estimate');
        const actions = createElement(document, 'div', 'residence-intake-actions');
        actions.append(createActionButton(document, 'cancel', messages.cancelAction));
        waiting = { title, bubble, topi, bar, estimate, actions };
        screen.replaceChildren(title, bubble, topi, bar, estimate, actions);
    }

    /** The form is read, but it seems to be another student's: nothing is taken over before the student says so. */
    function renderMismatch() {
        const text = createElement(document, 'p', 'residence-intake-intro', messages.mismatchText);
        text.id = 'residence-intake-mismatch';
        const title = createTitle(messages.mismatchTitle);
        title.setAttribute('aria-describedby', text.id);
        const list = createElement(document, 'ul', 'residence-intake-differences');
        for (const { label, saved, form } of listDifferences(session.mismatch)) {
            const item = document.createElement('li');
            item.append(`${label}: `, createElement(document, 'bdi', '', saved), ' ≠ ', createElement(document, 'bdi', '', form));
            list.append(item);
        }
        const actions = createElement(document, 'div', 'residence-intake-actions');
        actions.append(
            createActionButton(document, 'back', messages.backToDetails, 'primary'),
            createActionButton(document, 'accept-form', messages.mismatchContinue)
        );
        screen.replaceChildren(title, list, text, actions);
    }

    /** Rewrites a text only when it changed, so a screen reader does not repeat it. */
    function setText(element, text) {
        if (element.textContent !== text) element.textContent = text;
    }

    function showWaiting({ title, bubble, values = {}, topiState, progress = null, estimate = '' }) {
        setText(waiting.title, messages[title]);
        setText(waiting.bubble, format(messages[bubble], values));
        setTopiState(waiting.topi, topiState);
        waiting.bar.hidden = progress === null;
        waiting.bar.firstChild.style.inlineSize = `${progress ?? 100}%`;
        setText(waiting.estimate, estimate && format(messages[estimate], values));
        waiting.estimate.hidden = !estimate;
    }

    /** The office PC reads the pictures; every line says what is going on at this moment. */
    function showScan({ phase, estimate }) {
        const { source, scan } = session.read;
        const isPhoto = source === 'photo';
        const views = {
            received: isPhoto ? { bubble: 'bubblePhotosReceived', topiState: 'understood', progress: 20 }
                : { bubble: 'bubbleReading', topiState: 'checking', progress: 20 },
            queue: { bubble: 'bubbleQueue', topiState: 'sleepy', progress: 20 },
            page: { bubble: 'bubbleReadingPage', topiState: 'checking', progress: 20 + scan.page * 20 },
            writing: { bubble: 'bubbleWriting', topiState: 'checking', progress: 80 }
        };
        showWaiting({
            title: phase === 'received' && isPhoto ? 'photosReceivedTitle' : 'readingTitle',
            ...views[phase],
            values: { page: scan.page, seconds: estimate?.seconds },
            estimate: estimate?.key ?? ''
        });
    }

    function showUnreadable(shouldFocus) {
        const isPhoto = session.read.source === 'photo';
        showWaiting({ title: 'unreadableTitle', bubble: isPhoto ? 'bubblePhotoUnreadable' : 'bubbleUnreadable', topiState: 'confused' });
        if (waiting.actions.querySelector('[data-action="write"]')) return;
        const write = createActionButton(document, 'write', messages.writeAction, 'primary');
        waiting.actions.prepend(write);
        enterSoftly(write);
        if (shouldFocus) write.focus();
    }

    function scheduleUpdate(at) {
        view.clearTimeout(timer);
        if (at === null) return;
        timer = view.setTimeout(() => updateWaiting(), Math.min(MAX_TIMER_WAIT_MS, Math.max(1, at - readClock())));
    }

    function complete() {
        const { source, files, outcome } = session.read;
        const result = { source, files, outcome };
        view.clearTimeout(timer);
        Object.assign(session, createFreshState());
        if (listDifferences(result).length) {
            session.mismatch = result;
            render('.residence-intake-title');
        } else finish(result);
    }

    function finish(result) {
        isOver = true;
        Object.assign(session, createFreshState());
        onComplete(result);
    }

    function updateWaiting({ shouldFocus = true } = {}) {
        // The first progress can arrive before the waiting screen is drawn.
        if (isOver || !session.read || !waiting) return;
        const { read } = session;
        const current = describeRead(session, readClock());
        if (read.scan && current.phase !== 'settled') {
            showScan(current);
            scheduleUpdate(current.nextAt);
            return;
        }
        if (current.phase === 'working') {
            showWaiting({
                title: 'readingTitle',
                bubble: STAGE_BUBBLES[current.stage],
                topiState: current.stage === 0 ? 'thinking' : 'checking',
                progress: 20 + current.stage * 30,
                estimate: current.isSlow ? 'estimateSlow' : 'estimate'
            });
            scheduleUpdate(current.nextAt);
            return;
        }
        const status = read.outcome?.status;
        if (REJECTION_KEYS.has(status)) {
            cancelRead(session);
            session.error = { key: REJECTION_KEYS.get(status), values: {} };
            render(shouldFocus ? '.residence-intake-error' : null);
            return;
        }
        // Photos that nobody can read now are simply taken: the student goes on without one more button.
        const isOnlyTaken = read.source === 'photo' && (read.outcome === null || status === 'unavailable');
        if (status !== 'filled' && !isOnlyTaken) {
            showUnreadable(shouldFocus);
            return;
        }
        if (isOnlyTaken) showWaiting({ title: 'photosReceivedTitle', bubble: 'bubblePhotos', topiState: 'understood' });
        else showWaiting({ title: 'doneTitle', bubble: 'bubbleDone', topiState: 'understood', progress: 100 });
        // Never at once: during the mount the caller does not have the controller yet.
        if (readClock() >= current.nextAt) timer = view.setTimeout(complete, 0);
        else scheduleUpdate(current.nextAt);
    }

    function render(focusSelector = null) {
        view.clearTimeout(timer);
        waiting = null;
        if (session.photos.length === 0 || session.read) photoCount.textContent = '';
        photoNotice.textContent = '';
        if (session.read) {
            renderWaiting();
            updateWaiting({ shouldFocus: Boolean(focusSelector) });
        } else if (session.mismatch) {
            renderMismatch();
        } else if (session.photos.length > 0) {
            renderPhotos();
        } else {
            renderEntry();
        }
        releasePhotoUrls((photo) => !session.read && session.photos.includes(photo));
        if (focusSelector && !isOver) screen.querySelector(focusSelector)?.focus();
        // Only another screen comes in softly: not the first one, and not the same one with a new photo or an error.
        const current = session.read ? 'waiting' : session.mismatch ? 'mismatch' : session.photos.length > 0 ? 'photos' : 'entry';
        if (shownScreen && shownScreen !== current) enterSoftly(screen);
        // That screen has the way back beside its other answer.
        if (backButton) backButton.hidden = current === 'mismatch';
        shownScreen = current;
    }

    function showError(key, values = {}) {
        session.error = { key, values };
        render('.residence-intake-error');
    }

    function begin(source, files) {
        startRead(session, { files, source, readForm, readPhotos, readClock });
        render('.residence-intake-title');
    }

    function addPhotos(files, kind) {
        const isTooLarge = files.some((file) => file.size > MAX_PHOTO_MB * BYTES_PER_MB);
        const added = files.filter((file) => file.size <= MAX_PHOTO_MB * BYTES_PER_MB)
            .map((file) => ({ file, original: file, crop: null, isFromCamera: kind === 'camera', warning: null, isWarningDismissed: false }));
        const candidates = [...added];
        const replacedIndex = session.photos.indexOf(replacedPhoto);
        if (replacedIndex >= 0) session.photos.splice(replacedIndex, added.length ? 1 : 0, ...added.splice(0, 1));
        const free = PAGE_COUNT - session.photos.length;
        session.photos.push(...added.slice(0, free));
        stopUnwantedPhotoCheck(session);
        if (isTooLarge) showError('errorPhotoTooLarge', { limit: MAX_PHOTO_MB });
        else if (added.length > free) showError('errorTooManyPhotos', { limit: PAGE_COUNT });
        else {
            session.error = null;
            render(session.photos.length < MIN_PHOTOS ? '.residence-intake-title' : '[data-action="finish-photos"]');
        }
        const placed = candidates.filter((photo) => session.photos.includes(photo));
        // When the crop screen cannot open, the photos are simply taken.
        if (placed.length) void cropPhotos(placed).then(({ photos }) => { if (!isOver) checkPhotos(photos); });
    }

    function handleFiles(files, kind) {
        // A cancelled picker changes nothing; a file that arrives during a read belongs to an abandoned picker.
        if (files.length === 0 || isOver || session.read || session.mismatch) return;
        const [first] = files;
        if (files.length === 1 && isPdf(first)) {
            if (first.size > MAX_PDF_MB * BYTES_PER_MB) showError('errorPdfTooLarge', { limit: MAX_PDF_MB });
            else begin('pdf', [first]);
        } else if (files.every(isPhoto)) {
            addPhotos(files, kind);
        } else {
            showError('errorWrongType');
        }
        replacedPhoto = null;
    }

    function checkPhotos(photos) {
        queuePhotoChecks(session, photos.filter((photo) => session.photos.includes(photo)), checkPhoto, document, waitForEntrance(screen));
    }

    /**
     * Offers to crop these photos one after the other. From then on a cropped photo is the photo: it is checked, read and
     * stored; the original stays for another crop. Photos without an answer stay as they are.
     * @returns {Promise<{ photos: object[], hasFailed: boolean }>} The photos that stand in their places afterwards.
     */
    async function cropPhotos(photos) {
        const current = [...photos];
        if (isCropping) return { photos: current, hasFailed: false };
        isCropping = true;
        try {
            const opened = await openCrop(document, {
                locale,
                photos: photos.map((photo) => ({ file: photo.original, crop: photo.crop, page: session.photos.indexOf(photo) + 1 })),
                onAnswer(index, answer) {
                    const place = session.photos.indexOf(current[index]);
                    if (place < 0 || answer.file === current[index].file) return;
                    current[index] = { ...current[index], ...answer, warning: null, isWarningDismissed: false };
                    session.photos[place] = current[index];
                    stopUnwantedPhotoCheck(session);
                    screen.querySelectorAll('.residence-intake-page')[place]?.replaceWith(createPhotoSlot(place));
                    releasePhotoUrls((shown) => session.photos.includes(shown));
                }
            });
            if (isOver) opened.close();
            cropScreen = opened;
            const { hasFailed } = await opened.result;
            return { photos: current, hasFailed };
        } catch {
            return { photos: current, hasFailed: true };
        } finally {
            isCropping = false;
            cropScreen = null;
        }
    }

    async function cropAgain(photo) {
        const place = session.photos.indexOf(photo);
        const { photos: [cropped], hasFailed } = await cropPhotos([photo]);
        if (isOver || session.read) return;
        if (hasFailed) {
            showError('cropFailed');
            return;
        }
        screen.querySelectorAll('[data-action="crop-photo"]')[place]?.focus({ preventScroll: true });
        if (cropped === photo) return;
        photoNotice.textContent = messages.cropDone;
        checkPhotos([cropped]);
    }

    function pick(kind, photo = null) {
        replacedPhoto = photo;
        inputs[kind].click();
    }

    const actions = {
        'toggle-chooser'(button) {
            session.isChooserOpen = !session.isChooserOpen;
            button.setAttribute('aria-expanded', String(session.isChooserOpen));
            const options = screen.querySelector('#residence-intake-options');
            slideBox(options, session.isChooserOpen, {
                control: button,
                setShown(isShown) { options.hidden = !isShown; },
                // On a short screen the options open below the edge; moves only as far as needed.
                shouldFollow: true
            });
        },
        'choose-pdf': () => pick('pdf'),
        'choose-camera': () => pick('camera'),
        'choose-gallery': () => pick('gallery'),
        'crop-photo': (button) => void cropAgain(session.photos[Number(button.dataset.index)]),
        'replace-photo'(button) {
            const photo = session.photos[Number(button.dataset.index)];
            pick(photo.isFromCamera ? 'camera' : 'gallery', photo);
        },
        'remove-photo'(button) {
            session.photos.splice(Number(button.dataset.index), 1);
            stopUnwantedPhotoCheck(session);
            session.error = null;
            render(session.photos.length ? '.residence-intake-title' : '[data-action="toggle-chooser"]');
        },
        'keep-photo'(button) {
            const index = Number(button.dataset.index);
            const photo = session.photos[index];
            if (!photo) return;
            // Gone for good: the photo is never asked about again.
            photo.warning = null;
            photo.isWarningDismissed = true;
            photoNotice.textContent = '';
            const slot = createPhotoSlot(index);
            button.closest('.residence-intake-page').replaceWith(slot);
            slot.querySelector('[data-action="replace-photo"]').focus({ preventScroll: true });
        },
        'finish-photos'() {
            begin('photo', session.photos.map((photo) => photo.file));
        },
        cancel() {
            cancelRead(session);
            render('[data-action="toggle-chooser"]');
        },
        write: complete,
        'accept-form': () => finish(session.mismatch),
        back() {
            isOver = true;
            view.clearTimeout(timer);
            session.isChooserOpen = false;
            cancelRead(session);
            onBack();
        }
    };

    function handleClick(event) {
        const button = event.target.closest('button[data-action]');
        if (!button) return;
        // These actions belong to this view, not to the wizard around it.
        event.stopPropagation();
        if (!isOver) actions[button.dataset.action]?.(button);
    }

    function handleChange(event) {
        const input = event.target;
        // The wizard around this view also listens for chosen files.
        event.stopPropagation();
        const files = [...input.files];
        // The same file can then be chosen again after a cancel.
        input.value = '';
        handleFiles(files, input.dataset.intakeInput);
    }

    // Timers sleep in a hidden tab; the clock went on.
    function handleReturn() {
        if (!document.hidden) updateWaiting();
    }

    document.addEventListener('visibilitychange', handleReturn);
    container.addEventListener('click', handleClick);
    container.addEventListener('change', handleChange);

    session.onReadChange = () => updateWaiting();
    session.onPhotoWarning = showPhotoWarning;
    container.append(screen, photoCount, photoNotice, ...Object.values(inputs));
    if (onBack) {
        backButton = createActionButton(document, 'back', messages.backToDetails);
        backButton.classList.add('residence-intake-back');
        container.append(backButton);
    }
    root.replaceChildren(container);
    render();

    return {
        destroy() {
            isOver = true;
            view.clearTimeout(timer);
            cropScreen?.close();
            document.removeEventListener('visibilitychange', handleReturn);
            container.removeEventListener('click', handleClick);
            container.removeEventListener('change', handleChange);
            releasePhotoUrls();
            session.onReadChange = null;
            session.onPhotoWarning = null;
            container.remove();
        }
    };
}

// --- Step 1 ---------------------------------------------------------------------------------------------------------

function findControl(form, name) {
    return form.querySelector(name === 'student_phone' ? '[data-phone-visible]' : `[name="${name}"]`);
}

function findFieldBox(control) {
    return control.closest('.application-form-field, .contact-acknowledgement');
}

function addDescription(control, id) {
    const ids = (control.getAttribute('aria-describedby') || '').split(/\s+/u).filter(Boolean);
    if (!ids.includes(id)) control.setAttribute('aria-describedby', [...ids, id].join(' '));
}

/** Writes the badge that follows `anchor`; a value the student typed needs none. */
function setBadge(control, anchor, state, locale, comparison = null) {
    const messages = getResidenceFormPrefillMessages(locale);
    const document = control.ownerDocument;
    const id = `${control.id}-prefill-badge`;
    // Not looked up by id: while a language change rebuilds the form, the previous one is still in the page.
    let badge = anchor.nextElementSibling;
    if (!badge?.classList.contains('residence-prefill-badge')) {
        badge = createElement(document, 'span', 'residence-prefill-badge');
        badge.id = id;
        anchor.after(badge);
    }
    addDescription(control, id);
    const key = { form: 'badgeFromForm', edited: 'badgeEdited', empty: 'badgeEmpty' }[state];
    badge.dataset.state = state;
    badge.textContent = key ? messages[key] : '';
    // Gone as soon as the student changes the value: then it was compared.
    if (state === 'form' && comparison) {
        const hint = comparison === 'dotted-i' ? messages.badgeDottedI : messages.badgeCompare;
        badge.append(' · ', createElement(document, 'strong', 'residence-prefill-compare', hint));
    }
    badge.hidden = !key;
}

function createSuggestion(document, name, control, value, messages) {
    const row = createElement(document, 'p', 'residence-prefill-suggestion');
    const text = createElement(document, 'span', '', `${messages.suggestionLabel} `);
    text.id = `${control.id}-prefill-suggestion`;
    const suggested = createElement(document, 'strong', '', value);
    suggested.dir = 'auto';
    text.append(suggested);
    const button = createActionButton(document, 'use-form-value', messages.useSuggestion);
    button.dataset.field = name;
    button.setAttribute('aria-describedby', text.id);
    row.append(text, button);
    return row;
}

function createFormNotices(document, locale, { isExpired, isNearDeadline }) {
    const key = isExpired ? 'residenceFormExpired' : isNearDeadline ? 'residenceFormNearDeadline' : null;
    if (!key) return [];
    return [createElement(document, 'p', 'residence-prefill-warning', (PILOT_UX_MESSAGES[locale] || PILOT_UX_MESSAGES.tr)[key])];
}

function readSummaryText(messages, filled, missing, changed = null) {
    if (changed !== null) return format(changed ? messages.summaryReplaced : messages.summaryUnchanged, { changed });
    const values = { total: filled + missing, filled, missing };
    if (missing === 0) return format(messages.summaryAll, values);
    return format(filled === 0 ? messages.summaryNone : messages.summarySome, values);
}

/** Whether the form gave any value; a PDF only counts as such when it did. */
function isPrefillRead({ source, isRead = source === 'pdf' }) {
    return isRead;
}

function createPrefillPanel(document, { locale, messages, prefill, summary }) {
    const isRead = isPrefillRead(prefill);
    const panel = createElement(document, 'div', 'residence-prefill-panel');
    panel.dataset.prefillPanel = prefill.source;
    const summaryLine = createElement(document, 'p', 'residence-prefill-summary', summary);
    summaryLine.tabIndex = -1;
    panel.append(summaryLine);
    if (isRead && prefill.fullName) {
        const name = createElement(document, 'strong', '', prefill.fullName);
        name.dir = 'auto';
        const line = createElement(document, 'p', 'residence-prefill-name', `${messages.nameOnForm} `);
        line.append(name);
        panel.append(line);
    }
    panel.append(...createFormNotices(document, locale, prefill));
    const actions = createElement(document, 'div', 'residence-prefill-actions');
    if (prefill.hasFile !== false) actions.append(createActionButton(document, 'residence-form-show', messages.showForm));
    actions.append(createActionButton(document, 'residence-form-restart', isRead ? messages.restartWithOther : messages.restartWithPdf));
    panel.append(actions);
    return panel;
}

/**
 * The way to another form in the first step of a saved draft.
 * @param {HTMLFormElement} form Result of the wizard's `createContactStep`.
 * @param {string} locale
 */
export function addReplaceFormAction(form, locale) {
    const document = form.ownerDocument;
    const actions = createElement(document, 'div', 'residence-prefill-actions');
    actions.append(createActionButton(document, 'residence-form-restart', getResidenceFormPrefillMessages(locale).restartWithOther));
    form.prepend(actions);
}

function createFieldGroup(document, id, title, names, context) {
    const { form, locale, messages, prefill } = context;
    const group = createElement(document, 'section', 'residence-prefill-group');
    group.dataset.prefillGroup = id;
    const heading = createElement(document, 'h3', '', title);
    heading.id = `residence-prefill-${id}`;
    group.setAttribute('aria-labelledby', heading.id);
    const grid = createElement(document, 'div', 'residence-prefill-grid');
    group.append(heading, grid);
    for (const name of names) {
        const control = findControl(form, name);
        const fieldBox = findFieldBox(control);
        const field = prefill.fields[name] || { state: 'empty' };
        // The badge and the button stay outside the <label>, so they do not become part of the field's name.
        const item = createElement(document, 'div', 'residence-prefill-field');
        item.dataset.prefillField = name;
        item.dataset.state = field.state;
        item.append(fieldBox);
        if (field.comparison) item.dataset.compare = field.comparison;
        setBadge(control, fieldBox, field.state, locale, field.comparison);
        if (field.suggestion) item.append(createSuggestion(document, name, control, field.suggestion, messages));
        grid.append(item);
        if (name === 'date_of_birth') {
            const under18 = form.querySelector('[name="is_under_18"]')?.closest('.application-form-field');
            if (under18) grid.append(under18);
        }
    }
    return group;
}

/**
 * Turns the freshly built step 1 form into "check and complete". Call once per built form; the fields themselves are
 * moved, not rebuilt, so their values and listeners stay.
 * @param {HTMLFormElement} form Result of the wizard's `createContactStep`; it may still be detached.
 * @param {object} options
 * @param {string} options.locale
 * @param {object} options.prefill
 * @param {'pdf'|'photo'|'unreadable'} options.prefill.source
 * @param {boolean} [options.prefill.isRead] Whether the form gave any value; without it a PDF did and a photo did not.
 * @param {Record<string, { state: 'form'|'edited'|'empty'|'typed', suggestion?: string, comparison?: 'dotted-i'|'value'|null }>} options.prefill.fields By `PREFILL_FIELD_NAMES`.
 * @param {{ missing: string[], filled: string[] }} options.prefill.order Fixed grouping, so a field does not move while it is typed in.
 * @param {string} [options.prefill.fullName]
 * @param {boolean} [options.prefill.hasFile] False after a reload: the file itself is never stored, so it cannot be shown.
 * @param {number|null} [options.prefill.changedCount] Set when the form replaces the details of a saved draft.
 * @param {boolean} [options.prefill.isExpired]
 * @param {boolean} [options.prefill.isNearDeadline]
 */
export function applyPrefillToContactForm(form, { locale, prefill }) {
    const document = form.ownerDocument;
    const messages = getResidenceFormPrefillMessages(locale);
    if (!isPrefillRead(prefill)) {
        const summary = prefill.source === 'photo' && prefill.isRead === false ? messages.manualInfoPhoto : messages.manualInfo;
        form.prepend(createPrefillPanel(document, { locale, messages, prefill, summary }));
        return;
    }
    const { missing, filled } = prefill.order;
    const panel = createPrefillPanel(document, { locale, messages, prefill, summary: readSummaryText(messages, filled.length, missing.length, prefill.changedCount) });
    const context = { form, locale, messages, prefill };
    const groups = [];
    if (missing.length) groups.push(createFieldGroup(document, 'missing', messages.groupMissing, missing, context));
    if (filled.length) groups.push(createFieldGroup(document, 'filled', messages.groupCheck, filled, context));
    form.prepend(panel, ...groups);
}

/**
 * Shows where the value of a field now comes from. Without the groups (nothing was read) it does nothing.
 * @param {HTMLFormElement} form
 * @param {string} name One of `PREFILL_FIELD_NAMES`.
 * @param {'form'|'edited'|'empty'|'typed'} state
 * @param {string} locale
 */
export function updatePrefillBadge(form, name, state, locale) {
    const item = form.querySelector(`[data-prefill-field="${name}"]`);
    if (!item) return;
    const control = findControl(form, name);
    item.dataset.state = state;
    setBadge(control, findFieldBox(control), state, locale, item.dataset.compare || null);
    // The student took the value of the form, so there is nothing left to suggest.
    if (state === 'form') item.querySelector('.residence-prefill-suggestion')?.remove();
}

function readFieldLabel(form, control, name, messages) {
    if (name === 'contact_acknowledgement_accepted') return messages.acknowledgementName;
    const label = form.querySelector(`label[for="${control.id}"]`).cloneNode(true);
    label.querySelectorAll('input, select, small, .field-required-mark').forEach((element) => element.remove());
    return label.textContent.trim();
}

function listControls(form, names) {
    return names.map((name) => ({ name, control: findControl(form, name) }))
        .filter(({ control }) => control)
        .sort((left, right) => (left.control.compareDocumentPosition(right.control) & 4 ? -1 : 1));
}

/**
 * Moves the cursor to the first of these fields in the order they are shown.
 * @param {HTMLFormElement} form
 * @param {string[]} names
 * @param {FocusOptions} [options]
 */
export function focusFirstPrefillField(form, names, options) {
    listControls(form, names)[0]?.control.focus(options);
}

/**
 * Says which fields still stop the student and goes to the first one.
 * @param {HTMLFormElement} form
 * @param {string[]} names Field names, including an invalid `student_phone` and an unticked `contact_acknowledgement_accepted`.
 * @param {string} locale
 */
export function showMissingFields(form, names, locale) {
    clearMissingFields(form);
    const messages = getResidenceFormPrefillMessages(locale);
    const document = form.ownerDocument;
    const entries = listControls(form, names);
    if (entries.length === 0) return;
    const isMissing = ({ control }) => (control.type === 'checkbox' ? !control.checked : !control.value.trim());
    const join = (list) => list.map(({ name, control }) => readFieldLabel(form, control, name, messages)).join(messages.listSeparator);
    const missing = entries.filter(isMissing);
    const invalid = entries.filter((entry) => !isMissing(entry));
    const alert = createElement(document, 'div', 'residence-prefill-alert');
    alert.dataset.prefillMissing = 'true';
    alert.setAttribute('role', 'alert');
    if (missing.length) alert.append(createElement(document, 'p', '', format(messages.missingFields, { fields: join(missing) })));
    if (invalid.length) alert.append(createElement(document, 'p', '', format(messages.invalidFields, { fields: join(invalid) })));
    const panel = form.querySelector('[data-prefill-panel]');
    if (panel) panel.after(alert);
    else form.prepend(alert);
    entries.forEach(({ control }) => findFieldBox(control)?.classList.add('is-missing'));
    entries[0].control.focus();
}

/**
 * Takes the mark off the fields that are right now, and the whole message once none is left.
 * @param {HTMLFormElement} form
 * @param {string[]} names Fields that still stop the student.
 */
export function updateMissingFields(form, names) {
    if (!form.querySelector('[data-prefill-missing]')) return;
    if (names.length === 0) {
        clearMissingFields(form);
        return;
    }
    const boxes = new Set(listControls(form, names).map(({ control }) => findFieldBox(control)));
    form.querySelectorAll('.is-missing').forEach((element) => {
        if (!boxes.has(element)) element.classList.remove('is-missing');
    });
}

/** @param {HTMLFormElement} form Removes what `showMissingFields` added. */
export function clearMissingFields(form) {
    form.querySelector('[data-prefill-missing]')?.remove();
    form.querySelectorAll('.is-missing').forEach((element) => element.classList.remove('is-missing'));
}

// --- Fingerprint code -----------------------------------------------------------------------------------------------

/**
 * "Where is the code?" disclosure for the fingerprint code box.
 * @param {Document} document
 * @param {string} locale
 * @returns {HTMLDetailsElement}
 */
export function createFingerprintCodeHelp(document, locale) {
    const messages = getResidenceFormPrefillMessages(locale);
    const details = createElement(document, 'details', 'residence-code-help');
    details.append(
        createElement(document, 'summary', '', messages.codeHelpAction),
        createImage(document, { src: CODE_LOCATION_URL, alt: messages.codeHelpAlt, width: 1240, height: 698 }),
        createElement(document, 'p', '', messages.codeHelpText),
        createElement(document, 'p', '', messages.codeHelpNote)
    );
    return details;
}

/**
 * Shows under the fingerprint code box whether the code came from the form.
 * @param {HTMLInputElement} input `#field-fingerprint-code`, already inside its label.
 * @param {'form'|'edited'|'typed'} state
 * @param {string} locale
 * @param {{ comparison?: 'value'|null }} [options] Set when the code was read from a photo.
 */
export function updateFingerprintCodeBadge(input, state, locale, { comparison = null } = {}) {
    setBadge(input, input.closest('label'), state, locale, comparison);
}

// --- Preview of the chosen form -------------------------------------------------------------------------------------

/**
 * Dialog that shows the chosen PDF or photos page by page, next to which the student checks the details.
 * @param {Document} document
 * @param {object} options
 * @param {string} options.locale
 * @param {File[]} options.files One PDF, or one photo per page.
 * @param {(file: File, options: { document: Document, signal: AbortSignal }) => Promise<object|null>} options.openPreview See `createBulkDocumentPreviewOpener`.
 * @returns {{ element: HTMLDialogElement, open: () => Promise<void>, close: () => void, destroy: () => void }}
 */
export function createFormPreviewDialog(document, { locale, files, openPreview }) {
    const messages = getResidenceFormPrefillMessages(locale);
    let current = null;

    const dialog = createElement(document, 'dialog', 'bulk-preview residence-form-preview');
    applyLanguage(dialog, locale);
    dialog.setAttribute('aria-labelledby', 'residence-form-preview-title');
    const title = createElement(document, 'h3', 'bulk-preview-title', messages.previewTitle);
    title.id = 'residence-form-preview-title';
    const closeButton = createActionButton(document, 'preview-close', messages.previewClose);
    const header = createElement(document, 'header', 'bulk-preview-header');
    header.append(title, closeButton);
    const stage = createElement(document, 'div', 'bulk-preview-stage');
    stage.tabIndex = 0;
    stage.setAttribute('role', 'group');
    stage.setAttribute('aria-labelledby', title.id);
    const status = createElement(document, 'p', 'bulk-preview-status');
    status.setAttribute('role', 'status');
    const previousButton = createActionButton(document, 'preview-previous', messages.previewPrevious);
    const nextButton = createActionButton(document, 'preview-next', messages.previewNext);
    const counter = createElement(document, 'span', 'bulk-preview-counter');
    counter.setAttribute('aria-live', 'polite');
    const pager = createElement(document, 'div', 'bulk-preview-pager');
    pager.append(previousButton, counter, nextButton);
    const zoomButton = createActionButton(document, 'preview-zoom', messages.previewZoomIn);
    const toolbar = createElement(document, 'div', 'bulk-preview-toolbar');
    toolbar.append(pager, zoomButton);
    // Everything sits in one inner box, so a click on the dialog itself is always a click outside the box.
    const box = createElement(document, 'div', 'bulk-preview-box');
    box.append(header, stage, status, toolbar);
    dialog.append(box);

    function clearStage() {
        for (const canvas of stage.querySelectorAll('canvas')) canvas.width = canvas.height = 0;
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

    function updatePager() {
        const { pages, index } = current;
        const focused = document.activeElement;
        pager.hidden = pages.length < 2;
        previousButton.disabled = index === 0;
        nextButton.disabled = index >= pages.length - 1;
        // A disabled button loses keyboard focus, so the first and last page hand it to the other direction.
        if (focused === nextButton && nextButton.disabled) previousButton.focus();
        else if (focused === previousButton && previousButton.disabled) nextButton.focus();
        counter.textContent = pages.length ? format(messages.previewCounter, { page: index + 1, total: pages.length }) : '';
    }

    function resetPage(text) {
        clearStage();
        setZoom(false);
        zoomButton.disabled = true;
        showStatus(text);
        updatePager();
    }

    async function showPage(index) {
        const opened = current;
        opened.index = index;
        opened.renderController?.abort();
        const renderController = new AbortController();
        opened.renderController = renderController;
        resetPage(messages.previewLoading);
        const page = opened.pages[index];
        const canvas = page
            ? await page.preview.renderPage(page.pageNumber, { signal: renderController.signal }).catch(() => null)
            : null;
        if (current !== opened || renderController.signal.aborted) {
            if (canvas) canvas.width = canvas.height = 0;
            return;
        }
        if (!canvas) {
            showStatus(messages.previewFailed);
            return;
        }
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', format(messages.pageLabel, { page: index + 1 }));
        stage.replaceChildren(canvas);
        zoomButton.disabled = false;
        showStatus('');
        // On a wide screen the full width is readable at once; a phone first shows the whole page.
        setZoom(stage.clientWidth >= WIDE_STAGE_PX && canvas.width >= stage.clientWidth);
        stage.scrollTop = 0;
    }

    function step(offset) {
        const index = current ? current.index + offset : -1;
        // A page that could not be opened is null but still has its place.
        if (index >= 0 && index < current.pages.length) showPage(index);
    }

    // Safe to run twice: `close()` calls it directly and the browser also fires `close` (for example after Esc).
    function finish() {
        if (!current) return;
        const closed = current;
        current = null;
        closed.controller.abort();
        closed.renderController?.abort();
        closed.previews.forEach((preview) => preview?.destroy());
        clearStage();
        closed.opener?.focus?.();
    }

    function close() {
        if (!current) return;
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
        finish();
    }

    async function open() {
        close();
        const opened = {
            opener: document.activeElement, controller: new AbortController(), renderController: null, previews: [], pages: [], index: 0
        };
        current = opened;
        if (!dialog.isConnected) document.body.append(dialog);
        resetPage(messages.previewLoading);
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
        closeButton.focus();
        const options = { document, signal: opened.controller.signal };
        const previews = await Promise.all(files.map(async (file) => {
            try {
                return await openPreview(file, options);
            } catch {
                return null;
            }
        }));
        if (current !== opened) {
            previews.forEach((preview) => preview?.destroy());
            return;
        }
        opened.previews = previews;
        // A photo that cannot be opened keeps its page, so the page numbers stay right.
        opened.pages = previews.flatMap((preview) => (preview
            ? Array.from({ length: preview.pageCount }, (_, index) => ({ preview, pageNumber: index + 1 }))
            : [null]));
        await showPage(0);
    }

    dialog.addEventListener('click', (event) => {
        if (event.target === dialog) close();
        const action = event.target.closest('button[data-action]')?.dataset.action;
        if (action === 'preview-close') close();
        else if (action === 'preview-previous') step(-1);
        else if (action === 'preview-next') step(1);
        else if (action === 'preview-zoom') setZoom(!dialog.classList.contains('is-zoomed'));
    });
    dialog.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            close();
        }
    });
    dialog.addEventListener('close', () => {
        if (!dialog.open) finish();
    });

    return {
        element: dialog,
        open,
        close,
        destroy() {
            close();
            dialog.remove();
        }
    };
}

// --- Documents step -------------------------------------------------------------------------------------------------

/**
 * "2/4 pages: add pages 3 and 4", or "4/4" when nothing is missing.
 * @param {string} locale
 * @param {{ count: number, missing: number[] }} summary See `summarizeResidenceFormPages`.
 * @returns {string}
 */
export function formatFormPagesText(locale, { count, missing }) {
    const messages = getResidenceFormPrefillMessages(locale);
    const missingCount = PAGE_COUNT - count;
    if (missingCount <= 0) return messages.pagesComplete;
    const size = missingCount === 1 ? 'One' : missingCount === 2 ? 'Two' : 'Many';
    const items = missing.map((page) => format(messages.pageNumberItem, { page }));
    const last = items.pop();
    const pages = items.length ? items.join(messages.pageNumberSeparator) + messages.pageNumberLastSeparator + last : last;
    return format(messages.pagesProgress, { count, action: format(messages[`addPages${size}`], { pages }) });
}

const PAGE_STATUS_KEYS = { checking: 'pagesChecking', combining: 'pagesCombining', 'check-failed': 'pagesCheckFailed', 'file-unreadable': 'pagesFileUnreadable', 'not-form': 'errorNotForm', unchecked: 'pagesUnchecked' };
const PAGE_FAILURES = new Set(['check-failed', 'file-unreadable', 'not-form']);
const PAGE_NOTICE_KEYS = { 'duplicate-pages': 'noticeDuplicates', reordered: 'noticeReordered', 'other-pages-left': 'noticeOtherPages' };

/**
 * Page state of the residence form, shown in its document box.
 * @param {Document} document
 * @param {object} options
 * @param {string} options.locale
 * @param {{ count: number, missing: number[], isComplete: boolean, needsCodePage?: boolean }|null} [options.summary]
 * @param {boolean} [options.needsCodePage] The form has no printed code, so a photo of page 1 is needed; by default from the summary.
 * @param {'ready'|'checking'|'combining'|'check-failed'|'file-unreadable'|'not-form'|'unchecked'} [options.status]
 *   While `checking` or `combining` only that text is shown. `file-unreadable` and `not-form` are about the file chosen last. With `unchecked` the student may go on.
 * @param {string[]} [options.notices] From `composeResidenceForm`.
 * @returns {HTMLDivElement}
 */
export function createFormPagesNotice(document, { locale, summary = null, needsCodePage = summary?.needsCodePage === true, status = 'ready', notices = [] }) {
    const messages = getResidenceFormPrefillMessages(locale);
    const box = createElement(document, 'div', 'residence-pages');
    box.dataset.formPages = status;
    const addText = (text, className = '') => {
        const line = createElement(document, 'p', className, text);
        box.append(line);
        return line;
    };
    if (PAGE_STATUS_KEYS[status]) {
        const isFailure = PAGE_FAILURES.has(status);
        addText(messages[PAGE_STATUS_KEYS[status]], isFailure ? 'residence-pages-error' : '').setAttribute('role', isFailure ? 'alert' : 'status');
    }
    if (status === 'checking' || status === 'combining') return box;
    const actions = createElement(document, 'div', 'residence-pages-actions');
    if (status === 'check-failed' || status === 'unchecked') {
        actions.append(createActionButton(document, 'form-pages-retry', messages.retryAction, status === 'check-failed' ? 'primary' : 'secondary'));
    }
    if (summary && !summary.isComplete) {
        addText(formatFormPagesText(locale, summary), 'residence-pages-missing');
        actions.append(createActionButton(document, 'form-add-pages', messages.addPagesAction, 'primary'));
    } else if (summary && !needsCodePage) {
        addText(messages.pagesComplete, 'residence-pages-complete');
    }
    if (needsCodePage) {
        addText(summary?.isComplete ? messages.codePageNeeded : messages.codePageNeededIncomplete);
        actions.append(createActionButton(document, 'form-add-code-page', messages.addCodePageAction, 'primary'));
    }
    notices.filter((notice) => PAGE_NOTICE_KEYS[notice]).forEach((notice) => addText(messages[PAGE_NOTICE_KEYS[notice]], 'residence-pages-info'));
    if (actions.childElementCount) box.append(actions);
    return box;
}
