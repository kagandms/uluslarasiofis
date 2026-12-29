/** Suggests where a sheet of paper lies on a photo. No DOM and no library; it says nothing when it is not sure. */

import { isUsableQuad, measureQuad } from './pageQuad.js';

/** Longest edge of the grey picture that `findPageCorners` wants. Thin print is gone there, the sheet's outline is not. */
export const CORNER_SEARCH_EDGE = 320;
const MAX_LEAN = Math.tan(24 * Math.PI / 180);
const LEAN_STEPS = 32;
const LINES_PER_SIDE = 7;
/** Smallest step in brightness (natural logarithm) that counts as the edge between paper and table. */
const EDGE_STEP = 0.07;
/** Share of a side where that edge must be seen, on the weakest side and on average. */
const MIN_SIDE_SUPPORT = 0.62;
const MIN_SUPPORT = 0.78;
const MIN_AREA = 0.25;
/** Long side to short side of an A4 sheet that a camera sees at an angle; half a sheet or a shadow is outside. */
const SHEET_RATIOS = [1.05, 1.75];
const SAMPLES = 60;

/** Brightness that grows towards the middle of the picture, for vertical (`isAcross`) or horizontal sides. */
function measureSteps(gray, width, height) {
    const light = Float32Array.from(gray, (value) => Math.log(value + 12));
    const across = new Float32Array(width * height);
    const down = new Float32Array(width * height);
    for (let y = 2; y < height - 2; y += 1) {
        for (let x = 2; x < width - 2; x += 1) {
            const i = y * width + x;
            across[i] = (light[i + 1] + light[i + 2] - light[i - 1] - light[i - 2]) / 2;
            down[i] = (light[i + width] + light[i + 2 * width] - light[i - width] - light[i - 2 * width]) / 2;
        }
    }
    return { light, across, down };
}

/** The strongest straight edges for one side; `sign` is 1 where the paper follows the table and -1 where it ends. */
function listLines(steps, width, height, isUpright, sign) {
    const [length, range] = isUpright ? [height, width] : [width, height];
    const found = [];
    for (let leanStep = 0; leanStep <= LEAN_STEPS; leanStep += 1) {
        const lean = MAX_LEAN * (2 * leanStep / LEAN_STEPS - 1);
        for (let middle = 2; middle < range - 2; middle += 1) {
            // The first and the last side lie in their own part of the picture.
            if (sign > 0 ? middle > range * 0.6 : middle < range * 0.4) continue;
            let score = 0;
            for (let along = 2; along < length - 2; along += 2) {
                const place = Math.round(middle + lean * (along - length / 2));
                if (place < 2 || place >= range - 2) continue;
                const value = sign * (isUpright ? steps[along * width + place] : steps[place * width + along]);
                if (value > EDGE_STEP) score += Math.min(value, 0.4);
            }
            found.push({ lean, middle, score });
        }
    }
    found.sort((a, b) => b.score - a.score);
    const kept = [];
    for (const line of found) {
        const isNew = kept.every((other) => [-length / 2, length / 2]
            .some((along) => Math.abs(other.middle + other.lean * along - line.middle - line.lean * along) > range * 0.03));
        if (isNew) kept.push(line);
        if (kept.length === LINES_PER_SIDE) break;
    }
    return kept;
}

/** Crossing of an upright line x = a + b(y - h/2) and a level line y = c + d(x - w/2). */
function cross(upright, level, width, height) {
    const x = (upright.middle + upright.lean * (level.middle - level.lean * width / 2 - height / 2)) / (1 - upright.lean * level.lean);
    return [x, level.middle + level.lean * (x - width / 2)];
}

/**
 * Share of the stretch between two corners where the edge is seen, with two pixels of play to each side. Further away the
 * table must still be darker than the paper: a printed line is dark too, but there is paper on both sides of it.
 */
function measureSupport({ light, across, down }, width, height, [ax, ay], [bx, by], isUpright, sign) {
    const steps = isUpright ? across : down;
    const readLight = (x, y, distance) => {
        const [px, py] = isUpright ? [x + distance * sign, y] : [x, y + distance * sign];
        return px >= 0 && py >= 0 && px < width && py < height ? light[py * width + px] : null;
    };
    const isPaperEdge = (x, y) => {
        const [near, far, inner, deeper] = [-4, -7, 4, 7].map((distance) => readLight(x, y, distance));
        return near !== null && inner !== null && deeper !== null
            && Math.max(inner, deeper) - Math.max(near, far ?? near) > EDGE_STEP;
    };
    let seen = 0;
    for (let sample = 0; sample < SAMPLES; sample += 1) {
        const share = (sample + 0.5) / SAMPLES;
        const x = Math.round(ax + (bx - ax) * share);
        const y = Math.round(ay + (by - ay) * share);
        for (const offset of [0, -1, 1, -2, 2]) {
            const [px, py] = isUpright ? [x + offset, y] : [x, y + offset];
            if (px >= 0 && py >= 0 && px < width && py < height && sign * steps[py * width + px] > EDGE_STEP && isPaperEdge(px, py)) {
                seen += 1;
                break;
            }
        }
    }
    return seen / SAMPLES;
}

/**
 * @param {Uint8Array} gray Grey picture with a long edge of about `CORNER_SEARCH_EDGE`, well smoothed.
 * @param {number} width
 * @param {number} height
 * @returns {number[][]|null} Corners as shares of the picture, clockwise from the top left one; null when no sheet stands out.
 */
export function findPageCorners(gray, width, height) {
    if (!(width >= 40) || !(height >= 40)) return null;
    const steps = measureSteps(gray, width, height);
    const { across, down } = steps;
    const lefts = listLines(across, width, height, true, 1);
    const rights = listLines(across, width, height, true, -1);
    const tops = listLines(down, width, height, false, 1);
    const bottoms = listLines(down, width, height, false, -1);
    let best = null;
    for (const left of lefts) for (const right of rights) for (const top of tops) for (const bottom of bottoms) {
        const corners = [cross(left, top, width, height), cross(right, top, width, height), cross(right, bottom, width, height), cross(left, bottom, width, height)];
        if (corners.some(([x, y]) => x < -2 || y < -2 || x > width + 1 || y > height + 1)) continue;
        const [a, b, c, d] = corners;
        const area = Math.abs((c[0] - a[0]) * (d[1] - b[1]) - (d[0] - b[0]) * (c[1] - a[1])) / 2 / (width * height);
        if (area < MIN_AREA) continue;
        const sheet = measureQuad(corners, { width: 1, height: 1 });
        // The sheet lies the way the photo was taken: upright in an upright photo.
        const ratio = height >= width ? sheet.height / sheet.width : sheet.width / sheet.height;
        if (ratio < SHEET_RATIOS[0] || ratio > SHEET_RATIOS[1]) continue;
        const support = [[a, d, true, 1], [b, c, true, -1], [a, b, false, 1], [d, c, false, -1]]
            .map((side) => measureSupport(steps, width, height, ...side));
        const average = support.reduce((sum, value) => sum + value, 0) / 4;
        if (Math.min(...support) < MIN_SIDE_SUPPORT || average < MIN_SUPPORT) continue;
        // Of two outlines that are seen equally well the outer one is the sheet, the inner one a table printed on it.
        const score = average + area * 0.5;
        if (!best || score > best.score) best = { corners, score };
    }
    if (!best) return null;
    const corners = best.corners.map(([x, y]) => [Math.min(1, Math.max(0, x / width)), Math.min(1, Math.max(0, y / height))]);
    return isUsableQuad(corners, { width: width * 10, height: height * 10 }) ? corners : null;
}
