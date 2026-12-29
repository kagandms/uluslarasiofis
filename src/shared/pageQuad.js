/** Geometry of a page on a photo: four corners as shares of the picture, clockwise from the top left one. No DOM. */

// Below these limits a part of a page cannot be read; the reader also refuses long strips.
const MIN_SHARE = 0.3;
const MIN_EDGE_PX = 600;
const MAX_RATIO = 3;
/** Sine of the sharpest corner (about 40 degrees). No photo of a page that can be read has one. */
const MIN_CORNER_SINE = 0.64;
const A4_RATIO = Math.SQRT2;
/** A camera held at an angle shortens one side; within this range the page is taken for an A4 sheet. */
const A4_TOLERANCE = 0.3;

/** The whole photo, upright. */
export const WHOLE_PHOTO = Object.freeze({ turns: 0, corners: Object.freeze([[0, 0], [1, 0], [1, 1], [0, 1]].map(Object.freeze)) });

/** One quarter turn clockwise; the same part of the photo stays chosen. */
export function turnCrop({ turns, corners }) {
    const [topLeft, topRight, bottomRight, bottomLeft] = corners.map(([x, y]) => [1 - y, x]);
    return { turns: (turns + 1) % 4, corners: [bottomLeft, topLeft, topRight, bottomRight] };
}

/** @returns {{ width: number, height: number }} Longest opposite sides, in the pixels of `size`. */
export function measureQuad(corners, size) {
    const side = (a, b) => Math.hypot((corners[a][0] - corners[b][0]) * size.width, (corners[a][1] - corners[b][1]) * size.height);
    return { width: Math.max(side(0, 1), side(3, 2)), height: Math.max(side(0, 3), side(1, 2)) };
}

/** Whether these corners are a page seen by a camera: not crossed, not nearly flat, not tiny and not a strip. */
export function isUsableQuad(corners, size) {
    const points = corners.map(([x, y]) => [x * size.width, y * size.height]);
    const limit = (edge) => Math.min(edge, Math.max(edge * MIN_SHARE, MIN_EDGE_PX)) - 0.5;
    const limits = [limit(size.width), limit(size.height)];
    const isShaped = points.every(([x, y], index) => {
        const [nextX, nextY] = points[(index + 1) % 4];
        const [previousX, previousY] = points[(index + 3) % 4];
        const [ax, ay, bx, by] = [nextX - x, nextY - y, previousX - x, previousY - y];
        const length = Math.hypot(ax, ay);
        return length >= limits[index % 2] && (ax * by - ay * bx) >= MIN_CORNER_SINE * length * Math.hypot(bx, by);
    });
    if (!isShaped) return false;
    const { width, height } = measureQuad(corners, size);
    const wholeRatio = Math.max(size.width / size.height, size.height / size.width);
    return Math.max(width / height, height / width) <= Math.max(MAX_RATIO, wholeRatio) + 0.001;
}

/**
 * Moves one corner, as far towards the wanted place as the page stays usable.
 * @param {{ turns: number, corners: number[][] }} crop
 * @param {number} index 0 to 3, clockwise from the top left corner.
 * @param {[number, number]} point Shares of the picture; may be outside.
 * @param {{ width: number, height: number }} size The turned photo in its own pixels.
 */
export function moveCropCorner(crop, index, point, size) {
    const from = crop.corners[index];
    const to = point.map((value) => Math.min(1, Math.max(0, value)));
    const place = (share) => ({
        turns: crop.turns,
        corners: crop.corners.map((corner, other) => (other === index ? from.map((value, axis) => value + (to[axis] - value) * share) : corner))
    });
    if (isUsableQuad(place(1).corners, size)) return place(1);
    let [low, high] = [0, 1];
    for (let step = 0; step < 12; step += 1) {
        const middle = (low + high) / 2;
        if (isUsableQuad(place(middle).corners, size)) low = middle;
        else high = middle;
    }
    return low === 0 ? crop : place(low);
}

/** Size of the flat page in pixels; a page that is nearly A4 becomes exactly A4. */
export function chooseFlatSize(corners, size, maxEdge) {
    let { width, height } = measureQuad(corners, size);
    const isWide = width > height;
    const ratio = isWide ? width / height : height / width;
    const isRectangle = corners.every(([x, y], index) => {
        const [nextX, nextY] = corners[(index + 1) % 4];
        return Math.min(Math.abs(nextX - x) * size.width, Math.abs(nextY - y) * size.height) < 1;
    });
    if (!isRectangle && Math.abs(ratio / A4_RATIO - 1) < A4_TOLERANCE) {
        if (isWide) height = Math.max(height, width / A4_RATIO);
        else width = Math.max(width, height / A4_RATIO);
        if (isWide) width = height * A4_RATIO;
        else height = width * A4_RATIO;
    }
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Projective map between two sets of four points: `[a..h]` with x' = (ax + by + c) / (gx + hy + 1). */
export function solveQuadMap(from, to) {
    const rows = from.flatMap(([x, y], index) => {
        const [u, v] = to[index];
        return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
    });
    for (let column = 0; column < 8; column += 1) {
        let pivot = column;
        for (let row = column + 1; row < 8; row += 1) if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) pivot = row;
        [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
        for (let row = 0; row < 8; row += 1) {
            if (row === column) continue;
            const factor = rows[row][column] / rows[column][column];
            for (let index = column; index < 9; index += 1) rows[row][index] -= factor * rows[column][index];
        }
    }
    return rows.map((row, index) => row[8] / row[index]);
}

/**
 * Lays the page flat.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} source RGBA.
 * @param {number[][]} corners Pixels of `source`; the first one becomes the top left corner.
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} target RGBA, is filled.
 */
export function flattenQuad(source, corners, target) {
    const { width, height, data } = target;
    // Pixel centres, so the outermost pixels lie on the sides.
    const [a, b, c, d, e, f, g, h] = solveQuadMap([[0, 0], [width, 0], [width, height], [0, height]], corners);
    const input = source.data;
    const stride = source.width * 4;
    const [maxX, maxY] = [source.width - 1, source.height - 1];
    let out = 0;
    for (let row = 0; row < height; row += 1) {
        const v = row + 0.5;
        for (let column = 0; column < width; column += 1) {
            const u = column + 0.5;
            const depth = g * u + h * v + 1;
            const x = Math.min(maxX, Math.max(0, (a * u + b * v + c) / depth - 0.5));
            const y = Math.min(maxY, Math.max(0, (d * u + e * v + f) / depth - 0.5));
            const left = x | 0;
            const top = y | 0;
            const fx = x - left;
            const fy = y - top;
            const start = top * stride + left * 4;
            const right = left < maxX ? 4 : 0;
            const below = top < maxY ? stride : 0;
            const [p, q, r, s] = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
            for (let channel = start; channel < start + 3; channel += 1) {
                data[out] = input[channel] * p + input[channel + right] * q + input[channel + below] * r + input[channel + below + right] * s;
                out += 1;
            }
            data[out] = 255;
            out += 1;
        }
    }
}
