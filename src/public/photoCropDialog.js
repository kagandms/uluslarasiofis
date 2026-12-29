/** Lets the student crop, straighten and turn a photo on the device. Loaded only when somebody taps "Crop". */

import { getResidenceFormPrefillMessages } from './i18n/residence-form-prefill-messages.js';
import { CORNER_SEARCH_EDGE, findPageCorners } from '../shared/pageCorners.js';
import { chooseFlatSize, flattenQuad, measureQuad, moveCropCorner, turnCrop, WHOLE_PHOTO } from '../shared/pageQuad.js';
import { decodePhoto, readFileDimensions, toGrayscale } from './photoQualityCheck.js';

const PREVIEW_EDGE = 1200;
// What the stored document uses; the reader gets 2300 px.
const OUTPUT_EDGE = 2480;
const OUTPUT_QUALITY = 0.92;
const KEY_STEP = 0.02;
const LARGE_KEY_STEP = 0.1;
/** Free space around the picture, so a corner on its edge can still be held. */
const STAGE_MARGIN_PX = 26;
/** In the order of the corners of a crop. */
const CORNER_NAMES = Object.freeze(['cropTopLeft', 'cropTopRight', 'cropBottomRight', 'cropBottomLeft']);
const SVG = 'http://www.w3.org/2000/svg';
const ARROWS = Object.freeze({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] });

const isSame = (a, b) => a.turns === b.turns
    && a.corners.every((corner, index) => corner.every((value, axis) => Math.abs(value - b.corners[index][axis]) < 0.001));
const isWhole = (crop) => isSame(crop, WHOLE_PHOTO);

/** Decodes no larger than needed; some browsers stretch the picture when they shrink and turn it in one step. */
async function openUpright(file, longEdge, document) {
    const [photo, raw] = [await decodePhoto(file, longEdge, document), await readFileDimensions(file)];
    const ratio = photo.width / photo.height;
    const isTrue = !raw || [raw.width / raw.height, raw.height / raw.width].some((value) => Math.abs(value / ratio - 1) < 0.02);
    if (isTrue) return { photo, longEdge: raw ? Math.max(raw.width, raw.height) : Math.max(photo.width, photo.height) };
    photo.release();
    const whole = await decodePhoto(file, Infinity, document);
    return { photo: whole, longEdge: Math.max(whole.width, whole.height) };
}

/** Draws the whole upright photo, turned, over the canvas. */
function drawTurned(canvas, { image, width, height }, turns) {
    [canvas.width, canvas.height] = turns % 2 ? [height, width] : [width, height];
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turns * Math.PI / 2);
    context.drawImage(image, -width / 2, -height / 2, width, height);
}

/** @returns {typeof WHOLE_PHOTO|null} The sheet of paper on the photo, when it stands out clearly. */
function suggestCrop(photo, document) {
    const { gray, width, height } = toGrayscale(photo, CORNER_SEARCH_EDGE, document) ?? {};
    const corners = gray && findPageCorners(gray, width, height);
    return corners ? { turns: 0, corners } : null;
}

/**
 * Makes the cropped and flattened photo from the original, so cropping twice loses nothing.
 * @param {File} file
 * @param {typeof WHOLE_PHOTO} crop
 * @param {Document} document
 * @returns {Promise<File>}
 */
export async function renderPhotoCrop(file, crop, document) {
    // The same corners on the photo before it was turned; the order still tells what comes to the top left.
    let corners = crop.corners;
    for (let turn = 0; turn < crop.turns; turn += 1) corners = corners.map(([x, y]) => [y, 1 - x]);
    const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
    const share = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const { photo } = await openUpright(file, Math.ceil(OUTPUT_EDGE / share), document);
    const canvas = document.createElement('canvas');
    try {
        const { width, height } = photo;
        const left = Math.max(0, Math.floor(Math.min(...xs) * width) - 1);
        const top = Math.max(0, Math.floor(Math.min(...ys) * height) - 1);
        canvas.width = Math.min(width, Math.ceil(Math.max(...xs) * width) + 1) - left;
        canvas.height = Math.min(height, Math.ceil(Math.max(...ys) * height) + 1) - top;
        const context = canvas.getContext('2d', { willReadFrequently: true });
        // Transparent areas would turn black in a JPEG.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(photo.image, -left, -top, width, height);
        photo.release();
        const source = context.getImageData(0, 0, canvas.width, canvas.height);
        const flat = chooseFlatSize(corners, photo, OUTPUT_EDGE);
        [canvas.width, canvas.height] = [flat.width, flat.height];
        const target = context.createImageData(flat.width, flat.height);
        flattenQuad(source, corners.map(([x, y]) => [x * width - left, y * height - top]), target);
        context.putImageData(target, 0, 0);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', OUTPUT_QUALITY));
        if (!blob) throw new Error('PHOTO_CROP_FAILED');
        return new document.defaultView.File([blob], `${file.name.replace(/\.[^.]*$/u, '')}.jpg`, { type: 'image/jpeg' });
    } finally {
        photo.release();
        canvas.width = canvas.height = 0;
    }
}

/**
 * Opens the crop screen with the corners of the page already suggested. The back button of the phone closes it and does not leave the page.
 * @param {Document} document
 * @param {object} options
 * @param {string} options.locale
 * @param {number} options.page Shown in the title.
 * @param {File} options.file The photo as it was taken or chosen.
 * @param {typeof WHOLE_PHOTO|null} [options.crop] The part chosen before.
 * @returns {{ result: Promise<{ file: File, crop: typeof WHOLE_PHOTO|null }|null>, close: () => void }}
 *   `result` is null when nothing changes; with the whole photo it is the original file and `crop` is null.
 */
export function openPhotoCrop(document, { locale, page, file, crop: savedCrop = null }) {
    const view = document.defaultView;
    const messages = getResidenceFormPrefillMessages(locale);
    const firstCrop = savedCrop || WHOLE_PHOTO;
    let crop = firstCrop;
    let grip = null;
    let opened = null;
    let isOver = false;
    let settle;
    const result = new Promise((resolve) => { settle = resolve; });

    const create = (tag, className = '', text = '') => {
        const element = document.createElement(tag);
        if (className) element.className = className;
        element.textContent = text;
        return element;
    };
    const createButton = (text, onClick, kind = 'secondary') => {
        const button = create('button', `application-button application-button-${kind}`, text);
        button.type = 'button';
        button.addEventListener('click', onClick);
        return button;
    };

    const dialog = create('dialog', 'photo-crop');
    dialog.lang = locale;
    dialog.dir = locale === 'ar' ? 'rtl' : 'ltr';
    dialog.setAttribute('aria-labelledby', 'photo-crop-title');
    const title = create('h3', 'photo-crop-title', messages.cropTitle.replace('{page}', page));
    title.id = 'photo-crop-title';
    title.tabIndex = -1;
    const hint = create('p', 'photo-crop-hint', messages.cropHint);
    hint.id = 'photo-crop-hint';
    const stage = create('div', 'photo-crop-stage');
    // Left and right belong to the picture here, not to the direction of the language.
    stage.dir = 'ltr';
    const picture = create('div', 'photo-crop-picture');
    picture.hidden = true;
    const canvas = create('canvas');
    const overlay = document.createElementNS(SVG, 'svg');
    overlay.setAttribute('class', 'photo-crop-overlay');
    overlay.setAttribute('viewBox', '0 0 1 1');
    overlay.setAttribute('preserveAspectRatio', 'none');
    overlay.setAttribute('aria-hidden', 'true');
    const [shade, outline] = ['photo-crop-shade', 'photo-crop-outline'].map((className) => {
        const path = document.createElementNS(SVG, 'path');
        path.setAttribute('class', className);
        overlay.append(path);
        return path;
    });
    const handles = CORNER_NAMES.map((name, index) => {
        const handle = create('button', 'photo-crop-handle');
        handle.type = 'button';
        handle.dataset.corner = name;
        handle.setAttribute('aria-label', messages[name]);
        handle.setAttribute('aria-describedby', hint.id);
        addHandleEvents(handle, index);
        return handle;
    });
    picture.append(canvas, overlay, ...handles);
    stage.append(picture);
    const status = create('p', 'photo-crop-status', messages.cropLoading);
    status.setAttribute('role', 'status');
    const rotate = createButton(messages.cropRotate, () => change(turnCrop(crop), { shouldRedraw: true, shouldTell: true }));
    const reset = createButton(messages.cropReset, () => change(WHOLE_PHOTO, { shouldRedraw: true, shouldTell: true }));
    const cancel = createButton(messages.cropCancel, () => finish(null));
    const apply = createButton(messages.cropApply, () => void save(), 'primary');
    const tools = create('div', 'photo-crop-buttons');
    tools.append(rotate, reset);
    const answers = create('div', 'photo-crop-buttons');
    answers.append(cancel, apply);
    dialog.append(title, hint, stage, status, tools, answers);

    function setReady(isReady) {
        for (const button of [rotate, apply, ...handles]) button.disabled = !isReady;
        reset.disabled = !isReady || isWhole(crop);
    }

    /** The turned photo in its own pixels. */
    function readSize() {
        const { photo, longEdge } = opened;
        const scale = longEdge / Math.max(photo.width, photo.height);
        const size = [photo.width * scale, photo.height * scale];
        const [width, height] = crop.turns % 2 ? size.reverse() : size;
        return { width, height };
    }

    function layOut() {
        if (!opened) return;
        const { width, height } = canvas;
        const scale = Math.min((stage.clientWidth - 2 * STAGE_MARGIN_PX) / width, (stage.clientHeight - 2 * STAGE_MARGIN_PX) / height);
        if (!(scale > 0)) return;
        picture.style.width = `${width * scale}px`;
        picture.style.height = `${height * scale}px`;
    }

    function redraw() {
        drawTurned(canvas, opened.photo, crop.turns);
        layOut();
    }

    function change(next, { shouldRedraw = false, shouldTell = false } = {}) {
        crop = next;
        if (shouldRedraw) redraw();
        const page = `M${crop.corners.map((corner) => corner.join(' ')).join('L')}Z`;
        outline.setAttribute('d', page);
        shade.setAttribute('d', `M0 0H1V1H0Z${page}`);
        crop.corners.forEach(([x, y], index) => Object.assign(handles[index].style, { left: `${x * 100}%`, top: `${y * 100}%` }));
        // A disabled button would drop the focus.
        if (isWhole(crop) && document.activeElement === reset) rotate.focus();
        reset.disabled = isWhole(crop);
        // Only for the keyboard and the buttons: a finger would make a screen reader talk without end.
        if (shouldTell) {
            const { width, height } = measureQuad(crop.corners, { width: 100, height: 100 });
            status.textContent = messages.cropArea.replace('{width}', Math.round(width)).replace('{height}', Math.round(height));
        }
    }

    function addHandleEvents(handle, index) {
        const move = (point, options) => change(moveCropCorner(crop, index, point, readSize()), options);
        handle.addEventListener('pointerdown', (event) => {
            if (event.button || handle.disabled || grip) return;
            const box = canvas.getBoundingClientRect();
            const [x, y] = crop.corners[index];
            // The corner stays where the finger took it and does not jump under the finger.
            grip = { id: event.pointerId, box, x: event.clientX - x * box.width, y: event.clientY - y * box.height };
            handle.setPointerCapture?.(event.pointerId);
            status.textContent = '';
        });
        handle.addEventListener('pointermove', (event) => {
            if (grip?.id !== event.pointerId || handle.disabled) return;
            move([(event.clientX - grip.x) / grip.box.width, (event.clientY - grip.y) / grip.box.height]);
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
            handle.addEventListener(type, (event) => { if (grip?.id === event.pointerId) grip = null; });
        }
        handle.addEventListener('keydown', (event) => {
            const direction = ARROWS[event.key];
            if (!direction || handle.disabled) return;
            event.preventDefault();
            const step = event.shiftKey ? LARGE_KEY_STEP : KEY_STEP;
            move(crop.corners[index].map((value, axis) => value + direction[axis] * step), { shouldTell: true });
        });
    }

    async function load() {
        try {
            const next = await openUpright(file, PREVIEW_EDGE, document);
            if (isOver) {
                next.photo.release();
                return;
            }
            opened = next;
            picture.hidden = false;
            const suggestion = savedCrop ? null : suggestCrop(next.photo, document);
            change(suggestion ?? crop, { shouldRedraw: true });
            status.textContent = suggestion ? messages.cropSuggested : '';
            setReady(true);
        } catch {
            if (!isOver) status.textContent = messages.cropFailed;
        }
    }

    async function save() {
        if (isSame(crop, firstCrop)) {
            finish(null);
            return;
        }
        if (isWhole(crop)) {
            finish({ file, crop: null });
            return;
        }
        setReady(false);
        status.textContent = messages.cropSaving;
        try {
            const cropped = await renderPhotoCrop(file, crop, document);
            finish({ file: cropped, crop });
        } catch {
            if (isOver) return;
            status.textContent = messages.cropFailed;
            setReady(true);
        }
    }

    /** The first answer counts: the phone's back button may close the dialog itself and also move the history. */
    function finish(answer, { isBack = false } = {}) {
        if (isOver) return;
        isOver = true;
        view.removeEventListener('popstate', handleBack);
        view.removeEventListener('resize', layOut);
        if (!isBack) view.history.back();
        opened?.photo.release();
        canvas.width = canvas.height = 0;
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        dialog.remove();
        settle(answer);
    }

    function handleBack() {
        finish(null, { isBack: true });
    }

    dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        finish(null);
    });
    dialog.addEventListener('close', () => finish(null));
    dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        finish(null);
    });

    setReady(false);
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    title.focus();
    view.history.pushState(view.history.state, '');
    view.addEventListener('popstate', handleBack);
    view.addEventListener('resize', layOut);
    void load();
    return { result, close: () => finish(null) };
}
