/** Lets the student crop and turn photos on the device with the crop box the office already used. Loaded only when a photo is taken. */

import { getResidenceFormPrefillMessages } from './i18n/residence-form-prefill-messages.js';
import { decodePhoto, readFileDimensions } from './photoQualityCheck.js';

const PREVIEW_EDGE = 1600;
// What the stored document uses; the reader gets 2300 px.
const OUTPUT_EDGE = 2480;
const OUTPUT_QUALITY = 0.92;
// A smaller part cannot be read, and the reader refuses long strips.
const MIN_EDGE_PX = 600;
const MAX_RATIO = 3;
const MAX_FINE_DEGREES = 15;
const FINE_STEP = 0.5;
const KEY_STEP_PX = 6;
const ARROWS = Object.freeze({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] });

async function loadCropper() {
    // Without the styles the box would not be usable, so both must arrive.
    const [module] = await Promise.all([import('cropperjs'), import('./photoCropDialog.css')]);
    return module.default;
}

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

function toJpeg(canvas, quality) {
    return new Promise((resolve, reject) => {
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PHOTO_CROP_FAILED'))), 'image/jpeg', quality);
    });
}

/** A small upright picture to work on; a 12 MP photo in the page would make an old phone slow or close the tab. */
async function createPreview(file, document) {
    const { photo, longEdge } = await openUpright(file, PREVIEW_EDGE, document);
    const canvas = document.createElement('canvas');
    try {
        const scale = Math.min(1, PREVIEW_EDGE / Math.max(photo.width, photo.height));
        canvas.width = Math.round(photo.width * scale);
        canvas.height = Math.round(photo.height * scale);
        const context = canvas.getContext('2d');
        // Transparent areas would turn black in a JPEG.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(photo.image, 0, 0, canvas.width, canvas.height);
        const { width, height } = canvas;
        return { blob: await toJpeg(canvas, 0.85), width, height, longEdge };
    } finally {
        photo.release();
        canvas.width = canvas.height = 0;
    }
}

/**
 * Cuts the chosen box out of the original photo, so the small preview costs no detail.
 * @param {File} file
 * @param {{ x: number, y: number, width: number, height: number, rotate: number, previewWidth: number, previewHeight: number }} crop
 *   The box in pixels of the preview after it was turned by `rotate` degrees, as Cropper.js gives it.
 * @param {Document} document
 * @returns {Promise<File>}
 */
export async function renderPhotoCrop(file, crop, document) {
    const boxEdge = Math.max(crop.width, crop.height);
    const { photo } = await openUpright(file, Math.ceil(OUTPUT_EDGE * Math.max(crop.previewWidth, crop.previewHeight) / boxEdge), document);
    const canvas = document.createElement('canvas');
    try {
        const zoom = photo.width / crop.previewWidth;
        const scale = Math.min(zoom, OUTPUT_EDGE / boxEdge);
        canvas.width = Math.max(1, Math.round(crop.width * scale));
        canvas.height = Math.max(1, Math.round(crop.height * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.imageSmoothingQuality = 'high';
        const angle = crop.rotate * Math.PI / 180;
        const [cos, sin] = [Math.abs(Math.cos(angle)), Math.abs(Math.sin(angle))];
        // The turned picture stands in the smallest upright frame around it; the box is measured from the corner of that frame.
        const middleX = (crop.previewWidth * cos + crop.previewHeight * sin) / 2 - crop.x;
        const middleY = (crop.previewWidth * sin + crop.previewHeight * cos) / 2 - crop.y;
        context.scale(scale, scale);
        context.translate(middleX, middleY);
        context.rotate(angle);
        context.drawImage(photo.image, -crop.previewWidth / 2, -crop.previewHeight / 2, crop.previewWidth, crop.previewHeight);
        const blob = await toJpeg(canvas, OUTPUT_QUALITY);
        return new document.defaultView.File([blob], `${file.name.replace(/\.[^.]*$/u, '')}.jpg`, { type: 'image/jpeg' });
    } finally {
        photo.release();
        canvas.width = canvas.height = 0;
    }
}

/**
 * Shows the photos one after the other. Every photo can go on whole or cropped with one tap; closing the screen, also with the
 * back button of the phone, leaves the rest as it is.
 * @param {Document} document
 * @param {object} options
 * @param {string} options.locale
 * @param {{ file: File, page: number, crop?: object|null }[]} options.photos `file` is the photo as it was taken, `crop` the box chosen before.
 * @param {(index: number, answer: { file: File, crop: object|null }) => void} options.onAnswer Called for every decided photo; without a
 *   crop `file` is the original.
 * @param {() => Promise<Function>} [options.loadCropper] Gives the Cropper.js class.
 * @returns {{ result: Promise<{ hasFailed: boolean }>, close: () => void }}
 */
export function openPhotoCrop(document, { locale, photos, onAnswer, loadCropper: load = loadCropper }) {
    const view = document.defaultView;
    const messages = getResidenceFormPrefillMessages(locale);
    let index = 0;
    let cropper = null;
    let preview = null;
    let turns = 0;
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
    const title = create('h3', 'photo-crop-title');
    title.id = 'photo-crop-title';
    title.tabIndex = -1;
    const counter = create('span', 'photo-crop-counter');
    counter.dir = 'ltr';
    counter.hidden = photos.length < 2;
    const closeButton = createButton(messages.previewClose, () => finish());
    closeButton.classList.add('photo-crop-close');
    const header = create('header', 'photo-crop-header');
    header.append(title, counter, closeButton);

    const stage = create('div', 'photo-crop-stage');
    // Left and right belong to the picture here, not to the direction of the language.
    stage.dir = 'ltr';
    stage.tabIndex = 0;
    stage.setAttribute('role', 'group');
    stage.setAttribute('aria-label', messages.cropFrame);
    const status = create('p', 'photo-crop-status');
    status.setAttribute('role', 'status');

    const slider = create('input', 'photo-crop-slider');
    Object.assign(slider, { type: 'range', min: -MAX_FINE_DEGREES, max: MAX_FINE_DEGREES, step: FINE_STEP, value: 0 });
    slider.setAttribute('aria-label', messages.cropFine);
    slider.addEventListener('input', turnFine);
    const createStep = (text, label, step) => {
        const button = createButton(text, () => {
            slider.value = Number(slider.value) + step;
            turnFine();
        });
        button.setAttribute('aria-label', label);
        return button;
    };
    const less = createStep('−', messages.cropTurnLeft, -FINE_STEP);
    const more = createStep('+', messages.cropTurnRight, FINE_STEP);
    const fine = create('div', 'photo-crop-fine');
    // Minus turns to the left in every language.
    fine.dir = 'ltr';
    fine.append(less, slider, more);
    const quarter = createButton(messages.cropRotate, turnQuarter);
    const tools = create('div', 'photo-crop-tools');
    tools.append(fine, quarter);

    const whole = createButton(messages.cropWhole, () => answer({ file: photos[index].file, crop: null }));
    const apply = createButton(messages.cropApply, () => void save(), 'primary');
    const wholeAll = createButton(messages.cropWholeAll, () => {
        for (; index < photos.length; index += 1) onAnswer(index, { file: photos[index].file, crop: null });
        finish();
    });
    wholeAll.classList.add('photo-crop-all');
    const answers = create('div', 'photo-crop-answers');
    answers.append(apply, whole, wholeAll);
    dialog.append(header, stage, status, tools, answers);

    function setReady(isReady) {
        for (const control of [slider, less, more, quarter, apply]) control.disabled = !isReady;
    }

    function clearPhoto() {
        cropper?.destroy();
        cropper = null;
        if (preview) view.URL.revokeObjectURL(preview.url);
        preview = null;
        stage.replaceChildren();
    }

    function turnFine() {
        cropper?.rotateTo(turns * 90 + Number(slider.value));
    }

    /** After a quarter turn the picture is fitted again; the box then stands over nine tenths of it, as at the start. */
    function turnQuarter() {
        turns = (turns + 1) % 4;
        slider.value = 0;
        cropper.clear();
        cropper.rotateTo(turns * 90);
        const [container, picture] = [cropper.getContainerData(), cropper.getCanvasData()];
        const scale = Math.min(container.width / picture.width, container.height / picture.height);
        const [width, height] = [picture.width * scale, picture.height * scale];
        const [left, top] = [(container.width - width) / 2, (container.height - height) / 2];
        cropper.setCanvasData({ left, top, width, height });
        cropper.crop();
        cropper.setCropBoxData({ left: left + width * 0.05, top: top + height * 0.05, width: width * 0.9, height: height * 0.9 });
    }

    stage.addEventListener('keydown', (event) => {
        const direction = ARROWS[event.key];
        if (!direction || !cropper || event.target !== stage) return;
        event.preventDefault();
        const box = cropper.getCropBoxData();
        const [across, down] = direction.map((value) => value * KEY_STEP_PX);
        cropper.setCropBoxData(event.shiftKey ? { ...box, width: box.width + across, height: box.height + down }
            : { ...box, left: box.left + across, top: box.top + down });
    });

    async function show() {
        const shown = index;
        const isCurrent = () => !isOver && shown === index;
        const { file, page, crop } = photos[shown];
        clearPhoto();
        setReady(false);
        whole.disabled = false;
        wholeAll.hidden = photos.length - shown < 2;
        title.textContent = messages.cropTitle.replace('{page}', page);
        counter.textContent = `${shown + 1} / ${photos.length}`;
        status.textContent = messages.cropLoading;
        title.focus();
        try {
            const [Cropper, made] = await Promise.all([load(), createPreview(file, document)]);
            if (!isCurrent()) return;
            preview = { ...made, url: view.URL.createObjectURL(made.blob) };
            const image = create('img');
            image.alt = '';
            image.src = preview.url;
            await image.decode();
            if (!isCurrent()) return;
            stage.append(image);
            turns = crop?.turns ?? 0;
            slider.value = crop ? crop.rotate - turns * 90 : 0;
            cropper = new Cropper(image, {
                viewMode: 1, dragMode: 'move', autoCropArea: 0.9, guides: true, center: true, highlight: false,
                cropBoxMovable: true, cropBoxResizable: true, toggleDragModeOnDblclick: false,
                minCropBoxWidth: 64, minCropBoxHeight: 64,
                // The preview is upright already; and the box stays when the phone changes the height of the window.
                checkOrientation: false, checkCrossOrigin: false, restore: true,
                data: crop ? { x: crop.x, y: crop.y, width: crop.width, height: crop.height, rotate: crop.rotate } : null,
                ready() {
                    if (!isCurrent()) return;
                    status.textContent = '';
                    setReady(true);
                }
            });
        } catch {
            // The photo itself is kept; only this screen cannot help.
            if (isCurrent()) finish({ hasFailed: true });
        }
    }

    function answer(value) {
        onAnswer(index, value);
        index += 1;
        if (index < photos.length) void show();
        else finish();
    }

    async function save() {
        const { x, y, width, height, rotate } = cropper.getData();
        const pixels = preview.longEdge / Math.max(preview.width, preview.height);
        const wanted = Math.min(MIN_EDGE_PX, Math.min(preview.width, preview.height) * pixels * 0.9);
        if (Math.min(width, height) * pixels < wanted || Math.max(width / height, height / width) > MAX_RATIO) {
            status.textContent = messages.cropTooSmall;
            return;
        }
        const crop = { x, y, width, height, rotate, turns, previewWidth: preview.width, previewHeight: preview.height };
        const saved = index;
        setReady(false);
        whole.disabled = true;
        status.textContent = messages.cropSaving;
        try {
            const file = await renderPhotoCrop(photos[saved].file, crop, document);
            if (!isOver) answer({ file, crop });
        } catch {
            if (isOver) return;
            status.textContent = messages.cropFailed;
            setReady(true);
            whole.disabled = false;
        }
    }

    /** The first end counts: the phone's back button may close the dialog itself and also move the history. */
    function finish({ hasFailed = false, isBack = false } = {}) {
        if (isOver) return;
        isOver = true;
        view.removeEventListener('popstate', handleBack);
        if (!isBack) view.history.back();
        clearPhoto();
        if (dialog.open && typeof dialog.close === 'function') dialog.close();
        dialog.remove();
        settle({ hasFailed });
    }

    function handleBack() {
        finish({ isBack: true });
    }

    dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        finish();
    });
    dialog.addEventListener('close', () => finish());
    dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        finish();
    });

    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    view.history.pushState(view.history.state, '');
    view.addEventListener('popstate', handleBack);
    void show();
    return { result, close: () => finish() };
}
