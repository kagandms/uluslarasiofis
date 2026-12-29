import assert from 'node:assert/strict';
import test from 'node:test';
import { assessPhotoQuality, PHOTO_QUALITY_LONG_EDGE } from '../src/shared/photoQuality.js';

/** Builds a synthetic form-like grayscale page with table rules and text-like vertical/horizontal strokes. */
function createSyntheticForm({ width = 800, height = 1100, background = 245, ink = 20, sparse = false } = {}) {
    const gray = new Uint8Array(width * height).fill(background);
    const drawRect = (x0, y0, x1, y1) => {
        for (let x = x0; x <= x1; x += 1) {
            gray[y0 * width + x] = ink;
            gray[(y0 + 1) * width + x] = ink;
            gray[y1 * width + x] = ink;
        }
        for (let y = y0; y <= y1; y += 1) {
            gray[y * width + x0] = ink;
            gray[y * width + x0 + 1] = ink;
            gray[y * width + x1] = ink;
        }
    };
    const drawGlyphs = (startX, startY, count) => {
        for (let index = 0; index < count; index += 1) {
            const x = startX + index * 12;
            if (x + 8 >= width - 40) break;
            for (let dy = 0; dy < 14; dy += 1) {
                gray[(startY + dy) * width + x] = ink;
                gray[(startY + dy) * width + x + 1] = ink;
                gray[(startY + dy) * width + x + 6] = ink;
            }
            for (let dx = 0; dx <= 6; dx += 1) {
                gray[startY * width + x + dx] = ink;
                gray[(startY + 7) * width + x + dx] = ink;
                gray[(startY + 13) * width + x + dx] = ink;
            }
        }
    };

    const margin = Math.round(width * 0.08);
    if (sparse) {
        drawRect(margin, margin, width - margin, margin + 80);
        drawGlyphs(margin + 16, margin + 32, 18);
        return gray;
    }

    drawRect(margin, margin, width - margin, height - margin);
    for (let row = 0; row < 12; row += 1) {
        const y = margin + 40 + row * Math.floor((height - 2 * margin - 60) / 12);
        for (let x = margin; x <= width - margin; x += 1) gray[y * width + x] = ink;
        drawGlyphs(margin + 20, y + 12, 24);
    }
    return gray;
}

function gaussianBlur(gray, width, height, sigma) {
    const radius = Math.ceil(sigma * 3);
    const kernel = [];
    let sum = 0;
    for (let i = -radius; i <= radius; i += 1) {
        const w = Math.exp(-(i * i) / (2 * sigma * sigma));
        kernel.push(w);
        sum += w;
    }
    for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;

    const temp = new Float32Array(width * height);
    for (let y = 0; y < height; y += 1) {
        const row = y * width;
        for (let x = 0; x < width; x += 1) {
            let acc = 0;
            for (let k = -radius; k <= radius; k += 1) {
                const sx = Math.max(0, Math.min(width - 1, x + k));
                acc += gray[row + sx] * kernel[k + radius];
            }
            temp[row + x] = acc;
        }
    }
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let acc = 0;
            for (let k = -radius; k <= radius; k += 1) {
                const sy = Math.max(0, Math.min(height - 1, y + k));
                acc += temp[sy * width + x] * kernel[k + radius];
            }
            out[y * width + x] = Math.max(0, Math.min(255, Math.round(acc)));
        }
    }
    return out;
}

function motionBlur(gray, width, height, length, vertical = false) {
    const half = Math.floor(length / 2);
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let acc = 0;
            for (let k = -half; k <= half; k += 1) {
                const sx = vertical ? x : Math.max(0, Math.min(width - 1, x + k));
                const sy = vertical ? Math.max(0, Math.min(height - 1, y + k)) : y;
                acc += gray[sy * width + sx];
            }
            out[y * width + x] = Math.round(acc / (2 * half + 1));
        }
    }
    return out;
}

function rotate90(gray, width, height) {
    const out = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            out[x * height + (height - 1 - y)] = gray[y * width + x];
        }
    }
    return { gray: out, width: height, height: width };
}

function addNoise(gray, std, seed = 17) {
    let state = seed >>> 0;
    const nextUniform = () => {
        state = (1664525 * state + 1013904223) >>> 0;
        return (state + 1) / 4294967297;
    };
    const out = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i += 2) {
        const u1 = nextUniform();
        const u2 = nextUniform();
        const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const z1 = Math.sqrt(-2 * Math.log(u1)) * Math.sin(2 * Math.PI * u2);
        out[i] = Math.max(0, Math.min(255, Math.round(gray[i] + z0 * std)));
        if (i + 1 < gray.length) out[i + 1] = Math.max(0, Math.min(255, Math.round(gray[i + 1] + z1 * std)));
    }
    return out;
}

test('exports PHOTO_QUALITY_LONG_EDGE and returns only { isBlurred }', () => {
    assert.equal(PHOTO_QUALITY_LONG_EDGE, 1600);
    const gray = createSyntheticForm();
    const result = assessPhotoQuality({ gray, width: 800, height: 1100 });
    assert.deepEqual(Object.keys(result), ['isBlurred']);
    assert.equal(result.isBlurred, false);
});

test('mild blur stays silent while strong Gaussian and motion blur are flagged', () => {
    const width = 800;
    const height = 1100;
    const sharp = createSyntheticForm({ width, height });

    assert.equal(assessPhotoQuality({ gray: gaussianBlur(sharp, width, height, 0.9), width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: gaussianBlur(sharp, width, height, 2.3), width, height }).isBlurred, true);
    assert.equal(assessPhotoQuality({ gray: gaussianBlur(sharp, width, height, 2.8), width, height }).isBlurred, true);
    assert.equal(assessPhotoQuality({ gray: motionBlur(sharp, width, height, 9, false), width, height }).isBlurred, true);
    assert.equal(assessPhotoQuality({ gray: motionBlur(sharp, width, height, 9, true), width, height }).isBlurred, true);
});

test('mostly blank pages and uniform blank pages are not called blurred', () => {
    const width = 800;
    const height = 1100;
    const sparse = createSyntheticForm({ width, height, sparse: true });
    const uniform = new Uint8Array(width * height).fill(240);

    assert.equal(assessPhotoQuality({ gray: sparse, width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: uniform, width, height }).isBlurred, false);
});

test('dark, low-contrast, and shadowed sharp pages stay silent while dark blurred pages are caught', () => {
    const width = 800;
    const height = 1100;
    const darkSharp = createSyntheticForm({ width, height, background: 38, ink: 4 });
    const lowContrastSharp = createSyntheticForm({ width, height, background: 145, ink: 112 });
    const base = createSyntheticForm({ width, height });
    const shadowed = new Uint8Array(base.length);
    for (let y = 0; y < height; y += 1) {
        const factor = 0.3 + 0.7 * (y / height);
        for (let x = 0; x < width; x += 1) shadowed[y * width + x] = Math.round(base[y * width + x] * factor);
    }
    const darkBlurred = gaussianBlur(darkSharp, width, height, 2.4);

    assert.equal(assessPhotoQuality({ gray: darkSharp, width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: lowContrastSharp, width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: shadowed, width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: darkBlurred, width, height }).isBlurred, true);
});

test('noisy sharp pages stay silent and noisy blurred pages are flagged', () => {
    const width = 800;
    const height = 1100;
    const sharp = createSyntheticForm({ width, height });
    const noisySharp = addNoise(sharp, 22, 42);
    const noisyBlurred = addNoise(gaussianBlur(sharp, width, height, 2.4), 12, 43);

    assert.equal(assessPhotoQuality({ gray: noisySharp, width, height }).isBlurred, false);
    assert.equal(assessPhotoQuality({ gray: noisyBlurred, width, height }).isBlurred, true);
});

test('desk borders and 90/180/270 degree rotations preserve blur classification', () => {
    const width = 800;
    const height = 1100;
    const sharp = createSyntheticForm({ width, height });
    const blurred = gaussianBlur(sharp, width, height, 2.4);

    // Paint a sharp dark table frame inside the outer 3% border of a blurred page; border cropping must ignore it.
    const framedBlur = Uint8Array.from(blurred);
    for (let x = 0; x < width; x += 1) {
        framedBlur[10 * width + x] = 20;
        framedBlur[(height - 11) * width + x] = 20;
    }
    assert.equal(assessPhotoQuality({ gray: framedBlur, width, height }).isBlurred, true);

    let s = { gray: sharp, width, height };
    let b = { gray: blurred, width, height };
    for (let turn = 1; turn <= 3; turn += 1) {
        s = rotate90(s.gray, s.width, s.height);
        b = rotate90(b.gray, b.width, b.height);
        assert.equal(assessPhotoQuality(s).isBlurred, false);
        assert.equal(assessPhotoQuality(b).isBlurred, true);
    }
});

test('invalid, empty, and clamped inputs return { isBlurred: false } without throwing', () => {
    for (const bad of [
        undefined,
        null,
        'gray',
        {},
        { gray: null, width: 100, height: 100 },
        { gray: new Uint8Array(0), width: 0, height: 0 },
        { gray: new Uint8Array(100), width: 10, height: 10 },
        { gray: new Uint8Array(999), width: 40, height: 25 },
        { gray: new Uint8Array(1600), width: 40.5, height: 40 },
        { gray: new Array(1600).fill(0), width: 40, height: 40 }
    ]) {
        assert.deepEqual(assessPhotoQuality(bad), { isBlurred: false });
    }

    const clamped = new Uint8ClampedArray(createSyntheticForm({ width: 400, height: 550 }));
    assert.deepEqual(assessPhotoQuality({ gray: clamped, width: 400, height: 550 }), { isBlurred: false });
});

test('checks a phone-sized 1200x1600 grey image without a noticeable wait', () => {
    const width = 1200;
    const height = PHOTO_QUALITY_LONG_EDGE;
    const sharp = createSyntheticForm({ width, height });

    // Warm up JIT once before measuring.
    assessPhotoQuality({ gray: sharp, width, height });

    const timings = [];
    for (let run = 0; run < 5; run += 1) {
        const start = performance.now();
        const result = assessPhotoQuality({ gray: sharp, width, height });
        timings.push(performance.now() - start);
        assert.equal(result.isBlurred, false);
    }
    // About 20 ms on a free machine. The fastest run and a wide limit keep a busy CI runner from failing a release.
    const fastestMs = Math.min(...timings);
    assert.ok(fastestMs < 150, `expected < 150 ms, got ${timings.map((time) => time.toFixed(1)).join(', ')}`);
});
