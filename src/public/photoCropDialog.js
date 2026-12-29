/** Lets the student crop and turn a photo on the device. Loaded only when somebody taps "Crop". */

import { getResidenceFormPrefillMessages } from './i18n/residence-form-prefill-messages.js';
import { decodePhoto, readFileDimensions } from './photoQualityCheck.js';

const PREVIEW_EDGE = 1200;
// A little more than the stored document (2480 px) and the reader (2300 px) use.
const OUTPUT_EDGE = 2800;
const OUTPUT_QUALITY = 0.92;
// Below these limits a part of a page cannot be read; the reader also refuses long strips.
const MIN_SHARE = 0.3;
const MIN_EDGE_PX = 600;
const MAX_RATIO = 3;
const KEY_STEP = 0.02;
const LARGE_KEY_STEP = 0.1;
/** Free space around the picture, so a corner on its edge can still be held. */
const STAGE_MARGIN_PX = 26;
const CORNERS = Object.freeze([
    { name: 'cropTopLeft', isLeft: true, isTop: true },
    { name: 'cropTopRight', isLeft: false, isTop: true },
    { name: 'cropBottomLeft', isLeft: true, isTop: false },
    { name: 'cropBottomRight', isLeft: false, isTop: false }
]);
const ARROWS = Object.freeze({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] });

/** The whole photo, upright. `x`, `y`, `width` and `height` are shares of the turned picture. */
export const WHOLE_PHOTO = Object.freeze({ turns: 0, x: 0, y: 0, width: 1, height: 1 });

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** One quarter turn clockwise; the same part of the photo stays chosen. */
export function turnCrop({ turns, x, y, width, height }) {
    return { turns: (turns + 1) % 4, x: Math.max(0, 1 - y - height), y: x, width: height, height: width };
}

/**
 * Moves one corner while the opposite one stays.
 * @param {typeof WHOLE_PHOTO} crop
 * @param {{ isLeft: boolean, isTop: boolean }} corner
 * @param {{ x: number, y: number }} point Wanted place of the corner, as shares of the picture.
 * @param {{ width: number, height: number }} size The turned photo in its own pixels.
 * @returns {typeof WHOLE_PHOTO} Never outside the photo, never too small and never a strip.
 */
export function moveCropCorner(crop, { isLeft, isTop }, point, size) {
    const anchorX = isLeft ? crop.x + crop.width : crop.x;
    const anchorY = isTop ? crop.y + crop.height : crop.y;
    const roomX = (isLeft ? anchorX : 1 - anchorX) * size.width;
    const roomY = (isTop ? anchorY : 1 - anchorY) * size.height;
    const fit = (wanted, room, edge) => clamp(wanted, Math.min(room, Math.max(edge * MIN_SHARE, MIN_EDGE_PX)), room);
    let width = fit((isLeft ? anchorX - point.x : point.x - anchorX) * size.width, roomX, size.width);
    let height = fit((isTop ? anchorY - point.y : point.y - anchorY) * size.height, roomY, size.height);
    width = Math.min(roomX, Math.max(width, height / MAX_RATIO));
    height = Math.min(roomY, Math.max(height, width / MAX_RATIO));
    width = Math.min(width, height * MAX_RATIO) / size.width;
    height = Math.min(height, width * size.width * MAX_RATIO) / size.height;
    return { turns: crop.turns, x: isLeft ? anchorX - width : anchorX, y: isTop ? anchorY - height : anchorY, width, height };
}

const isWhole = ({ turns, width, height }) => turns === 0 && width > 0.999 && height > 0.999;
const isSame = (a, b) => Object.keys(WHOLE_PHOTO).every((key) => Math.abs(a[key] - b[key]) < 0.001);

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

/** Draws one part of an upright photo, turned, over the whole canvas. */
function drawTurned(canvas, image, [left, top, width, height], turns) {
    const context = canvas.getContext('2d');
    // Transparent areas would turn black in a JPEG.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = 'high';
    context.translate(canvas.width / 2, canvas.height / 2);
    context.rotate(turns * Math.PI / 2);
    const [across, down] = turns % 2 ? [canvas.height, canvas.width] : [canvas.width, canvas.height];
    context.drawImage(image, left, top, width, height, -across / 2, -down / 2, across, down);
    context.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * Makes the cropped photo from the original, so cropping twice loses nothing.
 * @param {File} file
 * @param {typeof WHOLE_PHOTO} crop
 * @param {Document} document
 * @returns {Promise<File>}
 */
export async function renderPhotoCrop(file, crop, document) {
    const { photo } = await openUpright(file, Math.ceil(OUTPUT_EDGE / Math.max(crop.width, crop.height)), document);
    const canvas = document.createElement('canvas');
    try {
        let part = crop;
        while (part.turns !== 0) part = turnCrop(part);
        const area = [part.x * photo.width, part.y * photo.height, part.width * photo.width, part.height * photo.height];
        const scale = Math.min(1, OUTPUT_EDGE / Math.max(area[2], area[3]));
        const [width, height] = [area[2], area[3]].map((edge) => Math.max(1, Math.round(edge * scale)));
        [canvas.width, canvas.height] = crop.turns % 2 ? [height, width] : [width, height];
        drawTurned(canvas, photo.image, area, crop.turns);
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', OUTPUT_QUALITY));
        if (!blob) throw new Error('PHOTO_CROP_FAILED');
        return new document.defaultView.File([blob], `${file.name.replace(/\.[^.]*$/u, '')}.jpg`, { type: 'image/jpeg' });
    } finally {
        photo.release();
        canvas.width = canvas.height = 0;
    }
}

/**
 * Opens the crop screen. The back button of the phone closes it and does not leave the page.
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
    const shade = create('div', 'photo-crop-shade');
    const frame = create('div', 'photo-crop-frame');
    shade.append(frame);
    const handles = CORNERS.map((corner) => {
        const handle = create('button', 'photo-crop-handle');
        handle.type = 'button';
        handle.dataset.corner = corner.name;
        handle.setAttribute('aria-label', messages[corner.name]);
        handle.setAttribute('aria-describedby', hint.id);
        addHandleEvents(handle, corner);
        return handle;
    });
    picture.append(canvas, shade, ...handles);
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
        const { photo } = opened;
        [canvas.width, canvas.height] = crop.turns % 2 ? [photo.height, photo.width] : [photo.width, photo.height];
        drawTurned(canvas, photo.image, [0, 0, photo.width, photo.height], crop.turns);
        layOut();
    }

    function change(next, { shouldRedraw = false, shouldTell = false } = {}) {
        crop = next;
        if (shouldRedraw) redraw();
        const percent = (share) => `${share * 100}%`;
        Object.assign(frame.style, { left: percent(crop.x), top: percent(crop.y), width: percent(crop.width), height: percent(crop.height) });
        CORNERS.forEach(({ isLeft, isTop }, index) => Object.assign(handles[index].style, {
            left: percent(isLeft ? crop.x : crop.x + crop.width), top: percent(isTop ? crop.y : crop.y + crop.height)
        }));
        // A disabled button would drop the focus.
        if (isWhole(crop) && document.activeElement === reset) rotate.focus();
        reset.disabled = isWhole(crop);
        // Only for the keyboard and the buttons: a finger would make a screen reader talk without end.
        if (shouldTell) {
            status.textContent = messages.cropArea.replace('{width}', Math.round(crop.width * 100)).replace('{height}', Math.round(crop.height * 100));
        }
    }

    function addHandleEvents(handle, corner) {
        let grip = null;
        const readPlace = () => ({
            x: corner.isLeft ? crop.x : crop.x + crop.width, y: corner.isTop ? crop.y : crop.y + crop.height
        });
        const move = (place, options) => change(moveCropCorner(crop, corner, place, readSize()), options);
        handle.addEventListener('pointerdown', (event) => {
            if (event.button || handle.disabled) return;
            const box = canvas.getBoundingClientRect();
            const place = readPlace();
            // The corner stays where the finger took it and does not jump under the finger.
            grip = { id: event.pointerId, box, x: event.clientX - place.x * box.width, y: event.clientY - place.y * box.height };
            handle.setPointerCapture?.(event.pointerId);
            status.textContent = '';
        });
        handle.addEventListener('pointermove', (event) => {
            if (grip?.id !== event.pointerId || handle.disabled) return;
            move({ x: (event.clientX - grip.x) / grip.box.width, y: (event.clientY - grip.y) / grip.box.height });
        });
        for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, () => { grip = null; });
        handle.addEventListener('keydown', (event) => {
            const direction = ARROWS[event.key];
            if (!direction || handle.disabled) return;
            event.preventDefault();
            const step = event.shiftKey ? LARGE_KEY_STEP : KEY_STEP;
            const place = readPlace();
            move({ x: place.x + direction[0] * step, y: place.y + direction[1] * step }, { shouldTell: true });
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
            change(crop, { shouldRedraw: true });
            status.textContent = '';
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
