import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PDFJS_VERSION, buildPdfJsDocumentOptions } from '../src/shared/pdfjs-options.js';
import { isCanvasMostlyBlank, mergeDocumentsToPdf } from '../src/services/pdfMergerService.js';
import { PDFDocument } from 'pdf-lib';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const readProjectFile = (relativePath) => readFileSync(`${projectRoot}${relativePath}`, 'utf8');
const packageJson = JSON.parse(readProjectFile('package.json'));
const pinnedPdfJsVersion = packageJson.dependencies?.['pdfjs-dist'] ?? packageJson.devDependencies?.['pdfjs-dist'];

function makeCanvas(width, height, colorAt = () => [255, 255, 255]) {
    return {
        width,
        height,
        getContext() {
            return {
                getImageData(x, y, w, h) {
                    const data = new Uint8ClampedArray(w * h * 4);
                    for (let row = 0; row < h; row += 1) {
                        for (let col = 0; col < w; col += 1) {
                            const [r, g, b] = colorAt(col, row);
                            const offset = (row * w + col) * 4;
                            data[offset] = r;
                            data[offset + 1] = g;
                            data[offset + 2] = b;
                            data[offset + 3] = 255;
                        }
                    }
                    return { data, width: w, height: h };
                }
            };
        }
    };
}

test('PDFJS_VERSION matches the pinned pdfjs-dist version in package.json', () => {
    assert.equal(pinnedPdfJsVersion, '6.3.289');
    assert.equal(PDFJS_VERSION, pinnedPdfJsVersion);
});

test('buildPdfJsDocumentOptions sets cMap, font and WASM URLs for the pinned version', () => {
    const base = `/pdfjs-support/${pinnedPdfJsVersion}`;
    const options = buildPdfJsDocumentOptions({ data: new Uint8Array([1]), isEvalSupported: false });
    assert.equal(options.cMapUrl, `${base}/cmaps/`);
    assert.equal(options.cMapPacked, true);
    assert.equal(options.standardFontDataUrl, `${base}/standard_fonts/`);
    assert.equal(options.wasmUrl, `${base}/wasm/`);
    assert.deepEqual(options.data, new Uint8Array([1]));
    assert.equal(options.isEvalSupported, false);
});

test('buildPdfJsDocumentOptions preserves caller options and adds exactly the four support keys', () => {
    const options = buildPdfJsDocumentOptions({ url: '/x.pdf' });
    assert.equal(options.url, '/x.pdf');
    assert.deepEqual(Object.keys(buildPdfJsDocumentOptions()).sort(),
        ['cMapPacked', 'cMapUrl', 'standardFontDataUrl', 'wasmUrl']);
});

test('vite.config.js serves the wasm directory with correct content types', () => {
    const viteConfig = readProjectFile('vite.config.js');
    const directories = viteConfig.match(/const pdfjsSupportDirectories = \[([^\]]*)\]/);
    assert.ok(directories, 'pdfjsSupportDirectories declaration not found');
    for (const name of ['cmaps', 'standard_fonts', 'wasm']) {
        assert.match(directories[1], new RegExp(`'${name}'`));
    }
    assert.match(viteConfig, /'application\/wasm'/);
    assert.match(viteConfig, /'text\/javascript; charset=utf-8'/);
    assert.match(viteConfig, /'application\/octet-stream'/);
});

test('installed pdfjs-dist ships the OpenJPEG WASM decoder the wasm route serves', () => {
    assert.ok(existsSync(`${projectRoot}node_modules/pdfjs-dist/wasm/openjpeg.wasm`));
});

test('pdfMergerService passes cMap, font and WASM options to getDocument', async () => {
    const captured = [];
    const hadWindow = 'window' in globalThis;
    const previousWindow = globalThis.window;
    const previousConsoleError = console.error;
    globalThis.window = {
        pdfjsLib: {
            getDocument(options) {
                captured.push(options);
                return { promise: Promise.reject(new Error('stub render failure')), destroy() {} };
            }
        }
    };
    console.error = () => {};
    try {
        // Invalid PDF bytes: the vector pass fails, so the rasterizing pass calls getDocument.
        await assert.rejects(mergeDocumentsToPdf([
            { name: 'scan.pdf', type: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) }
        ]));
    } finally {
        console.error = previousConsoleError;
        if (hadWindow) globalThis.window = previousWindow;
        else delete globalThis.window;
    }
    assert.ok(captured.length >= 1, 'getDocument was not called');
    const base = `/pdfjs-support/${PDFJS_VERSION}`;
    for (const options of captured) {
        assert.equal(options.cMapUrl, `${base}/cmaps/`);
        assert.equal(options.cMapPacked, true);
        assert.equal(options.standardFontDataUrl, `${base}/standard_fonts/`);
        assert.equal(options.wasmUrl, `${base}/wasm/`);
        assert.ok(options.data instanceof Uint8Array);
    }
});

test('UI and YKN PDF.js call sites use the shared options helper', () => {
    for (const relativePath of ['src/ui/documents-manager.js', 'src/managers/yknManager.js']) {
        const source = readProjectFile(relativePath);
        assert.match(source, /import \{ buildPdfJsDocumentOptions \} from '[./]+shared\/pdfjs-options\.js'/, relativePath);
        assert.doesNotMatch(source, /cMapUrl:/, `${relativePath} still builds cMapUrl inline`);
        assert.match(source, /getDocument\(buildPdfJsDocumentOptions\(/, relativePath);
    }
});

test('isCanvasMostlyBlank detects an all-white canvas', () => {
    assert.equal(isCanvasMostlyBlank(makeCanvas(40, 50)), true);
});

test('isCanvasMostlyBlank rejects a canvas with dark content', () => {
    const withBlackBlock = makeCanvas(40, 50, (x, y) => (x < 10 && y < 10 ? [0, 0, 0] : [255, 255, 255]));
    assert.equal(isCanvasMostlyBlank(withBlackBlock), false);
    assert.equal(isCanvasMostlyBlank(makeCanvas(40, 50, () => [0, 0, 0])), false);
});

test('isCanvasMostlyBlank returns false instead of throwing for unreadable canvases', () => {
    assert.equal(isCanvasMostlyBlank(null), false);
    assert.equal(isCanvasMostlyBlank({ width: 0, height: 0 }), false);
    assert.equal(isCanvasMostlyBlank({
        width: 10,
        height: 10,
        getContext() { throw new Error('tainted canvas'); }
    }), false);
});

// Smallest JPEG that pdf-lib accepts: SOI, a 1x1 three-component SOF0 header, EOI. pdf-lib reads only the header.
const ONE_PIXEL_JPEG = new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x01, 0x00, 0x01, 0x03,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9
]);

/**
 * Test double for an encrypted source PDF. pdf-lib still loads the bytes (ignoreEncryption), but reports isEncrypted,
 * so the merger takes the encrypted branch. Page copies and pdf.js document opens are counted, and restore() puts back
 * every global and prototype it replaced.
 */
function stubEncryptedSourcePdf() {
    const originalLoad = PDFDocument.load;
    const originalCopyPages = PDFDocument.prototype.copyPages;
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const stats = { copyPages: 0, pdfJsDocumentsOpened: 0 };
    PDFDocument.load = async (...args) => {
        const loaded = await originalLoad.apply(PDFDocument, args);
        loaded.isEncrypted = true;
        return loaded;
    };
    PDFDocument.prototype.copyPages = function countedCopyPages(...args) {
        stats.copyPages += 1;
        return originalCopyPages.apply(this, args);
    };
    const onePagePdfJsDocument = {
        numPages: 1,
        getPage: async () => ({
            getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale }),
            render: () => ({ promise: Promise.resolve() }),
            cleanup() {}
        })
    };
    globalThis.window = {
        pdfjsLib: {
            getDocument() {
                stats.pdfJsDocumentsOpened += 1;
                return { promise: Promise.resolve(onePagePdfJsDocument), destroy() {} };
            }
        }
    };
    globalThis.document = {
        createElement: () => ({
            width: 0,
            height: 0,
            getContext: () => ({}),
            toBlob(callback) { callback(new Blob([ONE_PIXEL_JPEG], { type: 'image/jpeg' })); }
        })
    };
    return {
        stats,
        restore() {
            PDFDocument.load = originalLoad;
            PDFDocument.prototype.copyPages = originalCopyPages;
            if (previousWindow === undefined) delete globalThis.window;
            else globalThis.window = previousWindow;
            if (previousDocument === undefined) delete globalThis.document;
            else globalThis.document = previousDocument;
        }
    };
}

async function makeOnePagePdfBytes() {
    const source = await PDFDocument.create();
    source.addPage([612, 792]);
    return source.save();
}

test('mergeDocumentsToPdf rasterizes an encrypted PDF instead of copying its still-encrypted pages', async () => {
    const sourceBytes = await makeOnePagePdfBytes();
    const stub = stubEncryptedSourcePdf();
    let result;
    try {
        result = await mergeDocumentsToPdf([{ name: 'encrypted.pdf', type: 'application/pdf', bytes: sourceBytes }]);
    } finally {
        stub.restore();
    }
    assert.equal(stub.stats.copyPages, 0, 'encrypted pages must never be copied with copyPages');
    assert.equal(stub.stats.pdfJsDocumentsOpened, 1, 'pdf.js renders the encrypted source');
    assert.equal(result.metrics.rasterizedPdfs, true);
    assert.equal((await PDFDocument.load(result.bytes)).getPageCount(), 1);
});

test('mergeDocumentsToPdf throws for an encrypted PDF when the caller passes rasterizePdfs: false', async () => {
    const sourceBytes = await makeOnePagePdfBytes();
    const stub = stubEncryptedSourcePdf();
    try {
        await assert.rejects(
            mergeDocumentsToPdf([{ name: 'encrypted.pdf', type: 'application/pdf', bytes: sourceBytes }], undefined, { rasterizePdfs: false }),
            /rasterizePdfs: false/
        );
    } finally {
        stub.restore();
    }
    assert.equal(stub.stats.copyPages, 0, 'the refused encrypted PDF is not copied');
    assert.equal(stub.stats.pdfJsDocumentsOpened, 0, 'the refused encrypted PDF is not rendered either');
});
