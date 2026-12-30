/**
 * Verifies form value cells directly from the student's original photo or rendered PDF page on the device.
 * Only small anchor previews and the bounding boxes of the needed value cells are read into pixel arrays.
 */

import { CELL, measureCell } from '../shared/residenceFormCells.js';

const TURNS = [0, 90, 180, 270];
const SMALL_LONG_EDGE = 480;
const BOUNDS_TOLERANCE_PX = 2;
const MIN_ANCHOR_TO_PAGE_RATIO = 1.15;
const MIN_BEST_TO_SECOND_RATIO = 1.25;
const MIN_CELL_HEIGHT_UNITS = 10;
const MAX_CELL_HEIGHT_UNITS = 120;
const TILE_GRID = 8;

function releaseCanvas(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
}

/** Converts an RGBA pixel buffer to ITU-R BT.601 grayscale bytes. */
export function rgbaToGray(rgba, width, height) {
    const count = width * height;
    const gray = new Uint8Array(count);
    for (let i = 0; i < count; i += 1) {
        const base = i * 4;
        gray[i] = (77 * rgba[base] + 150 * rgba[base + 1] + 29 * rgba[base + 2] + 128) >> 8;
    }
    return gray;
}

/** Downsamples a grayscale buffer using bilinear sampling so its longer edge fits within `maxLongEdge`. */
export function downsampleGray(gray, width, height, maxLongEdge = SMALL_LONG_EDGE) {
    const longEdge = Math.max(width, height);
    if (longEdge <= maxLongEdge) return { gray, width, height };
    const scale = maxLongEdge / longEdge;
    const smallW = Math.max(8, Math.round(width * scale));
    const smallH = Math.max(8, Math.round(height * scale));
    const out = new Uint8Array(smallW * smallH);
    for (let y = 0; y < smallH; y += 1) {
        const sy = Math.min(height - 1, Math.max(0, ((y + 0.5) * height) / smallH - 0.5));
        const y0 = Math.floor(sy);
        const y1 = Math.min(height - 1, y0 + 1);
        const fy = sy - y0;
        for (let x = 0; x < smallW; x += 1) {
            const sx = Math.min(width - 1, Math.max(0, ((x + 0.5) * width) / smallW - 0.5));
            const x0 = Math.floor(sx);
            const x1 = Math.min(width - 1, x0 + 1);
            const fx = sx - x0;
            const g00 = gray[y0 * width + x0];
            const g10 = gray[y0 * width + x1];
            const g01 = gray[y1 * width + x0];
            const g11 = gray[y1 * width + x1];
            const top = g00 + (g10 - g00) * fx;
            const bot = g01 + (g11 - g01) * fx;
            out[y * smallW + x] = Math.round(top + (bot - top) * fy);
        }
    }
    return { gray: out, width: smallW, height: smallH };
}

/** Maps a point from engine pixels back into sent picture pixels for a clockwise turn of 0/90/180/270 degrees. */
export function enginePointToSent(x, y, turn, sentWidth, sentHeight) {
    if (turn === 90) return [y, sentHeight - x];
    if (turn === 180) return [sentWidth - x, sentHeight - y];
    if (turn === 270) return [sentWidth - y, x];
    return [x, y];
}

function estimateTileBackgrounds(gray, width, height, cols, rows) {
    const tileBg = new Float32Array(cols * rows);
    const samples = [];
    const numericSort = (a, b) => a - b;
    for (let ty = 0; ty < rows; ty += 1) {
        const y0 = Math.floor((ty * height) / rows);
        const y1 = Math.floor(((ty + 1) * height) / rows);
        for (let tx = 0; tx < cols; tx += 1) {
            const x0 = Math.floor((tx * width) / cols);
            const x1 = Math.floor(((tx + 1) * width) / cols);
            samples.length = 0;
            const stepY = Math.max(1, Math.floor((y1 - y0) / 16));
            const stepX = Math.max(1, Math.floor((x1 - x0) / 16));
            for (let y = y0; y < y1; y += stepY) {
                for (let x = x0; x < x1; x += stepX) samples.push(gray[y * width + x]);
            }
            samples.sort(numericSort);
            tileBg[ty * cols + tx] = samples.length
                ? samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.8))]
                : 255;
        }
    }
    return tileBg;
}

/** Prefix-summed edge + local-ink map so uneven shadows do not look like printed labels. */
function buildActivityIntegral(gray, width, height) {
    const cols = Math.min(TILE_GRID, Math.max(1, Math.floor(width / 16)));
    const rows = Math.min(TILE_GRID, Math.max(1, Math.floor(height / 16)));
    const tileBg = estimateTileBackgrounds(gray, width, height, cols, rows);
    const stride = width + 1;
    const integral = new Float64Array((width + 1) * (height + 1));

    for (let y = 0; y < height; y += 1) {
        const ty = Math.min(rows - 1, Math.floor((y * rows) / height));
        const yPrev = Math.max(0, y - 1);
        const yNext = Math.min(height - 1, y + 1);
        let rowSum = 0;
        for (let x = 0; x < width; x += 1) {
            const tx = Math.min(cols - 1, Math.floor((x * cols) / width));
            const bg = tileBg[ty * cols + tx];
            const gx = Math.abs(gray[y * width + Math.min(width - 1, x + 1)] - gray[y * width + Math.max(0, x - 1)]);
            const gy = Math.abs(gray[yNext * width + x] - gray[yPrev * width + x]);
            const edge = (gx + gy) * 0.5;
            const ink = Math.max(0, bg - gray[y * width + x]);
            rowSum += edge + ink;
            integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + rowSum;
        }
    }
    return { integral, stride };
}

function sumRect(integral, stride, x0, y0, x1, y1) {
    return integral[y1 * stride + x1] - integral[y0 * stride + x1]
        - integral[y1 * stride + x0] + integral[y0 * stride + x0];
}

function fitsEngineBounds(turn, sentWidth, sentHeight, anchors, items) {
    const engW = turn === 90 || turn === 270 ? sentHeight : sentWidth;
    const engH = turn === 90 || turn === 270 ? sentWidth : sentHeight;
    const inside = (x, y) => x >= -BOUNDS_TOLERANCE_PX && x <= engW + BOUNDS_TOLERANCE_PX
        && y >= -BOUNDS_TOLERANCE_PX && y <= engH + BOUNDS_TOLERANCE_PX;
    for (const [l, t, r, b] of anchors) {
        if (!inside(l, t) || !inside(r, b)) return false;
    }
    for (const item of items) {
        if (!Array.isArray(item?.quad)) continue;
        for (const [x, y] of item.quad) {
            if (!inside(x, y)) return false;
        }
    }
    return true;
}

/**
 * Finds the 0/90/180/270° clockwise rotation from the sent picture to the engine picture using image bounds and
 * ink/edge density inside the printed label anchor boxes. Returns `null` when no turn is clearly best.
 * @param {Uint8Array} smallGray Downsampled grayscale pixels of the sent picture.
 * @param {number} smallWidth
 * @param {number} smallHeight
 * @param {number} sentWidth
 * @param {number} sentHeight
 * @param {Array<[number, number, number, number]>} anchors
 * @param {Array<{ quad: Array<[number, number]> }>} [items]
 * @returns {0|90|180|270|null}
 */
export function detectTurn(smallGray, smallWidth, smallHeight, sentWidth, sentHeight, anchors, items = []) {
    if (!(smallGray instanceof Uint8Array) || smallWidth < 8 || smallHeight < 8
        || !(sentWidth > 0) || !(sentHeight > 0) || !Array.isArray(anchors) || anchors.length === 0) {
        return null;
    }
    const { integral, stride } = buildActivityIntegral(smallGray, smallWidth, smallHeight);
    const pageDensity = sumRect(integral, stride, 0, 0, smallWidth, smallHeight) / (smallWidth * smallHeight);
    if (!(pageDensity > 0)) return null;

    const candidates = [];
    for (const turn of TURNS) {
        if (!fitsEngineBounds(turn, sentWidth, sentHeight, anchors, items)) continue;
        let totalActivity = 0;
        let totalPixels = 0;
        for (const [l, t, r, b] of anchors) {
            const [xA, yA] = enginePointToSent(l, t, turn, sentWidth, sentHeight);
            const [xB, yB] = enginePointToSent(r, b, turn, sentWidth, sentHeight);
            const rx0 = Math.max(0, Math.floor((Math.min(xA, xB) * smallWidth) / sentWidth));
            const rx1 = Math.min(smallWidth, Math.ceil((Math.max(xA, xB) * smallWidth) / sentWidth));
            const ry0 = Math.max(0, Math.floor((Math.min(yA, yB) * smallHeight) / sentHeight));
            const ry1 = Math.min(smallHeight, Math.ceil((Math.max(yA, yB) * smallHeight) / sentHeight));
            if (rx1 <= rx0 || ry1 <= ry0) continue;
            totalActivity += sumRect(integral, stride, rx0, ry0, rx1, ry1);
            totalPixels += (rx1 - rx0) * (ry1 - ry0);
        }
        if (totalPixels > 0) candidates.push({ turn, density: totalActivity / totalPixels });
    }
    if (candidates.length === 0) return null;

    candidates.sort((a, b) => b.density - a.density);
    const [best, second] = candidates;
    if (!(best.density >= pageDensity * MIN_ANCHOR_TO_PAGE_RATIO)) return null;
    if (second && !(best.density >= second.density * MIN_BEST_TO_SECOND_RATIO)) return null;
    return best.turn;
}

function solveLinear(matrix, vector) {
    const rows = matrix.map((row, index) => [...row, vector[index]]);
    for (let col = 0; col < rows.length; col += 1) {
        let pivot = col;
        for (let row = col + 1; row < rows.length; row += 1) {
            if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
        }
        if (Math.abs(rows[pivot][col]) < 1e-9) return null;
        [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
        for (let row = 0; row < rows.length; row += 1) {
            if (row === col) continue;
            const factor = rows[row][col] / rows[col][col];
            for (let index = col; index <= rows.length; index += 1) rows[row][index] -= factor * rows[col][index];
        }
    }
    return rows.map((row, index) => row[rows.length] / row[index]);
}

function computeStats(quad) {
    const mx = quad.reduce((sum, [x]) => sum + x, 0) / 4;
    const my = quad.reduce((sum, [, y]) => sum + y, 0) / 4;
    const scale = Math.max(...quad.map(([x, y]) => Math.hypot(x - mx, y - my))) || 1;
    return { mx, my, scale };
}

/**
 * Solves an 8-DOF planar homography mapping `fromQuad` points `(u, v)` to `toQuad` points `(x, y)`.
 * Returns `[h0, h1, h2, h3, h4, h5, h6, h7]` with implicit `h8 = 1`, or `null` when degenerate.
 */
export function solveHomography(fromQuad, toQuad) {
    if (!Array.isArray(fromQuad) || !Array.isArray(toQuad) || fromQuad.length !== 4 || toQuad.length !== 4) return null;
    const fromStats = computeStats(fromQuad);
    const toStats = computeStats(toQuad);
    const matrix = Array.from({ length: 8 }, () => Array(8).fill(0));
    const vector = Array(8).fill(0);

    for (let i = 0; i < 4; i += 1) {
        const u = (fromQuad[i][0] - fromStats.mx) / fromStats.scale;
        const v = (fromQuad[i][1] - fromStats.my) / fromStats.scale;
        const x = (toQuad[i][0] - toStats.mx) / toStats.scale;
        const y = (toQuad[i][1] - toStats.my) / toStats.scale;
        const r0 = 2 * i;
        const r1 = r0 + 1;
        matrix[r0] = [u, v, 1, 0, 0, 0, -u * x, -v * x];
        vector[r0] = x;
        matrix[r1] = [0, 0, 0, u, v, 1, -u * y, -v * y];
        vector[r1] = y;
    }

    const h = solveLinear(matrix, vector);
    if (!h) return null;

    // Compose unnormalization: H = T_to^-1 * H_norm * T_from.
    const a = 1 / fromStats.scale;
    const bu = -fromStats.mx / fromStats.scale;
    const bv = -fromStats.my / fromStats.scale;
    const s = toStats.scale;
    const tx = toStats.mx;
    const ty = toStats.my;

    const r00 = s * h[0] * a + tx * h[6] * a;
    const r01 = s * h[1] * a + tx * h[7] * a;
    const r02 = s * (h[0] * bu + h[1] * bv + h[2]) + tx * (h[6] * bu + h[7] * bv + 1);
    const r10 = s * h[3] * a + ty * h[6] * a;
    const r11 = s * h[4] * a + ty * h[7] * a;
    const r12 = s * (h[3] * bu + h[4] * bv + h[5]) + ty * (h[6] * bu + h[7] * bv + 1);
    const r20 = h[6] * a;
    const r21 = h[7] * a;
    const r22 = h[6] * bu + h[7] * bv + 1;

    if (Math.abs(r22) < 1e-12) return null;
    return [r00 / r22, r01 / r22, r02 / r22, r10 / r22, r11 / r22, r12 / r22, r20 / r22, r21 / r22];
}

/** Computes the target cell pixel height at `CELL.scale` from the quad's aspect ratio. */
export function computeTargetCellHeight(quad) {
    if (!Array.isArray(quad) || quad.length !== 4) return null;
    const [p0, p1, p2, p3] = quad;
    const avgWidth = (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p3[0], p2[1] - p3[1])) / 2;
    const avgHeight = (Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1])) / 2;
    if (!(avgWidth > 0) || !(avgHeight > 0)) return null;
    const heightUnits = CELL.width * (avgHeight / avgWidth);
    if (heightUnits < MIN_CELL_HEIGHT_UNITS || heightUnits > MAX_CELL_HEIGHT_UNITS) return null;
    return Math.round(heightUnits * CELL.scale);
}

/** Warps `srcQuad` (clockwise from top-left) from a cropped grayscale region into `dstW x dstH` via bilinear sampling. */
export function warpQuadToGray(srcGray, srcW, srcH, srcQuad, dstW, dstH, { offsetX = 0, offsetY = 0 } = {}) {
    if (!(srcGray instanceof Uint8Array) || srcW < 1 || srcH < 1 || dstW < 1 || dstH < 1) return null;
    const localQuad = srcQuad.map(([x, y]) => [x - offsetX, y - offsetY]);
    const h = solveHomography([[0, 0], [dstW, 0], [dstW, dstH], [0, dstH]], localQuad);
    if (!h) return null;

    const out = new Uint8Array(dstW * dstH);
    const maxX = srcW - 1;
    const maxY = srcH - 1;
    for (let y = 0; y < dstH; y += 1) {
        const v = y + 0.5;
        const rowBase = y * dstW;
        for (let x = 0; x < dstW; x += 1) {
            const u = x + 0.5;
            const denom = h[6] * u + h[7] * v + 1;
            if (Math.abs(denom) < 1e-9) return null;
            const lx = Math.max(0, Math.min(maxX, (h[0] * u + h[1] * v + h[2]) / denom - 0.5));
            const ly = Math.max(0, Math.min(maxY, (h[3] * u + h[4] * v + h[5]) / denom - 0.5));
            const x0 = Math.floor(lx);
            const y0 = Math.floor(ly);
            const x1 = Math.min(maxX, x0 + 1);
            const y1 = Math.min(maxY, y0 + 1);
            const fx = lx - x0;
            const fy = ly - y0;
            const g00 = srcGray[y0 * srcW + x0];
            const g10 = srcGray[y0 * srcW + x1];
            const g01 = srcGray[y1 * srcW + x0];
            const g11 = srcGray[y1 * srcW + x1];
            const top = g00 + (g10 - g00) * fx;
            const bot = g01 + (g11 - g01) * fx;
            out[rowBase + x] = Math.round(top + (bot - top) * fy);
        }
    }
    return out;
}

async function decodeFile(file, document, signal) {
    if (signal?.aborted) return null;
    if (typeof globalThis.createImageBitmap === 'function') {
        try {
            const bitmap = await globalThis.createImageBitmap(file, { imageOrientation: 'from-image' });
            if (signal?.aborted) {
                bitmap.close();
                return null;
            }
            return { image: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
        } catch {
            if (signal?.aborted) return null;
        }
    }
    const view = document?.defaultView;
    if (typeof view?.URL?.createObjectURL !== 'function') return null;
    const url = view.URL.createObjectURL(file);
    const release = () => view.URL.revokeObjectURL(url);
    try {
        const image = document.createElement('img');
        image.src = url;
        await image.decode();
        if (signal?.aborted) {
            release();
            return null;
        }
        return { image, width: image.naturalWidth, height: image.naturalHeight, release };
    } catch {
        release();
        return null;
    }
}

function readSmallCanvasGray(image, width, height, document) {
    const scale = Math.min(1, SMALL_LONG_EDGE / Math.max(width, height));
    const smallW = Math.max(8, Math.round(width * scale));
    const smallH = Math.max(8, Math.round(height * scale));
    const canvas = document?.createElement?.('canvas');
    if (!canvas) return null;
    canvas.width = smallW;
    canvas.height = smallH;
    const ctx = canvas.getContext?.('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') {
        releaseCanvas(canvas);
        return null;
    }
    try {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, smallW, smallH);
        ctx.drawImage(image, 0, 0, smallW, smallH);
        const imageData = ctx.getImageData(0, 0, smallW, smallH);
        if (!imageData?.data) return null;
        return { gray: rgbaToGray(imageData.data, smallW, smallH), width: smallW, height: smallH };
    } finally {
        releaseCanvas(canvas);
    }
}

function readImageRegionGray(image, x, y, w, h, document) {
    const canvas = document?.createElement?.('canvas');
    if (!canvas) return null;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext?.('2d');
    if (!ctx || typeof ctx.getImageData !== 'function') {
        releaseCanvas(canvas);
        return null;
    }
    try {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(image, x, y, w, h, 0, 0, w, h);
        const imageData = ctx.getImageData(0, 0, w, h);
        return imageData?.data ? rgbaToGray(imageData.data, w, h) : null;
    } finally {
        releaseCanvas(canvas);
    }
}

async function openSourceReader(source, { signal, document }) {
    if (!source || signal?.aborted) return null;
    const doc = source.document || document || globalThis.document;

    if (source.gray instanceof Uint8Array && source.width > 0 && source.height > 0) {
        const { gray, width, height } = source;
        return {
            width,
            height,
            sentWidth: source.sentWidth || width,
            sentHeight: source.sentHeight || height,
            getSmallGray: () => downsampleGray(gray, width, height, SMALL_LONG_EDGE),
            readRegionGray(x, y, w, h) {
                const region = new Uint8Array(w * h);
                for (let row = 0; row < h; row += 1) {
                    region.set(gray.subarray((y + row) * width + x, (y + row) * width + x + w), row * w);
                }
                return region;
            },
            release() {}
        };
    }

    const directCanvas = typeof source.getContext === 'function' ? source
        : typeof source.canvas?.getContext === 'function' ? source.canvas : null;
    if (directCanvas) {
        const width = directCanvas.width;
        const height = directCanvas.height;
        const ctx = directCanvas.getContext('2d');
        if (!(width > 0) || !(height > 0) || !ctx || typeof ctx.getImageData !== 'function') return null;
        return {
            width,
            height,
            sentWidth: source.sentWidth || width,
            sentHeight: source.sentHeight || height,
            getSmallGray: () => readSmallCanvasGray(directCanvas, width, height, doc || directCanvas.ownerDocument),
            readRegionGray(x, y, w, h) {
                const imageData = ctx.getImageData(x, y, w, h);
                return imageData?.data ? rgbaToGray(imageData.data, w, h) : null;
            },
            release: () => source.release?.()
        };
    }

    const file = source.file || (typeof Blob !== 'undefined' && source instanceof Blob ? source : null);
    let decoded = null;
    if (file) {
        decoded = await decodeFile(file, doc, signal);
    } else if (source.image && source.width > 0 && source.height > 0) {
        decoded = { image: source.image, width: source.width, height: source.height, release: source.release || (() => {}) };
    } else if (typeof ImageBitmap !== 'undefined' && source instanceof ImageBitmap) {
        decoded = { image: source, width: source.width, height: source.height, release: () => {} };
    }
    if (!decoded || !(decoded.width > 0) || !(decoded.height > 0)) {
        decoded?.release?.();
        return null;
    }

    return {
        width: decoded.width,
        height: decoded.height,
        sentWidth: source.sentWidth || decoded.width,
        sentHeight: source.sentHeight || decoded.height,
        getSmallGray: () => readSmallCanvasGray(decoded.image, decoded.width, decoded.height, doc),
        readRegionGray: (x, y, w, h) => readImageRegionGray(decoded.image, x, y, w, h, doc),
        release: decoded.release
    };
}

function isValidCells(cells) {
    if (!cells || typeof cells !== 'object' || Array.isArray(cells)) return false;
    if (!Array.isArray(cells.anchors) || cells.anchors.length === 0) return false;
    if (!Array.isArray(cells.items) || cells.items.length === 0) return false;
    const validAnchor = (box) => Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[2] > box[0] && box[3] > box[1];
    const validPoint = (pt) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite);
    const validItem = (item) => item && typeof item === 'object' && typeof item.field === 'string'
        && typeof item.text === 'string' && item.text.trim().length > 0
        && Array.isArray(item.quad) && item.quad.length === 4 && item.quad.every(validPoint);
    return cells.anchors.every(validAnchor) && cells.items.every(validItem);
}

/**
 * Checks candidate cell crops against the original photo or rendered PDF page.
 * Never throws; any error, cancellation, or unmeasurable page falls back to `{}`.
 *
 * @param {object} source Original photo/canvas/gray source with optional `sentWidth`, `sentHeight`, `document`.
 * @param {{ anchors: Array<[number, number, number, number]>, items: Array<{ field: string, text: string, quad: Array<[number, number]> }> }|null} cells
 * @param {{ signal?: AbortSignal, document?: Document }} [options]
 * @returns {Promise<Record<string, { value: string|null, isDotCertain: boolean }>>}
 */
export async function checkCells(source, cells, { signal, document } = {}) {
    if (signal?.aborted || !isValidCells(cells)) return {};
    let reader = null;
    try {
        reader = await openSourceReader(source, { signal, document });
        if (!reader || signal?.aborted) return {};

        const small = reader.getSmallGray();
        if (!small || signal?.aborted) return {};

        const turn = detectTurn(
            small.gray, small.width, small.height,
            reader.sentWidth, reader.sentHeight,
            cells.anchors, cells.items
        ) ?? 0;
        // On a strongly tilted page no turn stands out. Most photos are upright, and a wrong guess finds no matching print.
        if (signal?.aborted) return {};

        const scaleX = reader.width / reader.sentWidth;
        const scaleY = reader.height / reader.sentHeight;
        const dstW = CELL.width * CELL.scale;
        const results = {};

        for (const item of cells.items) {
            if (signal?.aborted) return {};
            const origQuad = item.quad.map(([xe, ye]) => {
                const [xs, ys] = enginePointToSent(xe, ye, turn, reader.sentWidth, reader.sentHeight);
                return [xs * scaleX, ys * scaleY];
            });
            const dstH = computeTargetCellHeight(origQuad);
            if (!dstH) continue;

            const xs = origQuad.map(([x]) => x);
            const ys = origQuad.map(([, y]) => y);
            const bboxX0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
            const bboxY0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
            const bboxX1 = Math.min(reader.width, Math.ceil(Math.max(...xs)) + 2);
            const bboxY1 = Math.min(reader.height, Math.ceil(Math.max(...ys)) + 2);
            const bboxW = bboxX1 - bboxX0;
            const bboxH = bboxY1 - bboxY0;
            if (bboxW < 4 || bboxH < 4) continue;

            const regionGray = reader.readRegionGray(bboxX0, bboxY0, bboxW, bboxH);
            if (!regionGray || signal?.aborted) continue;

            const warped = warpQuadToGray(regionGray, bboxW, bboxH, origQuad, dstW, dstH, {
                offsetX: bboxX0,
                offsetY: bboxY0
            });
            if (!warped) continue;

            const kind = item.field === 'student_email' ? 'email' : 'name';
            const measured = measureCell({ gray: warped, width: dstW, height: dstH }, { text: item.text, kind });
            if (measured.hasExpectedWidth === true) {
                results[item.field] = { value: measured.text, isDotCertain: measured.isDotCertain };
            } else if (measured.hasExpectedWidth === false) {
                results[item.field] = { value: null, isDotCertain: false };
            }
        }
        return signal?.aborted ? {} : results;
    } catch {
        return {};
    } finally {
        try {
            reader?.release?.();
        } catch {
            // Best-effort cleanup of decoded bitmaps/canvases.
        }
    }
}
