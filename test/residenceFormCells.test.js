import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as cellModule from '../src/shared/residenceFormCells.js';

const { CELL, FONT_SIZE, measureCharacter, measureText, measureCell } = cellModule;
const UNIT = FONT_SIZE / 1000;
const INK = {
    A: [14, 654], D: [81, 674], E: [86, 616], I: [91, 188], J: [17, 428], L: [76, 537], M: [73, 761],
    N: [76, 646], R: [88, 684], Y: [14, 653],
    a: [36, 530], c: [30, 477], e: [40, 516], i: [67, 155], l: [67, 155], m: [65, 769], o: [35, 521],
    p: [58, 517], x: [11, 490], '@': [69, 945], '.': [87, 191]
};

/** Draws a synthetic grayscale cell at CELL.scale matching Helvetica bearings, borders, and optional degradations. */
function renderSyntheticCell(text, {
    width = CELL.width * CELL.scale,
    height = 170,
    bg = 232,
    ink = 85,
    border = true,
    borderInk = 85,
    shadow = false,
    noise = 0,
    blurPasses = 0,
    jpegBlock = false,
    touching = false,
    dotMode = 'fromText', // 'fromText' | 'undecided' | 'none' | number[]
    tiltSlope = 0,
    yOffset = 0
} = {}) {
    const k = CELL.scale;
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const factor = shadow ? 0.45 + 0.55 * (x / width) : 1;
            gray[y * width + x] = Math.round(bg * factor);
        }
    }
    const paint = (x0, y0, x1, y1, val) => {
        for (let y = Math.max(0, Math.round(y0)); y <= Math.min(height - 1, Math.round(y1)); y += 1) {
            for (let x = Math.max(0, Math.round(x0)); x <= Math.min(width - 1, Math.round(x1)); x += 1) {
                const factor = shadow ? 0.45 + 0.55 * (x / width) : 1;
                const v = Math.round(val * factor);
                if (v < gray[y * width + x]) gray[y * width + x] = v;
            }
        }
    };
    if (border) {
        paint(5.6 * k, 0, 8.0 * k, height - 1, borderInk);
        paint(0, 0, width - 1, 1.2 * k, borderInk);
        paint(0, height - 1.4 * k, width - 1, height - 1, borderInk);
    }

    if (text) {
        const startX = 10 * k;
        const baseY = Math.round(height / 2 + 5.5 * k) + yOffset;
        const capHeight = 10.6 * k;
        const firstBase = text[0].normalize('NFD')[0];
        const firstBearing = (INK[firstBase]?.[0] ?? 50) * UNIT * k;
        let cursor = startX - firstBearing;
        let iIndex = 0;

        for (let index = 0; index < text.length; index += 1) {
            const ch = text[index];
            const adv = measureCharacter(ch) * k;
            if (ch === ' ') {
                cursor += adv;
                continue;
            }
            const base = ch.normalize('NFD')[0];
            const [lB, rB] = INK[base] ?? [50, adv / (UNIT * k) - 50];
            const gx0 = cursor + lB * UNIT * k;
            const gx1 = cursor + rB * UNIT * k;
            const dy = (gx0 - startX) * tiltSlope;
            const isLower = ch >= 'a' && ch <= 'z';
            const stemH = isLower ? 7.6 * k : capHeight;
            const yBot = baseY + dy;
            const yTop = yBot - stemH;

            if (ch === 'I' || ch === 'İ') {
                paint(gx0, yTop, gx1, yBot, ink);
                let mode = dotMode;
                if (Array.isArray(dotMode)) mode = dotMode[iIndex] ?? 'fromText';
                iIndex += 1;
                const hasDot = mode === 'fromText' ? ch === 'İ' : mode === 'dot';
                if (hasDot) {
                    paint(gx0, yBot - 12.9 * k, gx1, yBot - 11.4 * k, ink);
                } else if (mode === 'undecided') {
                    // Stem extends slightly into the gap between cap height and dot height (+0.85 u above cap).
                    paint(gx0, yBot - 11.45 * k, gx1, yTop, ink);
                }
            } else {
                // Draw tall vertical edges + top/bottom bars so glyph bounds and height match Helvetica.
                paint(gx0, yTop, gx0 + 1.4 * k, yBot, ink);
                paint(gx1 - 1.4 * k, yTop, gx1, yBot, ink);
                paint(gx0, yTop, gx1, yTop + 1.4 * k, ink);
                paint(gx0, yBot - 1.4 * k, gx1, yBot, ink);
                if (touching && index < text.length - 1) paint(gx1, yBot - 5.5 * k, gx1 + 2.2 * k, yBot - 4 * k, ink);
            }
            cursor += adv;
        }
    }

    let current = gray;
    for (let pass = 0; pass < blurPasses; pass += 1) {
        const next = new Uint8Array(width * height);
        for (let y = 0; y < height; y += 1) {
            for (let x = 0; x < width; x += 1) {
                let sum = 0;
                let count = 0;
                for (let dy = -1; dy <= 1; dy += 1) {
                    for (let dx = -1; dx <= 1; dx += 1) {
                        const yy = Math.max(0, Math.min(height - 1, y + dy));
                        const xx = Math.max(0, Math.min(width - 1, x + dx));
                        sum += current[yy * width + xx];
                        count += 1;
                    }
                }
                next[y * width + x] = Math.round(sum / count);
            }
        }
        current = next;
    }
    if (jpegBlock) {
        for (let by = 0; by < height; by += 8) {
            for (let bx = 0; bx < width; bx += 8) {
                for (let y = by; y < Math.min(height, by + 8); y += 2) {
                    for (let x = bx; x < Math.min(width, bx + 8); x += 2) {
                        const v = Math.round(current[y * width + x] / 12) * 12;
                        current[y * width + x] = v;
                    }
                }
            }
        }
    }
    if (noise > 0) {
        let seed = 1337;
        for (let i = 0; i < current.length; i += 1) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const delta = ((seed >>> 24) / 255 - 0.5) * 2 * noise;
            current[i] = Math.max(0, Math.min(255, Math.round(current[i] + delta)));
        }
    }
    return { gray: current, width, height };
}

test('exports CELL constant without temporary dbg helper', () => {
    assert.deepEqual(CELL, { width: 390, scale: 5 });
    assert.equal('dbg' in cellModule, false);
});

test('confirms width and decides every I/İ dot, including when touching neighbours', () => {
    const cell = renderSyntheticCell('AYLİN', { touching: true, blurPasses: 1 });
    assert.deepEqual(measureCell(cell, { text: 'AYLIN', kind: 'name' }), { hasExpectedWidth: true, text: 'AYLİN', isDotCertain: true });

    const undotted = renderSyntheticCell('YILDIRIM', { touching: true, blurPasses: 1 });
    assert.deepEqual(measureCell(undotted, { text: 'YİLDİRİM', kind: 'name' }), { hasExpectedWidth: true, text: 'YILDIRIM', isDotCertain: true });
});

test('marks undecided dots in the gap band as isDotCertain: false', () => {
    const mixed = renderSyntheticCell('İREM ALİ', { dotMode: ['dot', 'undecided'], blurPasses: 1 });
    assert.deepEqual(measureCell(mixed, { text: 'IREM ALI', kind: 'name' }), {
        hasExpectedWidth: true,
        text: 'İREM ALI',
        isDotCertain: false
    });
});

test('robust to dark photos, uneven shadows, noise, mild blur, JPEG blocks and mild tilt', () => {
    const darkNoisy = renderSyntheticCell('ALİ', { bg: 90, ink: 30, borderInk: 30, noise: 10, blurPasses: 1, tiltSlope: 0.025 });
    assert.deepEqual(measureCell(darkNoisy, { text: 'ALI', kind: 'name' }), { hasExpectedWidth: true, text: 'ALİ', isDotCertain: true });

    const shadowedJpeg = renderSyntheticCell('ali@example.com', { height: 200, shadow: true, jpegBlock: true, blurPasses: 1 });
    assert.deepEqual(measureCell(shadowedJpeg, { text: 'ali@example.com', kind: 'email' }), {
        hasExpectedWidth: true,
        text: 'ali@example.com',
        isDotCertain: true
    });
});

test('refuses a text whose marks differ from the picture: same width, another letter', () => {
    const k = CELL.scale;
    const draw = (text, marked) => {
        const cell = renderSyntheticCell(text);
        const baseline = Math.round(cell.height / 2 + 5.5 * k);
        let cursor = 10 * k - (INK[text[0]]?.[0] ?? 50) * UNIT * k;
        [...text].forEach((character, index) => {
            const center = cursor + measureCharacter(character) * k / 2;
            cursor += measureCharacter(character) * k;
            if (!marked[index]) return;
            const [from, to] = marked[index] === 'above' ? [baseline - 13.2 * k, baseline - 11.8 * k] : [baseline + 1 * k, baseline + 3 * k];
            for (let y = Math.round(from); y < to; y += 1) for (let x = Math.round(center - k); x < center + k; x += 1) cell.gray[y * cell.width + x] = 85;
        });
        return cell;
    };
    const measure = (cell, text) => measureCell(cell, { text, kind: 'name' }).hasExpectedWidth;
    const plain = draw('TASARMA', {});
    const cedilla = draw('TASARMA', { 2: 'below' });
    const umlaut = draw('NURAY', { 1: 'above' });
    assert.deepEqual([measure(plain, 'TASARMA'), measure(plain, 'TAŞARMA')], [true, false]);
    assert.deepEqual([measure(cedilla, 'TASARMA'), measure(cedilla, 'TAŞARMA')], [false, true]);
    assert.deepEqual([measure(umlaut, 'NURAY'), measure(umlaut, 'NÜRAY')], [false, true]);
    assert.equal(measure(draw('NURAY', {}), 'NURAY'), true);
});

test('rejects lost or added narrow letters (I, L, J, i, l) and other-row / empty / border-only cells', () => {
    const nameCell = renderSyntheticCell('AYLİN', { blurPasses: 1 });
    for (const wrong of ['AYLN', 'AYLİNİ', 'AYİN', 'AYLİNL', 'AYLİNJ', 'ÖZDEMİR', 'DENEME']) {
        assert.deepEqual(measureCell(nameCell, { text: wrong, kind: 'name' }), { hasExpectedWidth: false, text: wrong, isDotCertain: false }, wrong);
    }

    const emailCell = renderSyntheticCell('ali@example.com', { height: 200, blurPasses: 1 });
    for (const wrong of ['al@example.com', 'alii@example.com', 'alli@example.com', 'ali@exampl.com']) {
        assert.deepEqual(measureCell(emailCell, { text: wrong, kind: 'email' }), { hasExpectedWidth: false, text: wrong, isDotCertain: false }, wrong);
    }

    const emptyWithBorder = renderSyntheticCell('', { border: true, noise: 5 });
    assert.deepEqual(measureCell(emptyWithBorder, { text: 'AYLİN', kind: 'name' }), { hasExpectedWidth: false, text: 'AYLİN', isDotCertain: false });

    const borderOnly = renderSyntheticCell('', { border: true });
    assert.deepEqual(measureCell(borderOnly, { text: 'ali@example.com', kind: 'email' }), {
        hasExpectedWidth: false,
        text: 'ali@example.com',
        isDotCertain: false
    });

    // Other-row text shifted out of the row band leaves the band empty -> rejected as false.
    const otherRow = renderSyntheticCell('AYLİN', { yOffset: -70 });
    assert.deepEqual(measureCell(otherRow, { text: 'AYLİN', kind: 'name' }), { hasExpectedWidth: false, text: 'AYLİN', isDotCertain: false });
});

/** Bent paper: the whole line a little narrower, and a table line that slants into the cell. */
function bendCell(cell, stretch) {
    const gray = new Uint8Array(cell.gray.length);
    for (let y = 0; y < cell.height; y += 1) {
        for (let x = 0; x < cell.width; x += 1) {
            const from = Math.min(cell.width - 1, Math.round(50 + (x - 50) / stretch));
            const line = 6 + x * 0.018;
            gray[y * cell.width + x] = y > line && y < line + 10 ? 80 : cell.gray[y * cell.width + from];
        }
    }
    return { ...cell, gray };
}

test('an address on bent paper is confirmed, with one letter more or less it is not', () => {
    const text = 'ornek0001@example.com';
    const flat = renderSyntheticCell(text, { height: 200, blurPasses: 1 });
    for (const cell of [flat, bendCell(flat, 0.97), bendCell(flat, 1.02)]) {
        assert.equal(measureCell(cell, { text, kind: 'email' }).hasExpectedWidth, true);
        for (const wrong of ['ornek001@example.com', 'ornek0001@exampe.com', 'lornek0001@example.com', 'ornek0001@examplecom', 'ornek0001@example.comi']) {
            assert.equal(measureCell(cell, { text: wrong, kind: 'email' }).hasExpectedWidth, false, wrong);
        }
    }
});

test('a name on slightly bent paper is confirmed via letter gaps while still checking dots, marks, and missing/added letters', () => {
    const stretchCell = (cell, stretch) => {
        const anchorX = 10 * CELL.scale;
        const gray = new Uint8Array(cell.gray.length);
        for (let y = 0; y < cell.height; y += 1) {
            for (let x = 0; x < cell.width; x += 1) {
                const from = Math.max(0, Math.min(cell.width - 1, Math.round(anchorX + (x - anchorX) / stretch)));
                gray[y * cell.width + x] = cell.gray[y * cell.width + from];
            }
        }
        return { ...cell, gray };
    };

    const nameCell = renderSyntheticCell('MUHAMMED ALİ', { blurPasses: 1 });
    // Even on a flat long name where a dropped/added narrow character falls inside STRETCH_RANGE, compareLetterGaps rejects it.
    for (const wrong of ['MUHAMMED AL', 'MUHAMMED ALİİ', 'MUHAMMEDALİ']) {
        assert.deepEqual(measureCell(nameCell, { text: wrong, kind: 'name' }), {
            hasExpectedWidth: false,
            text: wrong,
            isDotCertain: false
        }, `flat ${wrong}`);
    }

    // 0.96 and 1.035 stretches move measured width outside WIDTH_TOLERANCE_NAME (2.8 u) yet stay within STRETCH_RANGE.
    for (const [stretch, wrongCases] of [
        [0.96, ['MUHAMMED Aİ', 'MUHAMMED ALİİ', 'MUHAMED ALİ']],
        [1.035, ['MUHAMMED AL', 'MUHAMMED ALİL', 'MUHAMED ALİ', 'MUHAMMEDALİ']]
    ]) {
        const bent = stretchCell(nameCell, stretch);
        assert.deepEqual(measureCell(bent, { text: 'MUHAMMED ALI', kind: 'name' }), {
            hasExpectedWidth: true,
            text: 'MUHAMMED ALİ',
            isDotCertain: true
        }, `stretch ${stretch}`);
        for (const wrong of wrongCases) {
            assert.deepEqual(measureCell(bent, { text: wrong, kind: 'name' }), {
                hasExpectedWidth: false,
                text: wrong,
                isDotCertain: false
            }, `${stretch} ${wrong}`);
        }
    }

    // Wrong Turkish diacritic mark on a bent-paper name is still rejected.
    const k = CELL.scale;
    const markedCell = renderSyntheticCell('TAŞARMA DENEME', { blurPasses: 1 });
    const baseline = Math.round(markedCell.height / 2 + 5.5 * k);
    let cursor = 10 * k - (INK.T?.[0] ?? 50) * UNIT * k;
    for (const [index, ch] of [...'TAŞARMA DENEME'].entries()) {
        const center = cursor + measureCharacter(ch) * k / 2;
        cursor += measureCharacter(ch) * k;
        if (index !== 2) continue;
        for (let y = Math.round(baseline + 1 * k); y < baseline + 3 * k; y += 1) {
            for (let x = Math.round(center - k); x < center + k; x += 1) markedCell.gray[y * markedCell.width + x] = 85;
        }
    }
    const bentMarked = stretchCell(markedCell, 0.965);
    assert.equal(measureCell(bentMarked, { text: 'TAŞARMA DENEME', kind: 'name' }).hasExpectedWidth, true);
    assert.equal(measureCell(bentMarked, { text: 'TASARMA DENEME', kind: 'name' }).hasExpectedWidth, false);
});

test('"rn" and "m" are told apart although they are almost equally wide', () => {
    for (const [text, wrong] of [['ornek@example.com', 'omek@example.com'], ['omek@example.com', 'ornek@example.com'], ['a.turna@example.com', 'a.tuma@example.com']]) {
        const cell = renderSyntheticCell(text, { height: 200, blurPasses: 2 });
        for (const shown of [cell, bendCell(cell, 0.97)]) {
            assert.equal(measureCell(shown, { text, kind: 'email' }).hasExpectedWidth, true, text);
            assert.equal(measureCell(shown, { text: wrong, kind: 'email' }).hasExpectedWidth, false, wrong);
        }
    }
});

test('returns hasExpectedWidth: null for low-contrast, heavily blurred, or invalid inputs', () => {
    const lowContrast = renderSyntheticCell('AYLİN', { bg: 210, ink: 196, borderInk: 196, border: true });
    assert.deepEqual(measureCell(lowContrast, { text: 'AYLİN', kind: 'name' }), { hasExpectedWidth: null, text: 'AYLİN', isDotCertain: false });

    const tooBlurred = renderSyntheticCell('AYLİN', { blurPasses: 45 });
    assert.deepEqual(measureCell(tooBlurred, { text: 'AYLİN', kind: 'name' }), { hasExpectedWidth: null, text: 'AYLİN', isDotCertain: false });

    assert.deepEqual(measureCell(null, { text: 'AYLİN', kind: 'name' }), { hasExpectedWidth: null, text: 'AYLİN', isDotCertain: false });
    assert.deepEqual(measureCell(lowContrast, { text: '', kind: 'name' }), { hasExpectedWidth: null, text: '', isDotCertain: false });
});

test('maps typographic apostrophe (U+2019) to straight apostrophe advance width', () => {
    assert.equal(measureCharacter('’'), measureCharacter('\''));
    assert.equal(measureText('O’NEIL'), measureText('O\'NEIL'));
});

test('measures one cell in well under 20 ms of processor time', () => {
    const cell = renderSyntheticCell('AYLİN DENEME', { blurPasses: 1, noise: 6 });
    const runs = Array.from({ length: 6 }, () => {
        const started = process.cpuUsage();
        measureCell(cell, { text: 'AYLIN DENEME', kind: 'name' });
        const { user, system } = process.cpuUsage(started);
        return (user + system) / 1000;
    });
    assert.ok(Math.min(...runs) < 20, `${Math.min(...runs).toFixed(2)} ms`);
});
