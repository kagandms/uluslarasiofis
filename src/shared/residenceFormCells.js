/**
 * Measures the picture of one value box of the residence form, cut straight out of the original photo. The OCR engine
 * sees a smaller picture and tells neither how wide the print is nor whether an I carries a dot; both can be measured.
 * No DOM and no recognition here: the text is given, the picture only confirms or refuses it.
 */

/** Size of the cut: form units (pixels of design/residence-form-example) and picture pixels per unit. */
export const CELL = Object.freeze({ width: 390, scale: 5 });

export const FONT_SIZE = 14.6;

/** Adobe Helvetica advance widths for characters 32..126, in thousandths of the font size. */
const ADVANCES = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667,
    556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500,
    556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334,
    260, 334, 584];
/** Where the ink of a character starts and ends inside its advance width, in thousandths of the font size. */
const INK = {
    A: [14, 654], B: [74, 627], C: [44, 681], D: [81, 674], E: [86, 616], F: [86, 583], G: [48, 709], H: [77, 646], I: [91, 188], J: [17, 428], K: [76, 663],
    L: [76, 537], M: [73, 761], N: [76, 646], O: [39, 739], P: [86, 622], Q: [39, 739], R: [88, 684], S: [49, 620], T: [14, 597], U: [79, 644], V: [20, 647],
    W: [16, 928], X: [19, 648], Y: [14, 653], Z: [23, 588],
    a: [36, 530], b: [58, 517], c: [30, 477], d: [35, 499], e: [40, 516], f: [14, 262], g: [40, 499], h: [65, 491], i: [67, 155], j: [-16, 155], k: [67, 501],
    l: [67, 155], m: [65, 769], n: [65, 491], o: [35, 521], p: [58, 517], q: [35, 494], r: [77, 332], s: [32, 464], t: [14, 257], u: [68, 489], v: [8, 492],
    w: [14, 709], x: [11, 490], y: [11, 489], z: [31, 469],
    0: [37, 519], 1: [101, 359], 2: [26, 507], 3: [34, 522], 4: [25, 523], 5: [32, 514], 6: [38, 518], 7: [37, 523], 8: [38, 517], 9: [42, 514],
    '.': [87, 191], '-': [37, 296], _: [0, 556], '@': [69, 945], '+': [34, 550]
};
const UNIT = FONT_SIZE / 1000;
const I_STEM_CENTER = (INK.I[0] + INK.I[1]) / 2 * UNIT;
const DEFAULT_CAP_HEIGHT = 10.8;

/** Well below the narrowest letter of a name in Helvetica, "I" or a space with 4.06 u. */
const WIDTH_TOLERANCE_NAME = 2.8;
const MIN_CONTRAST_RATIO = 0.25;
const MIN_CONTRAST_LEVELS = 18;
const MIN_SIGNAL_TO_NOISE = 3.5;
const MIN_SHARPNESS = 0.055;
/** How much a bent sheet may stretch a line, and how much better its text must then fit than its neighbours (right: 0.076 or more, wrong: -0.04 or less). */
const STRETCH_RANGE = [0.94, 1.04];
const MIN_GAP_ADVANTAGE = 0.02;
/** Ink missing between the first stems, as a share of a stem: "rn" -0.03 or less, "m" on a clear photo -0.02 or more. */
const PAIR_GAP = -0.025;
const ARCH_GAP = -0.02;
/** Bends of the line that are tried, in form units at its middle. */
const BENDS = [-1.5, -1, -0.5, 0, 0.5, 1, 1.5];
/** Clear gap above cap height between an undotted I (<= 0.50) and a dotted İ (>= 1.25). */
const DOT_MAX_UNDOTTED = 0.5;
const DOT_MIN_DOTTED = 1.25;
/** Letters that the engine confuses because it drops or invents a mark; both forms are equally wide. */
const UPPER_MARKS = Object.freeze({ O: false, U: false, G: false, Ö: true, Ü: true, Ğ: true });
const LOWER_MARKS = Object.freeze({ S: false, C: false, Ş: true, Ç: true });
/** A mark reaches this far beyond the round letter itself, which passes cap height and baseline by about 0.3 units. */
const MARK_MIN_REACH = 1.5;
const MARK_MAX_REACH = 3.6;
/** Faint ink there, in square units: letters without a mark stayed below 3 in 99 of 100 cases, lost marks came to 5 or more. */
const MAX_UNMARKED_INK = 2;

const toBase = (character) => {
    if (character === 'ı') return 'ı';
    if (character === '’') return '\'';
    return character.normalize('NFD')[0];
};

function characterAdvanceUnits(character) {
    const base = toBase(character);
    return base === 'ı' ? 278 : ADVANCES[base.codePointAt(0) - 32] ?? 556;
}

/** @returns {number} Advance width of one character in form units. */
export function measureCharacter(character) {
    return characterAdvanceUnits(character) * UNIT;
}

/** @returns {number} Advance width of a text in form units. */
export function measureText(text) {
    return [...text].reduce((sum, character) => sum + measureCharacter(character), 0);
}

/** Expected ink span from first inked pixel to last inked pixel, excluding outer side bearings. */
function expectInkWidth(text) {
    const first = toBase(text[0]);
    const last = toBase(text[text.length - 1]);
    const leftBearing = (INK[first]?.[0] ?? 50) * UNIT;
    const lastAdvance = characterAdvanceUnits(last);
    const rightBearing = (lastAdvance - (INK[last]?.[1] ?? (lastAdvance - 50))) * UNIT;
    return measureText(text) - leftBearing - rightBearing;
}

function quantile(values, fraction) {
    if (values.length === 0) return 0;
    const sorted = Float32Array.from(values).sort();
    return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))];
}

/** Column-wise paper background from rows outside the text band, smoothed to cross the left cell border. */
function estimateBackground(gray, width, height, bandTop, bandBottom) {
    const stride = 4;
    const rawBg = new Float32Array(width);
    const outerTop = bandTop >= 8 ? bandTop : Math.max(4, Math.round(height * 0.2));
    const outerBottom = height - bandBottom >= 8 ? bandBottom : Math.min(height - 4, Math.round(height * 0.8));
    const samples = [];
    const numericSort = (a, b) => a - b;
    for (let x = 0; x < width; x += stride) {
        samples.length = 0;
        for (let y = 0; y < outerTop; y += 1) samples.push(gray[y * width + x]);
        for (let y = outerBottom; y < height; y += 1) samples.push(gray[y * width + x]);
        samples.sort(numericSort);
        const value = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.75))] ?? 0;
        for (let dx = 0; dx < stride && x + dx < width; dx += 1) rawBg[x + dx] = value;
    }
    const bg = new Float32Array(width);
    const windowRadius = 4 * CELL.scale;
    for (let x = 0; x < width; x += stride) {
        samples.length = 0;
        const from = Math.max(0, x - windowRadius);
        const to = Math.min(width - 1, x + windowRadius);
        for (let i = from; i <= to; i += stride) samples.push(rawBg[i]);
        samples.sort(numericSort);
        const value = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.8))] ?? 0;
        for (let dx = 0; dx < stride && x + dx < width; dx += 1) bg[x + dx] = value;
    }
    return bg;
}

/** Finds vertical left/right cell borders and horizontal top/bottom cell border rows so borders never count as text ink. */
function findBorders(gray, bg, width, height, k) {
    const yStart = Math.min(height - 1, Math.round(2 * k));
    const yEnd = Math.max(yStart + 1, height - Math.round(2 * k));
    const minVerticalDark = (yEnd - yStart) * 0.6;
    let borderRight = 0;
    let maxBorderDark = 0;
    for (let x = 0; x < Math.min(width, 18 * k); x += 1) {
        let dark = 0;
        let peakCol = 0;
        for (let y = yStart; y < yEnd; y += 1) {
            const d = (bg[x] - gray[y * width + x]) / Math.max(1, bg[x]);
            if (d > 0.2) dark += 1;
            if (d > peakCol) peakCol = d;
        }
        if (dark > minVerticalDark) {
            borderRight = x + 1;
            if (peakCol > maxBorderDark) maxBorderDark = peakCol;
        }
    }
    const searchFrom = borderRight > 0 ? borderRight + Math.round(1 * k) : 0;
    let searchTo = width;
    for (let x = width - 1; x >= Math.max(searchFrom, width - 12 * k); x -= 1) {
        let dark = 0;
        for (let y = yStart; y < yEnd; y += 1) {
            if ((bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > 0.2) dark += 1;
        }
        if (dark > minVerticalDark) {
            searchTo = x;
            if (maxBorderDark < 0.25) maxBorderDark = 0.25;
        }
    }
    const isRowBorder = new Uint8Array(height);
    for (let y = 0; y < height; y += 1) {
        let dark = 0;
        let total = 0;
        for (let x = searchFrom; x < searchTo; x += 4) {
            total += 1;
            if ((bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > 0.18) dark += 1;
        }
        const nearEdge = y < 6 * k || y >= height - 6 * k;
        if (total > 0 && dark > total * (nearEdge ? 0.55 : 0.75)) {
            if (maxBorderDark < 0.25) maxBorderDark = 0.25;
            for (let dy = -1; dy <= 1; dy += 1) {
                if (y + dy >= 0 && y + dy < height) isRowBorder[y + dy] = 1;
            }
        }
    }
    return { searchFrom, searchTo, isRowBorder, maxBorderDark };
}

/**
 * Noise of the empty paper above and below the text. With `isCalmerSide` only the calmer side counts, because on bent paper
 * a slanted table line crosses the other; names keep both, which also refuses a very blurred cell.
 */
function measureBackgroundNoise(gray, bg, width, height, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, isCalmerSide) {
    const collect = (from, to) => {
        const diffs = [];
        for (let y = from; y < to; y += 2) {
            if (isRowBorder[y]) continue;
            for (let x = searchFrom; x < searchTo; x += 8) diffs.push(Math.abs(bg[x] - gray[y * width + x]) / Math.max(1, bg[x]));
        }
        return diffs;
    };
    const sides = [collect(2, bandTop - 2), collect(bandBottom + 2, height - 2)].filter((side) => side.length > 0);
    if (sides.length === 0) return 0.05;
    return Math.min(...(isCalmerSide ? sides : [sides.flat()]).map((side) => quantile(side, 0.95)));
}

/**
 * Finds the outer horizontal ink span of the text, bridging spaces while ignoring isolated distant dust specks. An address
 * has no blanks, so with `isOneWord` only the longest piece counts and a slanted table line further right does not.
 */
function findInkSpan(gray, bg, width, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, threshold, k, isOneWord) {
    const segments = [];
    let current = null;
    for (let x = searchFrom; x < searchTo; x += 1) {
        let dark = 0;
        for (let y = bandTop; y < bandBottom; y += 1) {
            if (!isRowBorder[y] && (bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > threshold) dark += 1;
        }
        if (dark >= 2) {
            if (!current || x - current.right > 12 * k) {
                current = { left: x, right: x, pixels: dark };
                segments.push(current);
            } else {
                current.right = x;
                current.pixels += dark;
            }
        }
    }
    const real = segments.filter((segment) => segment.right - segment.left >= 1 || segment.pixels >= 4);
    if (isOneWord && real.length) {
        const { left, right } = real.reduce((best, segment) => (segment.right - segment.left > best.right - best.left ? segment : best));
        return { inkLeft: left, inkRight: right };
    }
    return real.length ? { inkLeft: real[0].left, inkRight: real[real.length - 1].right } : null;
}

/** 3-row-averaged horizontal step sharpness normalized by ink peak; rejects heavily blurred cells. */
function measureSharpness(gray, bg, width, inkLeft, inkRight, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, peak) {
    const steps = [];
    const xStart = Math.max(searchFrom + 1, inkLeft - 1);
    const xEnd = Math.min(searchTo - 1, inkRight + 1);
    for (let y = bandTop + 1; y < bandBottom - 1; y += 2) {
        if (isRowBorder[y - 1] || isRowBorder[y] || isRowBorder[y + 1]) continue;
        for (let x = xStart; x < xEnd; x += 1) {
            const left = (bg[x - 1] - gray[(y - 1) * width + x - 1] + bg[x - 1] - gray[y * width + x - 1] + bg[x - 1] - gray[(y + 1) * width + x - 1])
                / (3 * Math.max(1, bg[x - 1]));
            const right = (bg[x + 1] - gray[(y - 1) * width + x + 1] + bg[x + 1] - gray[y * width + x + 1] + bg[x + 1] - gray[(y + 1) * width + x + 1])
                / (3 * Math.max(1, bg[x + 1]));
            steps.push(Math.abs(right - left) / (2 * Math.max(0.05, peak)));
        }
    }
    return quantile(steps, 0.98);
}

/** Checks whether the cell actually shows two wrapped text lines rather than one line. */
function hasTwoTextRows(gray, bg, width, inkLeft, inkRight, bandTop, bandBottom, isRowBorder, threshold, k) {
    const rowCounts = [];
    for (let y = bandTop; y < bandBottom; y += 1) {
        if (isRowBorder[y]) {
            rowCounts.push(0);
            continue;
        }
        let dark = 0;
        for (let x = inkLeft; x <= inkRight; x += 2) {
            if ((bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > threshold) dark += 1;
        }
        rowCounts.push(dark);
    }
    const mid = Math.floor(rowCounts.length / 2);
    const hasTop = rowCounts.slice(0, Math.max(0, mid - k)).some((count) => count >= 4);
    const hasGap = rowCounts.slice(Math.max(0, mid - k), Math.min(rowCounts.length, mid + k)).every((count) => count < 2);
    const hasBottom = rowCounts.slice(Math.min(rowCounts.length, mid + k)).some((count) => count >= 4);
    return hasTop && hasGap && hasBottom;
}

/** Measures each I/İ in a confirmed name cell by cumulative Helvetica position and height above local baseline. */
function measureDots(gray, bg, width, text, expectedWidth, inkLeft, inkRight, bandTop, bandBottom, isRowBorder, peak, threshold, k) {
    if (!/[Iİ]/.test(text)) return { text, isDotCertain: true };
    const colBots = [];
    const colTops = [];
    for (let x = inkLeft; x <= inkRight; x += 1) {
        let top = -1;
        let bot = -1;
        for (let y = bandTop; y < bandBottom; y += 1) {
            if (isRowBorder[y]) continue;
            if ((bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > threshold) {
                if (top < 0) top = y;
                bot = y;
            }
        }
        if (top >= 0 && bot - top >= 7 * k) {
            colBots.push({ x, bot });
            colTops.push({ x, top });
        }
    }
    if (colBots.length === 0) return { text, isDotCertain: false };

    const measuredWidth = (inkRight - inkLeft + 1) / k;
    const bloom = Math.max(0, Math.min(0.6, (measuredWidth - expectedWidth) / 2));
    const fitLeft = inkLeft + bloom * k;
    const scaleX = ((inkRight - inkLeft + 1) - 2 * bloom * k) / Math.max(1e-6, expectedWidth * k);
    const first = toBase(text[0]);
    const leftBearing = (INK[first]?.[0] ?? 50) * UNIT;

    const topExcluded = [];
    const botExcluded = [];
    let cursor = -leftBearing;
    for (const character of text) {
        const advance = measureCharacter(character);
        const start = fitLeft + (cursor - 0.5) * k * scaleX;
        const end = fitLeft + (cursor + advance + 0.5) * k * scaleX;
        if ('İÖÜĞ'.includes(character)) topExcluded.push([start, end]);
        if ('ÇŞQ'.includes(character)) botExcluded.push([start, end]);
        cursor += advance;
    }

    const inRanges = (x, ranges) => ranges.some(([start, end]) => x >= start && x <= end);
    const dotThreshold = peak * 0.38;
    const winHalf = Math.round(0.9 * k);
    let isDotCertain = true;
    let out = '';
    cursor = -leftBearing;

    for (const character of text) {
        const advance = measureCharacter(character);
        if (character !== 'I' && character !== 'İ') {
            out += character;
            cursor += advance;
            continue;
        }
        const cx = Math.round(fitLeft + (cursor + I_STEM_CENTER) * k * scaleX);
        const nearBotsAll = colBots.filter((col) => Math.abs(col.x - cx) <= 24 * k);
        const nearBotsClean = nearBotsAll.filter((col) => !inRanges(col.x, botExcluded));
        const botPool = nearBotsClean.length ? nearBotsClean : nearBotsAll;
        const localBase = Math.round(quantile(botPool.map((col) => col.bot), 0.75));

        const nearCapTops = colTops
            .filter((col) => Math.abs(col.x - cx) <= 30 * k && !inRanges(col.x, topExcluded))
            .map((col) => col.top);
        const capHeight = nearCapTops.length
            ? (localBase - quantile(nearCapTops, 0.25)) / k
            : DEFAULT_CAP_HEIGHT;

        const yFrom = Math.max(bandTop, localBase - 15 * k);
        const xFrom = Math.max(0, cx - winHalf);
        const xTo = Math.min(width - 2, cx + winHalf - 1);
        let topY = localBase;
        for (let y = yFrom; y < localBase - 1; y += 1) {
            if (isRowBorder[y] || isRowBorder[y + 1]) continue;
            let hit = false;
            for (let x = xFrom; x <= xTo; x += 1) {
                const block = (
                    (bg[x] - gray[y * width + x]) / Math.max(1, bg[x])
                    + (bg[x + 1] - gray[y * width + x + 1]) / Math.max(1, bg[x + 1])
                    + (bg[x] - gray[(y + 1) * width + x]) / Math.max(1, bg[x])
                    + (bg[x + 1] - gray[(y + 1) * width + x + 1]) / Math.max(1, bg[x + 1])
                ) / 4;
                if (block > dotThreshold) {
                    hit = true;
                    break;
                }
            }
            if (hit) {
                topY = y;
                break;
            }
        }

        const delta = (localBase - topY) / k - capHeight;
        if (delta >= DOT_MIN_DOTTED) out += 'İ';
        else if (delta <= DOT_MAX_UNDOTTED) out += 'I';
        else {
            out += character;
            isDotCertain = false;
        }
        cursor += advance;
    }
    return { text: out, isDotCertain };
}

/**
 * Compares the marks of Ö, Ü, Ğ, Ş and Ç with the text. The width cannot tell "TAŞÇI" from "TASÇI", the picture can.
 * @returns {boolean|null} False when a letter clearly has a mark that its text lacks, or lacks one that its text has; null when
 *   a mark may be missing.
 */
function hasExpectedMarks(gray, bg, width, height, text, expectedWidth, inkLeft, inkRight, isRowBorder, peak, threshold, k) {
    const isInk = (x, y, limit) => (bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > limit;
    const scaleX = (inkRight - inkLeft + 1) / Math.max(1e-6, expectedWidth * k);
    const leftBearing = (INK[toBase(text[0])]?.[0] ?? 50) * UNIT;
    const letters = [];
    let cursor = -leftBearing;
    for (const character of text) {
        const advance = measureCharacter(character);
        letters.push({ character, center: Math.round(inkLeft + (cursor + advance / 2) * k * scaleX), half: Math.round(advance * 0.3 * k) });
        cursor += advance;
    }
    /** Rows with ink over the middle of a letter; its body is the longest stretch around the line. */
    const readBody = ({ center, half }) => {
        const rows = [];
        for (let y = 0; y < height; y += 1) {
            let dark = 0;
            for (let x = Math.max(0, center - half); x <= Math.min(width - 1, center + half); x += 1) if (!isRowBorder[y] && isInk(x, y, threshold)) dark += 1;
            rows.push(dark);
        }
        return rows;
    };
    // Letters without any mark give the line its cap height and baseline.
    const plain = letters.filter(({ character }) => /[A-Z]/.test(character) && !/[GOQUSCIJ]/.test(character)).map((letter) => {
        const rows = readBody(letter);
        const first = rows.findIndex((dark) => dark > 0);
        return { center: letter.center, top: first, bottom: rows.length - 1 - [...rows].reverse().findIndex((dark) => dark > 0) };
    }).filter(({ top, bottom }) => top >= 0 && Math.abs((bottom - top) / k - DEFAULT_CAP_HEIGHT) < 1.2);
    const isMarkable = ({ character }) => UPPER_MARKS[character] !== undefined || LOWER_MARKS[character] !== undefined;
    if (plain.length === 0) return letters.some((letter) => isMarkable(letter) && !(UPPER_MARKS[letter.character] ?? LOWER_MARKS[letter.character])) ? null : true;
    const results = letters.filter(isMarkable).map(({ character, center, half }) => {
        const upper = UPPER_MARKS[character];
        const lower = LOWER_MARKS[character];
        const near = plain.reduce((best, letter) => (Math.abs(letter.center - center) < Math.abs(best.center - center) ? letter : best));
        const [from, to] = upper !== undefined
            ? [near.top - MARK_MAX_REACH * k, near.top - MARK_MIN_REACH * k]
            : [near.bottom + MARK_MIN_REACH * k, near.bottom + MARK_MAX_REACH * k];
        let strong = 0;
        let weak = 0;
        for (let y = Math.max(0, Math.round(from)); y <= Math.min(height - 1, Math.round(to)); y += 1) {
            if (isRowBorder[y]) continue;
            for (let x = Math.max(0, center - half); x <= Math.min(width - 1, center + half); x += 1) {
                if (isInk(x, y, peak * 0.38)) strong += 1;
                if (isInk(x, y, peak * 0.22)) weak += 1;
            }
        }
        // Between the two the picture does not say. The engine loses marks but does not invent them, so a mark it read stays.
        const hasMark = strong >= k * k * 0.4 ? true : (weak < k * k * MAX_UNMARKED_INK ? false : null);
        const isMarked = upper ?? lower;
        return hasMark === null ? isMarked || null : hasMark === isMarked;
    });
    return results.includes(false) ? false : results.includes(null) ? null : true;
}

function readInkProfile(gray, bg, width, bandTop, bandBottom, isRowBorder) {
    const profile = new Float32Array(width);
    for (let y = bandTop; y < bandBottom; y += 1) {
        if (isRowBorder[y]) continue;
        for (let x = 0; x < width; x += 1) profile[x] += Math.max(0, (bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) - 0.12);
    }
    return profile;
}

/** Correlation of the ink per column with the print of `letters`, stretched over the measured span. */
function matchProfile(profile, inkLeft, inkRight, letters, expectedWidth, bend) {
    const span = inkRight - inkLeft;
    const expected = new Float32Array(profile.length);
    let cursor = -letters[0].start;
    for (const { start, end, advance, blank } of letters) {
        const place = (unit) => {
            const share = unit / expectedWidth;
            return inkLeft + span * share + bend * 4 * share * (1 - share);
        };
        if (!blank) {
            for (let x = Math.max(0, Math.round(place(cursor + start))); x <= Math.min(profile.length - 1, Math.round(place(cursor + end))); x += 1) expected[x] = 1;
        }
        cursor += advance;
    }
    let [count, sumA, sumB, sumAA, sumBB, sumAB] = [0, 0, 0, 0, 0, 0];
    for (let x = Math.max(1, inkLeft - 4); x <= Math.min(profile.length - 2, inkRight + 4); x += 1) {
        const a = profile[x];
        const b = (expected[x - 1] + expected[x] + expected[x + 1]) / 3;
        count += 1;
        sumA += a;
        sumB += b;
        sumAA += a * a;
        sumBB += b * b;
        sumAB += a * b;
    }
    const spread = Math.sqrt((count * sumAA - sumA * sumA) * (count * sumBB - sumB * sumB));
    return spread > 0 ? (count * sumAB - sumA * sumB) / spread : 0;
}

const toLetter = (character) => {
    const advance = characterAdvanceUnits(character);
    if (character === ' ') return { start: 0, end: 0, advance: advance * UNIT, blank: true };
    const [start, end] = INK[toBase(character)] ?? [50, advance - 50];
    return { start: start * UNIT, end: end * UNIT, advance: advance * UNIT, blank: false };
};

/**
 * Bent paper makes the whole line a few percent narrower or wider, which looks like a lost or added letter. The gaps between
 * the letters tell the two apart: they must fit this text better than every text with one letter more or less.
 * @returns {number} How much better (correlation) the text fits than the best of the others.
 */
export function compareLetterGaps(profile, inkLeft, inkRight, text) {
    const letters = [...text].map(toLetter);
    if (letters.length < 2) return -1;
    const fit = (list) => {
        const width = list.reduce((sum, { advance }) => sum + advance, 0) - list[0].start - (list.at(-1).advance - list.at(-1).end);
        if (width <= 0) return -1;
        return Math.max(...BENDS.map((bend) => matchProfile(profile, inkLeft, inkRight, list, width, bend * CELL.scale)));
    };
    const others = letters.map((_, index) => letters.toSpliced(index, 1))
        .concat(['l', '.', 'n'].map(toLetter).flatMap((letter) => Array.from({ length: letters.length + 1 }, (_, index) => letters.toSpliced(index, 0, letter))));
    return fit(letters) - Math.max(...others.map(fit));
}

/**
 * The engine takes "rn" for "m" and both are almost equally wide. Both show three stems, but between the first two only "rn"
 * has a gap; the arches of "m" are alike. So the ink there is compared with the ink between the last two.
 */
function hasExpectedJoins(profile, inkLeft, inkRight, text) {
    const letters = [...text].map(toLetter);
    const width = letters.reduce((sum, { advance }) => sum + advance, 0) - letters[0].start - (letters.at(-1).advance - letters.at(-1).end);
    const findPeak = (from, to) => {
        let best = Math.max(0, Math.round(from));
        for (let x = best; x <= Math.min(profile.length - 1, to); x += 1) if (profile[x] > profile[best]) best = x;
        return best;
    };
    let cursor = -letters[0].start;
    return letters.every(({ start, end, advance }, index) => {
        const isPair = text.startsWith('rn', index);
        const from = inkLeft + (inkRight - inkLeft) * (cursor + start) / width;
        const lastEnd = isPair ? advance + letters[index + 1].end : end;
        const across = (inkRight - inkLeft) * (lastEnd - start) / width;
        cursor += advance;
        if (!isPair && text[index] !== 'm') return true;
        const stems = [[-0.06, 0.2], [0.36, 0.64], [0.82, 1.06]].map(([left, right]) => findPeak(from + across * left, from + across * right));
        const [first, second] = [0, 1].map((stem) => Math.min(...profile.slice(stems[stem], stems[stem + 1] + 1)));
        const difference = (first - second) * 3 / stems.reduce((sum, x) => sum + profile[x], 0);
        return isPair ? difference < PAIR_GAP : difference > ARCH_GAP;
    });
}

/**
 * Verifies one cropped value cell against its candidate text by ink width and, for names, I/İ dot height.
 * @param {{ gray: Uint8Array, width: number, height: number }} cell Perspective-corrected grayscale cell at `CELL.scale`.
 * @param {{ text: string, kind: 'name'|'email' }} candidate Normalized candidate from OCR.
 * @returns {{ hasExpectedWidth: boolean|null, text: string, isDotCertain: boolean }} `isDotCertain`: every dot and mark was seen.
 */
export function measureCell(cell, candidate) {
    const rawText = typeof candidate?.text === 'string' ? candidate.text.trim() : '';
    const undecided = { hasExpectedWidth: null, text: rawText, isDotCertain: false };
    const { gray, width, height } = cell ?? {};
    if (!(gray instanceof Uint8Array) || !Number.isFinite(width) || !Number.isFinite(height)
        || width < 20 || height < 20 || gray.length < width * height || !rawText) {
        return undecided;
    }

    const k = CELL.scale;
    const mid = height / 2;
    const bandTop = Math.max(0, Math.round(mid - 12 * k));
    const bandBottom = Math.min(height, Math.round(mid + 11 * k));
    const bg = estimateBackground(gray, width, height, bandTop, bandBottom);
    const medianBg = quantile(bg, 0.5);
    if (medianBg < 20) return undecided;

    const { searchFrom, searchTo, isRowBorder, maxBorderDark } = findBorders(gray, bg, width, height, k);
    if (searchTo - searchFrom < 10 * k) return undecided;

    const bgNoise = measureBackgroundNoise(gray, bg, width, height, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, candidate?.kind !== 'name');
    const activeFloor = Math.max(0.16, bgNoise * 2.5);
    const activePeaks = [];
    let maxColPeak = 0;
    for (let x = searchFrom; x < searchTo; x += 1) {
        let m1 = 0;
        let m2 = 0;
        for (let y = bandTop; y < bandBottom - 1; y += 1) {
            if (isRowBorder[y] || isRowBorder[y + 1]) continue;
            const d = ((bg[x] - gray[y * width + x]) + (bg[x] - gray[(y + 1) * width + x])) / (2 * Math.max(1, bg[x]));
            if (d > m1) {
                m2 = m1;
                m1 = d;
            } else if (d > m2) {
                m2 = d;
            }
        }
        if (m2 > maxColPeak) maxColPeak = m2;
        if (m2 > activeFloor) activePeaks.push(m2);
    }

    // A clear dark cell border with no interior stroke means the cell is empty, not low-contrast.
    if (maxBorderDark >= 0.25 && maxBorderDark * medianBg >= 20 && maxColPeak < activeFloor) {
        return { hasExpectedWidth: false, text: rawText, isDotCertain: false };
    }
    if (activePeaks.length < 2) return undecided;

    const peak = quantile(activePeaks, 0.85);
    if (peak < MIN_CONTRAST_RATIO || peak * medianBg < MIN_CONTRAST_LEVELS || peak < bgNoise * MIN_SIGNAL_TO_NOISE) {
        return undecided;
    }

    const threshold = peak * 0.5;
    const span = findInkSpan(gray, bg, width, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, threshold, k, candidate?.kind !== 'name');
    if (!span) return { hasExpectedWidth: false, text: rawText, isDotCertain: false };

    const { inkLeft, inkRight } = span;
    let maxColSpan = 0;
    for (let x = inkLeft; x <= inkRight; x += 2) {
        let top = -1;
        let bot = -1;
        for (let y = bandTop; y < bandBottom; y += 1) {
            if (!isRowBorder[y] && (bg[x] - gray[y * width + x]) / Math.max(1, bg[x]) > threshold) {
                if (top < 0) top = y;
                bot = y;
            }
        }
        if (top >= 0 && bot - top > maxColSpan) maxColSpan = bot - top;
    }
    if (maxColSpan < 5.5 * k) return { hasExpectedWidth: false, text: rawText, isDotCertain: false };

    if (measureSharpness(gray, bg, width, inkLeft, inkRight, searchFrom, searchTo, bandTop, bandBottom, isRowBorder, peak) < MIN_SHARPNESS) {
        return undecided;
    }

    const expectedWidth = expectInkWidth(rawText);
    if (expectedWidth > CELL.width - 25 && hasTwoTextRows(gray, bg, width, inkLeft, inkRight, bandTop, bandBottom, isRowBorder, threshold, k)) {
        return undecided;
    }

    const measuredWidth = (inkRight - inkLeft + 1) / k;
    const isName = candidate?.kind === 'name';
    const isInStretchRange = measuredWidth >= expectedWidth * STRETCH_RANGE[0] && measuredWidth <= expectedWidth * STRETCH_RANGE[1];
    const hasCloseNameWidth = isName && Math.abs(measuredWidth - expectedWidth) <= WIDTH_TOLERANCE_NAME;
    if (isName ? (!hasCloseNameWidth && !isInStretchRange) : !isInStretchRange) {
        return { hasExpectedWidth: false, text: rawText, isDotCertain: false };
    }

    if (!isName) {
        const profile = readInkProfile(gray, bg, width, bandTop, bandBottom, isRowBorder);
        const isRight = hasExpectedJoins(profile, inkLeft, inkRight, rawText)
            && compareLetterGaps(profile, inkLeft, inkRight, rawText) > MIN_GAP_ADVANTAGE;
        return { hasExpectedWidth: isRight, text: rawText, isDotCertain: isRight };
    }

    if (!hasCloseNameWidth) {
        const profile = readInkProfile(gray, bg, width, bandTop, bandBottom, isRowBorder);
        if (compareLetterGaps(profile, inkLeft, inkRight, rawText) <= MIN_GAP_ADVANTAGE) {
            return { hasExpectedWidth: false, text: rawText, isDotCertain: false };
        }
    }

    const areMarksRight = hasExpectedMarks(gray, bg, width, height, rawText, expectedWidth, inkLeft, inkRight, isRowBorder, peak, threshold, k);
    if (areMarksRight === false) {
        return { hasExpectedWidth: false, text: rawText, isDotCertain: false };
    }
    const dots = measureDots(gray, bg, width, rawText, expectedWidth, inkLeft, inkRight, bandTop, bandBottom, isRowBorder, peak, threshold, k);
    return { hasExpectedWidth: true, text: dots.text, isDotCertain: dots.isDotCertain && areMarksRight === true };
}
