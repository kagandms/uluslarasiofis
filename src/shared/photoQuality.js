/**
 * Pure grayscale blur check for photographed or scanned residence forms, calibrated against the offline PP-OCRv5 engine.
 * Darkness alone did not degrade OCR even at 0.15x brightness, so only blur is reported (`{ isBlurred }`).
 * No DOM or external dependencies.
 */

/** Long-edge pixel cap the browser should downscale to before extracting grayscale bytes. */
export const PHOTO_QUALITY_LONG_EDGE = 1600;

/** 90th-percentile normalized 3x3 Sobel slope floor: on 288 synthetic phone photos 35 of 41 unreadable and 0 of 178 readable ones fall below. */
const SHARPNESS_THRESHOLD = 0.32;
const BORDER_FRACTION = 0.04;
const RANGE_RADIUS = 3;
const MIN_DIMENSION = 24;
const MIN_CONTRAST = 8;
const MIN_EDGE_SAMPLES = 16;
const PLATEAU_FRACTION = 0.05;
const EDGE_PERCENTILE = 0.9;
const RATIO_BINS = 512;
const RATIO_SCALE = 500;

function isValidGrayInput(gray, width, height) {
    const isByteArray = gray instanceof Uint8Array || gray instanceof Uint8ClampedArray;
    return isByteArray && Number.isInteger(width) && Number.isInteger(height)
        && width >= MIN_DIMENSION && height >= MIN_DIMENSION && gray.length === width * height;
}

/**
 * Computes the 7x7 local dynamic range (max - min) on a 2x2 strided interior grid, plus histograms for the 98th
 * percentile contrast and the diagonal Laplacian noise floor. Sampling every 2nd pixel keeps runtime well under 50 ms.
 */
function measureRangeAndNoise(gray, width, x0, y0, innerWidth, innerHeight) {
    const sampleWidth = (innerWidth - 2 * RANGE_RADIUS) >> 1;
    const sampleHeight = (innerHeight - 2 * RANGE_RADIUS) >> 1;
    const horizontalMin = new Uint8Array(innerHeight * sampleWidth);
    const horizontalMax = new Uint8Array(innerHeight * sampleWidth);

    for (let row = 0; row < innerHeight; row += 1) {
        const sourceBase = (y0 + row) * width + x0 + RANGE_RADIUS;
        const targetBase = row * sampleWidth;
        for (let col = 0; col < sampleWidth; col += 1) {
            const center = sourceBase + (col << 1);
            let minVal = gray[center - 3];
            let maxVal = minVal;
            let v = gray[center - 2]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            v = gray[center - 1]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            v = gray[center]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            v = gray[center + 1]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            v = gray[center + 2]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            v = gray[center + 3]; if (v < minVal) minVal = v; else if (v > maxVal) maxVal = v;
            horizontalMin[targetBase + col] = minVal;
            horizontalMax[targetBase + col] = maxVal;
        }
    }

    const range = new Uint8Array(sampleHeight * sampleWidth);
    const rangeHistogram = new Uint32Array(256);
    const noiseHistogram = new Uint32Array(256);

    for (let sy = 0; sy < sampleHeight; sy += 1) {
        const row = RANGE_RADIUS + (sy << 1);
        const r0 = (row - 3) * sampleWidth;
        const r1 = (row - 2) * sampleWidth;
        const r2 = (row - 1) * sampleWidth;
        const r3 = row * sampleWidth;
        const r4 = (row + 1) * sampleWidth;
        const r5 = (row + 2) * sampleWidth;
        const r6 = (row + 3) * sampleWidth;
        const y = y0 + row;
        const rowPrev = (y - 1) * width + x0 + RANGE_RADIUS;
        const rowCurr = y * width + x0 + RANGE_RADIUS;
        const rowNext = (y + 1) * width + x0 + RANGE_RADIUS;
        const targetBase = sy * sampleWidth;

        for (let sx = 0; sx < sampleWidth; sx += 1) {
            let minVal = horizontalMin[r0 + sx];
            if (horizontalMin[r1 + sx] < minVal) minVal = horizontalMin[r1 + sx];
            if (horizontalMin[r2 + sx] < minVal) minVal = horizontalMin[r2 + sx];
            if (horizontalMin[r3 + sx] < minVal) minVal = horizontalMin[r3 + sx];
            if (horizontalMin[r4 + sx] < minVal) minVal = horizontalMin[r4 + sx];
            if (horizontalMin[r5 + sx] < minVal) minVal = horizontalMin[r5 + sx];
            if (horizontalMin[r6 + sx] < minVal) minVal = horizontalMin[r6 + sx];

            let maxVal = horizontalMax[r0 + sx];
            if (horizontalMax[r1 + sx] > maxVal) maxVal = horizontalMax[r1 + sx];
            if (horizontalMax[r2 + sx] > maxVal) maxVal = horizontalMax[r2 + sx];
            if (horizontalMax[r3 + sx] > maxVal) maxVal = horizontalMax[r3 + sx];
            if (horizontalMax[r4 + sx] > maxVal) maxVal = horizontalMax[r4 + sx];
            if (horizontalMax[r5 + sx] > maxVal) maxVal = horizontalMax[r5 + sx];
            if (horizontalMax[r6 + sx] > maxVal) maxVal = horizontalMax[r6 + sx];

            const localRange = maxVal - minVal;
            range[targetBase + sx] = localRange;
            rangeHistogram[localRange] += 1;

            const rx = sx << 1;
            const laplacian = Math.abs(
                gray[rowPrev + rx - 1] - 2 * gray[rowPrev + rx] + gray[rowPrev + rx + 1]
                - 2 * gray[rowCurr + rx - 1] + 4 * gray[rowCurr + rx] - 2 * gray[rowCurr + rx + 1]
                + gray[rowNext + rx - 1] - 2 * gray[rowNext + rx] + gray[rowNext + rx + 1]
            );
            noiseHistogram[laplacian > 1020 ? 255 : laplacian >> 2] += 1;
        }
    }

    return { range, sampleWidth, sampleHeight, rangeHistogram, noiseHistogram };
}

function readPercentile(histogram, totalCount, fraction) {
    const target = Math.floor(totalCount * fraction);
    let cumulative = 0;
    for (let bin = 0; bin < histogram.length; bin += 1) {
        cumulative += histogram[bin];
        if (cumulative > target) return bin;
    }
    return histogram.length - 1;
}

/**
 * Assesses whether a grayscale form photo is too blurred for reliable OCR.
 * @param {{ gray: Uint8Array|Uint8ClampedArray, width: number, height: number }} input
 * @returns {{ isBlurred: boolean }}
 */
export function assessPhotoQuality(input) {
    if (!input || typeof input !== 'object') return { isBlurred: false };
    const { gray, width, height } = input;
    if (!isValidGrayInput(gray, width, height)) return { isBlurred: false };

    // Skip the outer frame so sharp crop borders or desk edges do not dominate.
    const marginX = Math.max(2, Math.floor(width * BORDER_FRACTION));
    const marginY = Math.max(2, Math.floor(height * BORDER_FRACTION));
    const innerWidth = width - 2 * marginX;
    const innerHeight = height - 2 * marginY;
    if (innerWidth < 12 || innerHeight < 12) return { isBlurred: false };

    const { range, sampleWidth, sampleHeight, rangeHistogram, noiseHistogram } = measureRangeAndNoise(
        gray, width, marginX, marginY, innerWidth, innerHeight
    );
    const totalSamples = sampleWidth * sampleHeight;
    if (totalSamples === 0) return { isBlurred: false };

    const contrast98 = readPercentile(rangeHistogram, totalSamples, 0.98);
    if (contrast98 <= MIN_CONTRAST) return { isBlurred: false };

    const noiseFloor = readPercentile(noiseHistogram, totalSamples, 0.5);
    const edgeThreshold = Math.max(MIN_CONTRAST, noiseFloor * 5.5, contrast98 * 0.35);

    const histX = new Uint32Array(RATIO_BINS);
    const histY = new Uint32Array(RATIO_BINS);
    let countX = 0;
    let countY = 0;

    for (let sy = 0; sy < sampleHeight; sy += 1) {
        const y = marginY + RANGE_RADIUS + (sy << 1);
        const rowPrev = (y - 1) * width + marginX + RANGE_RADIUS;
        const rowCurr = y * width + marginX + RANGE_RADIUS;
        const rowNext = (y + 1) * width + marginX + RANGE_RADIUS;
        const rangeBase = sy * sampleWidth;

        for (let sx = 0; sx < sampleWidth; sx += 1) {
            const localRange = range[rangeBase + sx];
            if (localRange <= edgeThreshold) continue;
            const rx = sx << 1;
            const gx = Math.abs(
                (gray[rowPrev + rx + 1] + 2 * gray[rowCurr + rx + 1] + gray[rowNext + rx + 1])
                - (gray[rowPrev + rx - 1] + 2 * gray[rowCurr + rx - 1] + gray[rowNext + rx - 1])
            ) * 0.125;
            const gy = Math.abs(
                (gray[rowNext + rx - 1] + 2 * gray[rowNext + rx] + gray[rowNext + rx + 1])
                - (gray[rowPrev + rx - 1] + 2 * gray[rowPrev + rx] + gray[rowPrev + rx + 1])
            ) * 0.125;
            const gradient = Math.sqrt(gx * gx + gy * gy);
            // Ignore flat plateau neighbors within the 7x7 window and noise-level jitter.
            if (gradient <= localRange * PLATEAU_FRACTION || gradient <= noiseFloor * 1.5) continue;
            const bin = Math.min(RATIO_BINS - 1, Math.floor((gradient / localRange) * RATIO_SCALE));
            if (gx >= gy * 0.7) {
                histX[bin] += 1;
                countX += 1;
            }
            if (gy >= gx * 0.7) {
                histY[bin] += 1;
                countY += 1;
            }
        }
    }

    if (countX < MIN_EDGE_SAMPLES && countY < MIN_EDGE_SAMPLES) return { isBlurred: false };
    const scoreX = countX >= MIN_EDGE_SAMPLES ? (readPercentile(histX, countX, EDGE_PERCENTILE) + 0.5) / RATIO_SCALE : 1;
    const scoreY = countY >= MIN_EDGE_SAMPLES ? (readPercentile(histY, countY, EDGE_PERCENTILE) + 0.5) / RATIO_SCALE : 1;
    return { isBlurred: Math.min(scoreX, scoreY) < SHARPNESS_THRESHOLD };
}
