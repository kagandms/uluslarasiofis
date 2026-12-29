import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CORNER_SEARCH_EDGE, findPageCorners } from '../src/shared/pageCorners.js';
import { chooseFlatSize, flattenQuad, isUsableQuad, moveCropCorner, solveQuadMap, turnCrop, WHOLE_PHOTO } from '../src/shared/pageQuad.js';

const PHOTO = { width: 3000, height: 4000 };
const round = (corners) => corners.map((corner) => corner.map((value) => Math.round(value * 1000) / 1000 + 0));

test('a corner moves alone and stays on the photo', () => {
    const moved = moveCropCorner(WHOLE_PHOTO, 0, [0.1, 0.2], PHOTO);
    assert.deepEqual(round(moved.corners), [[0.1, 0.2], [1, 0], [1, 1], [0, 1]]);
    assert.deepEqual(round(moveCropCorner(moved, 0, [-3, -3], PHOTO).corners), round(WHOLE_PHOTO.corners));
});

test('no corner can make the page crossed, tiny or a strip', () => {
    for (const size of [PHOTO, { width: 900, height: 2000 }, { width: 4000, height: 1800 }, { width: 500, height: 700 }]) {
        let crop = WHOLE_PHOTO;
        for (let step = 0; step < 500; step += 1) {
            crop = moveCropCorner(crop, step % 4, [(step * 0.37) % 1.4 - 0.2, (step * 0.61) % 1.4 - 0.2], size);
            assert.ok(isUsableQuad(crop.corners, size), `${size.width}x${size.height} step ${step}`);
        }
    }
    const crossed = [[1, 0], [0, 0], [1, 1], [0, 1]];
    assert.equal(isUsableQuad(crossed, PHOTO), false);
    assert.equal(isUsableQuad([[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], PHOTO), false);
});

test('four quarter turns lead back to the same part', () => {
    let crop = { turns: 0, corners: [[0.1, 0.2], [0.8, 0.1], [0.9, 0.9], [0, 0.7]] };
    const { corners } = crop;
    crop = turnCrop(crop);
    assert.deepEqual([crop.turns, round(crop.corners)], [1, [[0.3, 0], [0.8, 0.1], [0.9, 0.8], [0.1, 0.9]]]);
    for (let turn = 0; turn < 3; turn += 1) crop = turnCrop(crop);
    assert.deepEqual([crop.turns, round(crop.corners)], [0, corners]);
});

test('a page seen at an angle becomes A4, a plain cut keeps its shape and nothing grows', () => {
    const tilted = chooseFlatSize([[0.1, 0.1], [0.9, 0.14], [0.8, 0.9], [0.15, 0.85]], PHOTO, 2480);
    assert.ok(Math.abs(tilted.height / tilted.width - Math.SQRT2) < 0.002);
    assert.deepEqual(chooseFlatSize(WHOLE_PHOTO.corners, PHOTO, 2480), { width: 1860, height: 2480 });
    assert.deepEqual(chooseFlatSize([[0, 0], [0.5, 0], [0.5, 0.5], [0, 0.5]], PHOTO, 2480), { width: 1500, height: 2000 });
});

test('the flat page shows each part of the tilted page in its place', () => {
    const [width, height] = [300, 400];
    const corners = [[60, 40], [250, 70], [230, 360], [30, 330]];
    const source = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(30) };
    const [a, b, c, d, e, f, g, h] = solveQuadMap(corners, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            const depth = g * x + h * y + 1;
            const [u, v] = [(a * x + b * y + c) / depth, (d * x + e * y + f) / depth];
            if (u < 0 || v < 0 || u > 1 || v > 1) continue;
            source.data.set([u < 0.5 ? 200 : 100, v < 0.5 ? 200 : 100, 255, 255], (y * width + x) * 4);
        }
    }
    const target = { width: 200, height: 280, data: new Uint8ClampedArray(200 * 280 * 4) };
    flattenQuad(source, corners, target);
    const read = (u, v) => [...target.data.subarray((Math.round(v * 279) * 200 + Math.round(u * 199)) * 4).subarray(0, 4)];
    assert.deepEqual(read(0.1, 0.1), [200, 200, 255, 255]);
    assert.deepEqual(read(0.9, 0.1), [100, 200, 255, 255]);
    assert.deepEqual(read(0.9, 0.9), [100, 100, 255, 255]);
    assert.deepEqual(read(0.45, 0.55), [200, 100, 255, 255]);
});

/** A sheet with a table on a desk; `corners` in pixels, null for a photo that shows only paper. */
function drawScene(corners, { paper = 200, desk = 90, shade = 0 } = {}) {
    const [width, height] = [240, CORNER_SEARCH_EDGE];
    const gray = new Uint8Array(width * height);
    const map = corners && solveQuadMap(corners, [[0, 0], [1, 0], [1, 1], [0, 1]]);
    for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
            let [u, v] = [x / width, y / height];
            if (map) {
                const depth = map[6] * x + map[7] * y + 1;
                [u, v] = [(map[0] * x + map[1] * y + map[2]) / depth, (map[3] * x + map[4] * y + map[5]) / depth];
            }
            const isPaper = u >= 0 && v >= 0 && u <= 1 && v <= 1;
            const isTable = isPaper && u > 0.08 && u < 0.92 && v > 0.15 && v < 0.8;
            const isLine = isTable && (Math.min(u - 0.08, 0.92 - u) < 0.008 || (v - 0.15) % 0.1 < 0.006);
            const light = 1 - shade / (1 + Math.exp((x - width / 2) / 14));
            gray[y * width + x] = ((isLine ? 90 : isPaper ? paper : desk) + (x * 7 + y * 13) % 5) * light;
        }
    }
    return findPageCorners(gray, width, height);
}

test('the sheet is found on a desk, tilted and half in the shade', () => {
    for (const corners of [
        [[30, 30], [210, 30], [210, 285], [30, 285]], [[50, 24], [220, 48], [190, 290], [20, 262]], [[60, 40], [185, 44], [215, 290], [22, 284]]
    ]) {
        for (const options of [{}, { shade: 0.5 }]) {
            const found = drawScene(corners, options);
            assert.ok(found, JSON.stringify([corners, options]));
            found.forEach(([x, y], index) => assert.ok(Math.hypot(x * 240 - corners[index][0], y * 320 - corners[index][1]) < 5, `${corners} ${found}`));
        }
    }
});

test('nothing is suggested without a clear sheet', () => {
    const sheet = [[30, 30], [210, 30], [210, 285], [30, 285]];
    assert.equal(drawScene(null), null, 'only paper: the lines of the table are not its edge');
    assert.equal(drawScene(sheet, { desk: 201 }), null, 'white table');
    assert.equal(drawScene([[30, -60], [210, -60], [210, 285], [30, 285]]), null, 'the top is not on the photo');
    assert.equal(drawScene([[30, 160], [210, 160], [210, 285], [30, 285]]), null, 'half a sheet');
    assert.equal(findPageCorners(new Uint8Array(100), 10, 10), null);
});
