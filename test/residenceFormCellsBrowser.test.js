import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { CELL, FONT_SIZE, measureCharacter } from '../src/shared/residenceFormCells.js';
import {
    checkCells,
    computeTargetCellHeight,
    detectTurn,
    enginePointToSent,
    solveHomography,
    warpQuadToGray
} from '../src/public/residenceFormCells.js';
import { readResidenceFormPhotos } from '../src/public/residenceFormPhotoReader.js';

const UNIT = FONT_SIZE / 1000;
const INK = {
    A: [14, 654], D: [81, 674], E: [86, 616], I: [91, 188], L: [76, 537], M: [73, 761],
    N: [76, 646], R: [88, 684], S: [49, 620], Y: [14, 653],
    a: [36, 530], c: [30, 477], e: [40, 516], i: [67, 155], l: [67, 155], m: [65, 769], o: [35, 521],
    p: [58, 517], x: [11, 490], '@': [69, 945], '.': [87, 191]
};

/** Renders a synthetic grayscale cell matching Helvetica metrics for full-pipeline perspective tests. */
function renderSyntheticCellGray(text, { width = CELL.width * CELL.scale, height = 170, bg = 232, ink = 70 } = {}) {
    const k = CELL.scale;
    const gray = new Uint8Array(width * height).fill(bg);
    const paint = (x0, y0, x1, y1, val) => {
        for (let y = Math.max(0, Math.round(y0)); y <= Math.min(height - 1, Math.round(y1)); y += 1) {
            for (let x = Math.max(0, Math.round(x0)); x <= Math.min(width - 1, Math.round(x1)); x += 1) {
                if (val < gray[y * width + x]) gray[y * width + x] = val;
            }
        }
    };
    paint(5.6 * k, 0, 8.0 * k, height - 1, ink);
    paint(0, 0, width - 1, 1.2 * k, ink);
    paint(0, height - 1.4 * k, width - 1, height - 1, ink);
    if (text) {
        const startX = 10 * k;
        const baseY = Math.round(height / 2 + 5.5 * k);
        const capHeight = 10.6 * k;
        const firstBase = text[0].normalize('NFD')[0];
        const firstBearing = (INK[firstBase]?.[0] ?? 50) * UNIT * k;
        let cursor = startX - firstBearing;
        for (const ch of text) {
            const adv = measureCharacter(ch) * k;
            if (ch === ' ') {
                cursor += adv;
                continue;
            }
            const base = ch.normalize('NFD')[0];
            const [lB, rB] = INK[base] ?? [50, adv / (UNIT * k) - 50];
            const gx0 = cursor + lB * UNIT * k;
            const gx1 = cursor + rB * UNIT * k;
            const isLower = ch >= 'a' && ch <= 'z';
            const yBot = baseY;
            const yTop = yBot - (isLower ? 7.6 * k : capHeight);
            if (ch === 'I' || ch === 'İ') {
                paint(gx0, yTop, gx1, yBot, ink);
                if (ch === 'İ') paint(gx0, yBot - 12.9 * k, gx1, yBot - 11.4 * k, ink);
            } else {
                paint(gx0, yTop, gx0 + 1.4 * k, yBot, ink);
                paint(gx1 - 1.4 * k, yTop, gx1, yBot, ink);
                paint(gx0, yTop, gx1, yTop + 1.4 * k, ink);
                paint(gx0, yBot - 1.4 * k, gx1, yBot, ink);
            }
            cursor += adv;
        }
    }
    return { gray, width, height };
}

/** Rotates a grayscale buffer clockwise by 0/90/180/270 degrees. */
function rotateGray(gray, width, height, turn) {
    if (turn === 0) return { gray: new Uint8Array(gray), width, height };
    const outW = turn === 90 || turn === 270 ? height : width;
    const outH = turn === 90 || turn === 270 ? width : height;
    const out = new Uint8Array(outW * outH);
    for (let y = 0; y < outH; y += 1) {
        for (let x = 0; x < outW; x += 1) {
            let sx = x;
            let sy = y;
            if (turn === 90) {
                sx = y;
                sy = height - 1 - x;
            } else if (turn === 180) {
                sx = width - 1 - x;
                sy = height - 1 - y;
            } else if (turn === 270) {
                sx = width - 1 - y;
                sy = x;
            }
            out[y * outW + x] = gray[sy * width + sx];
        }
    }
    return { gray: out, width: outW, height: outH };
}

/** Creates an asymmetric synthetic form image with dark printed label anchors and an optional uneven shadow. */
function createFormWithAnchors(width = 300, height = 420, { shadow = false } = {}) {
    const gray = new Uint8Array(width * height);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const shade = shadow ? 0.5 + 0.5 * (y / height) : 1;
            gray[y * width + x] = Math.round(235 * shade);
        }
    }
    const anchors = [
        [24, 55, 86, 65],
        [150, 55, 220, 65],
        [24, 92, 95, 102],
        [24, 130, 82, 140],
        [155, 130, 230, 140],
        [24, 172, 105, 182]
    ];
    for (const [l, t, r, b] of anchors) {
        for (let y = t; y < b; y += 1) {
            for (let x = l; x < r; x += 2) {
                // Vertical strokes mimic printed letters so both edge and ink density peak inside labels.
                gray[y * width + x] = 40;
            }
        }
    }
    return { gray, width, height, anchors };
}

function rotatePointForward(x, y, turn, sentWidth, sentHeight) {
    if (turn === 90) return [sentHeight - y, x];
    if (turn === 180) return [sentWidth - x, sentHeight - y];
    if (turn === 270) return [y, sentWidth - x];
    return [x, y];
}

function rotateBoxForward([l, t, r, b], turn, sentWidth, sentHeight) {
    const [x1, y1] = rotatePointForward(l, t, turn, sentWidth, sentHeight);
    const [x2, y2] = rotatePointForward(r, b, turn, sentWidth, sentHeight);
    return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

test('detectTurn identifies all 4 rotations (0, 90, 180, 270) even with uneven shadows', () => {
    const upright = createFormWithAnchors(300, 420, { shadow: true });
    for (const sentTurn of [0, 90, 180, 270]) {
        // Sent picture is upright rotated into a sideways/upside-down camera orientation; engine sees upright anchors.
        //Wait: engine is `upright` if sent was rotated by `turnFromUprightToSent`, so sent->engine is (360 - sentTurn) % 360.
        const sent = rotateGray(upright.gray, upright.width, upright.height, sentTurn);
        const expectedTurn = (360 - sentTurn) % 360;
        const detected = detectTurn(
            sent.gray, sent.width, sent.height,
            sent.width * 4, sent.height * 4,
            upright.anchors.map(([l, t, r, b]) => [l * 4, t * 4, r * 4, b * 4])
        );
        assert.equal(detected, expectedTurn, `sentTurn=${sentTurn}`);
    }

    // Also verify when sent is always upright and the engine rotated its picture by 0/90/180/270.
    for (const engineTurn of [0, 90, 180, 270]) {
        const engineAnchors = upright.anchors.map((box) => rotateBoxForward(box, engineTurn, upright.width, upright.height));
        const detected = detectTurn(
            upright.gray, upright.width, upright.height,
            upright.width, upright.height,
            engineAnchors
        );
        assert.equal(detected, engineTurn, `engineTurn=${engineTurn}`);
    }
});

test('detectTurn returns null on blank or rotation-symmetric images', () => {
    const blank = new Uint8Array(300 * 420).fill(240);
    assert.equal(detectTurn(blank, 300, 420, 300, 420, [[20, 40, 100, 52]]), null);

    // Square image with identical centered square anchor: all 4 turns have identical density.
    const sym = new Uint8Array(200 * 200).fill(240);
    for (let y = 90; y < 110; y += 1) {
        for (let x = 90; x < 110; x += 2) sym[y * 200 + x] = 40;
    }
    assert.equal(detectTurn(sym, 200, 200, 200, 200, [[90, 90, 110, 110]]), null);
});

test('solveHomography and warpQuadToGray accurately undo perspective tilt and feed measureCell', async () => {
    const fromQuad = [[0, 0], [1950, 0], [1950, 170], [0, 170]];
    const toQuad = [[420, 610], [2390, 645], [2375, 818], [412, 780]];
    const h = solveHomography(fromQuad, toQuad);
    assert.ok(h);
    for (let i = 0; i < 4; i += 1) {
        const [u, v] = fromQuad[i];
        const denom = h[6] * u + h[7] * v + 1;
        const px = (h[0] * u + h[1] * v + h[2]) / denom;
        const py = (h[3] * u + h[4] * v + h[5]) / denom;
        assert.ok(Math.hypot(px - toQuad[i][0], py - toQuad[i][1]) < 1e-5);
    }
    assert.equal(solveHomography([[0, 0], [10, 0], [20, 0], [30, 0]], toQuad), null);

    // Render a crisp 'ALİ' cell into a larger tilted original photo via inverse mapping, then recover via checkCells.
    const cell = renderSyntheticCellGray('ALİ', { height: 170 });
    const origW = 2800;
    const origH = 3800;
    const origGray = new Uint8Array(origW * origH).fill(232);
    // Asymmetric anchors so rotation 0° wins unambiguously.
    const anchors = [[100, 120, 380, 160], [100, 260, 420, 300], [1500, 120, 1850, 160]];
    for (const [l, t, r, b] of anchors) {
        for (let y = t; y < b; y += 1) {
            for (let x = l; x < r; x += 4) origGray[y * origW + x] = 45;
        }
    }

    // Place the 'ALİ' cell inside a tilted quad in the original photo (near bottom-right, scaled ~0.9x).
    const cellOrigQuad = [[520, 1100], [2275, 1140], [2268, 1295], [514, 1254]];
    const invH = solveHomography(cellOrigQuad, [[0, 0], [cell.width, 0], [cell.width, cell.height], [0, cell.height]]);
    const minX = Math.floor(Math.min(...cellOrigQuad.map(([x]) => x)));
    const maxX = Math.ceil(Math.max(...cellOrigQuad.map(([x]) => x)));
    const minY = Math.floor(Math.min(...cellOrigQuad.map(([, y]) => y)));
    const maxY = Math.ceil(Math.max(...cellOrigQuad.map(([, y]) => y)));
    for (let y = minY; y <= maxY; y += 1) {
        for (let x = minX; x <= maxX; x += 1) {
            const d = invH[6] * (x + 0.5) + invH[7] * (y + 0.5) + 1;
            const u = Math.round((invH[0] * (x + 0.5) + invH[1] * (y + 0.5) + invH[2]) / d - 0.5);
            const v = Math.round((invH[3] * (x + 0.5) + invH[4] * (y + 0.5) + invH[5]) / d - 0.5);
            if (u >= 0 && u < cell.width && v >= 0 && v < cell.height) {
                origGray[y * origW + x] = cell.gray[v * cell.width + u];
            }
        }
    }

    // Engine saw a 90° clockwise turn of a 1400x1900 sent picture.
    const sentW = 1400;
    const sentH = 1900;
    const scaleX = sentW / origW;
    const scaleY = sentH / origH;
    const engineAnchors = anchors.map(([l, t, r, b]) => rotateBoxForward([l * scaleX, t * scaleY, r * scaleX, b * scaleY], 90, sentW, sentH));
    const engineQuad = cellOrigQuad.map(([ox, oy]) => rotatePointForward(ox * scaleX, oy * scaleY, 90, sentW, sentH));

    // Confirm direct warpQuadToGray height computation.
    const dstH = computeTargetCellHeight(cellOrigQuad);
    assert.ok(dstH >= 165 && dstH <= 175);
    const directWarp = warpQuadToGray(origGray, origW, origH, cellOrigQuad, CELL.width * CELL.scale, dstH);
    assert.equal(directWarp.length, CELL.width * CELL.scale * dstH);

    // Confirm full checkCells: rescues 'ALI' -> 'ALİ' with isDotCertain: true, and rejects wrong-width 'AL'.
    const confirmed = await checkCells(
        { gray: origGray, width: origW, height: origH, sentWidth: sentW, sentHeight: sentH },
        { anchors: engineAnchors, items: [{ field: 'first_name', text: 'ALI', quad: engineQuad }] }
    );
    assert.deepEqual(confirmed, { first_name: { value: 'ALİ', isDotCertain: true } });

    const rejected = await checkCells(
        { gray: origGray, width: origW, height: origH, sentWidth: sentW, sentHeight: sentH },
        { anchors: engineAnchors, items: [{ field: 'first_name', text: 'AL', quad: engineQuad }] }
    );
    assert.deepEqual(rejected, { first_name: { value: null, isDotCertain: false } });
});

test('checkCells only reads bounding-box regions via getImageData and cleans up on abort or error', async (context) => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const { window } = dom;
    const getImageDataCalls = [];
    let closedBitmaps = 0;
    const origBitmap = globalThis.createImageBitmap;
    context.after(() => {
        globalThis.createImageBitmap = origBitmap;
        dom.window.close();
    });

    globalThis.createImageBitmap = async () => ({
        width: 3000,
        height: 4000,
        close() { closedBitmaps += 1; }
    });
    window.HTMLCanvasElement.prototype.getContext = function getContext() {
        const canvas = this;
        return {
            fillStyle: '',
            fillRect() {},
            drawImage() {},
            getImageData(x, y, w, h) {
                getImageDataCalls.push([canvas.width, canvas.height, x, y, w, h]);
                const data = new Uint8ClampedArray(w * h * 4);
                data.fill(235);
                if (canvas.width <= 480) {
                    // Scaled anchor box [75, 100, 300, 180] in 1500x2000 -> [18, 24, 72, 43] in 360x480.
                    for (let py = 24; py < 43; py += 1) {
                        for (let px = 18; px < 72; px += 2) {
                            const i = (py * w + px) * 4;
                            data[i] = data[i + 1] = data[i + 2] = 40;
                        }
                    }
                } else {
                    // Draw a clear left cell border with empty interior so measureCell rejects as empty (false).
                    for (let py = 0; py < h; py += 1) {
                        for (let px = Math.floor(w * 0.015); px < Math.ceil(w * 0.021); px += 1) {
                            const i = (py * w + px) * 4;
                            data[i] = data[i + 1] = data[i + 2] = 60;
                        }
                    }
                }
                return { data };
            }
        };
    };

    const file = new File(['x'], 'form.jpg', { type: 'image/jpeg' });
    const cells = {
        anchors: [[75, 100, 300, 180]],
        items: [{ field: 'first_name', text: 'ALİ', quad: [[200, 400], [900, 400], [900, 480], [200, 480]] }]
    };

    const result = await checkCells({ file, document: window.document, sentWidth: 1500, sentHeight: 2000 }, cells);
    // Blank crop means empty cell -> hasExpectedWidth: false -> value: null.
    assert.deepEqual(result, { first_name: { value: null, isDotCertain: false } });
    assert.equal(closedBitmaps, 1);
    // Must NEVER call getImageData on a 3000x4000 buffer: first call is small preview (~360x480), second is cell bbox.
    assert.equal(getImageDataCalls.length, 2);
    assert.ok(getImageDataCalls.every(([cw, ch]) => cw < 2000 && ch < 2000));

    // Pre-aborted signal returns {} without decoding.
    const ac = new AbortController();
    ac.abort();
    assert.deepEqual(await checkCells({ file, document: window.document, sentWidth: 1500, sentHeight: 2000 }, cells, { signal: ac.signal }), {});
    assert.equal(closedBitmaps, 1);

    // Abort during decode closes bitmap and returns {}.
    const midAc = new AbortController();
    globalThis.createImageBitmap = async () => {
        midAc.abort();
        return { width: 3000, height: 4000, close() { closedBitmaps += 1; } };
    };
    assert.deepEqual(await checkCells({ file, document: window.document, sentWidth: 1500, sentHeight: 2000 }, cells, { signal: midAc.signal }), {});
    assert.equal(closedBitmaps, 2);

    // Malformed / throwing inputs never reject.
    assert.deepEqual(await checkCells(null, cells), {});
    assert.deepEqual(await checkCells({ file }, null), {});
});

test('merge matrix, 3s post-last-page limit, 45s budget, and cancel in readResidenceFormPhotos', async (context) => {
    const READS_URL = '/api/public/residence-form-reads';
    const setup = () => {
        const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://portal.test/' });
        const { window } = dom;
        window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, drawImage() {} });
        window.HTMLCanvasElement.prototype.toBlob = (cb, type) => cb(new Blob([new Uint8Array(1000)], { type }));
        const origBitmap = globalThis.createImageBitmap;
        const origFetch = globalThis.fetch;
        globalThis.createImageBitmap = async () => ({ width: 3000, height: 4000, close() {} });
        const requests = [];
        globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
            const req = {
                method: options.method, path: url.slice(READS_URL.length), options,
                answer: (status, body = {}) => resolve(Response.json(body, { status }))
            };
            options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            requests.push(req);
            if (req.method === 'DELETE') req.answer(200, { cancelled: true });
        });
        context.after(() => {
            globalThis.createImageBitmap = origBitmap;
            globalThis.fetch = origFetch;
            dom.window.close();
        });
        return { window, requests };
    };
    const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setImmediate(r)); };
    const files = [new File(['1'], '1.jpg', { type: 'image/jpeg' }), new File(['2'], '2.jpg', { type: 'image/jpeg' })];
    const dummyCells = { anchors: [[10, 10, 50, 20]], items: [{ field: 'first_name', text: 'ALİ', quad: [[0, 0], [10, 0], [10, 5], [0, 5]] }] };

    // 1. Full merge matrix:
    // - first_name: page.fields null, width true, isDotCertain true -> filled + dotCertain
    // - last_name: page.fields 'ESKİ', width false -> cleared to null!
    // - student_email: page.fields 'a@b.com', width null (omitted) -> kept 'a@b.com'
    // - student_number (only on page 2): page.fields '2026', width true with isDotCertain false on first_name in case 2
    {
        const { window, requests } = setup();
        const promise = readResidenceFormPhotos(files, {
            document: window.document,
            checkCells: async (_src, cells) => {
                if (cells.tag === 'p1') {
                    return {
                        first_name: { value: 'ALİ', isDotCertain: true },
                        last_name: { value: null, isDotCertain: false }
                    };
                }
                return {}; // student_email undecided (omitted)
            }
        });
        await settle();
        requests[0].answer(201, { read: { id: 'r1', estimated_page_seconds: 5, estimated_wait_seconds: 0 } });
        await settle();
        requests[1].answer(200, {
            page: {
                is_form: true,
                fields: { first_name: null, last_name: 'YANLIŞ', passport_number: 'P123' },
                cells: { ...dummyCells, tag: 'p1' }
            }
        });
        await settle();
        requests[2].answer(200, {
            page: {
                is_form: true,
                fields: { student_email: 'aylin@example.com' },
                cells: { ...dummyCells, tag: 'p2' }
            }
        });
        assert.deepEqual(await promise, {
            status: 'filled',
            source: 'photo',
            fields: { first_name: 'ALİ', last_name: null, passport_number: 'P123', student_email: null },
            dotCertainFields: ['first_name']
        });
    }

    // 2. When checkCells returns isDotCertain: false for a rescued name, the name stays empty.
    {
        const { window, requests } = setup();
        const promise = readResidenceFormPhotos([files[0]], {
            document: window.document,
            checkCells: async () => ({ first_name: { value: 'ALİ', isDotCertain: false } })
        });
        await settle();
        requests[0].answer(201, { read: { id: 'r1', estimated_page_seconds: 5, estimated_wait_seconds: 0 } });
        await settle();
        requests[1].answer(200, {
            page: { is_form: true, fields: { first_name: null, passport_number: 'P123' }, cells: dummyCells }
        });
        assert.deepEqual(await promise, {
            status: 'filled',
            source: 'photo',
            fields: { first_name: null, passport_number: 'P123' }
        });
    }

    // 3. 3s post-last-page timeout aborts hanging checkCells and leaves the unconfirmed name empty.
    {
        const { window, requests } = setup();
        context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        let cellSignal = null;
        let resolved = false;
        const promise = readResidenceFormPhotos([files[0]], {
            document: window.document,
            checkCells: (_src, _cells, { signal }) => {
                cellSignal = signal;
                return new Promise(() => {});
            }
        }).then((out) => { resolved = true; return out; });
        await settle();
        requests[0].answer(201, { read: { id: 'r1', estimated_page_seconds: 5, estimated_wait_seconds: 0 } });
        await settle();
        requests[1].answer(200, {
            page: { is_form: true, fields: { first_name: 'AYLİN', passport_number: 'P123' }, cells: dummyCells }
        });
        await settle();
        assert.equal(resolved, false);
        assert.equal(cellSignal.aborted, false);
        context.mock.timers.tick(2999);
        await settle();
        assert.equal(resolved, false);
        context.mock.timers.tick(1);
        const outcome = await promise;
        assert.equal(cellSignal.aborted, true);
        assert.deepEqual(outcome, { status: 'filled', source: 'photo', fields: { first_name: null, passport_number: 'P123' } });
        context.mock.timers.reset();
    }

    // 4. 45s total budget caps the post-last-page wait if less than 3s remains.
    {
        const { window, requests } = setup();
        context.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
        let cellSignal = null;
        let resolved = false;
        const promise = readResidenceFormPhotos([files[0]], {
            document: window.document,
            limitMs: 10_000,
            checkCells: (_src, _cells, { signal }) => {
                cellSignal = signal;
                return new Promise(() => {});
            }
        }).then((out) => { resolved = true; return out; });
        await settle();
        requests[0].answer(201, { read: { id: 'r1', estimated_page_seconds: 5, estimated_wait_seconds: 0 } });
        await settle();
        context.mock.timers.tick(9500);
        requests[1].answer(200, {
            page: { is_form: true, fields: { first_name: 'AYLİN', passport_number: 'P123' }, cells: dummyCells }
        });
        await settle();
        context.mock.timers.tick(499);
        await settle();
        assert.equal(resolved, false);
        context.mock.timers.tick(1);
        const outcome = await promise;
        assert.equal(cellSignal.aborted, true);
        assert.deepEqual(outcome, { status: 'filled', source: 'photo', fields: { first_name: null, passport_number: 'P123' } });
        context.mock.timers.reset();
    }

    // 5. External signal abort during the 3s wait cancels checkCells immediately and returns unreadable.
    {
        const { window, requests } = setup();
        const ac = new AbortController();
        let cellSignal = null;
        const promise = readResidenceFormPhotos([files[0]], {
            document: window.document,
            signal: ac.signal,
            checkCells: (_src, _cells, { signal }) => {
                cellSignal = signal;
                return new Promise(() => {});
            }
        });
        await settle();
        requests[0].answer(201, { read: { id: 'r1', estimated_page_seconds: 5, estimated_wait_seconds: 0 } });
        await settle();
        requests[1].answer(200, {
            page: { is_form: true, fields: { first_name: 'AYLİN' }, cells: dummyCells }
        });
        await settle();
        assert.equal(cellSignal.aborted, false);
        ac.abort();
        const outcome = await promise;
        assert.equal(cellSignal.aborted, true);
        assert.deepEqual(outcome, { status: 'unreadable' });
    }
});
