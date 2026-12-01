import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
window.pdfjsLib = pdfjsLib;

const sharedWorkers = new WeakMap();

/**
 * Returns a lazily created, reusable PDFWorker for the given PDF.js library instance.
 * Recreates the worker only if the previous instance was destroyed.
 * @param {typeof pdfjsLib} [lib]
 * @returns {InstanceType<typeof pdfjsLib.PDFWorker>|undefined}
 */
export function getSharedPdfWorker(lib = pdfjsLib) {
    if (typeof lib?.PDFWorker !== 'function') return undefined;
    let worker = sharedWorkers.get(lib);
    if (!worker || worker.destroyed) {
        worker = new lib.PDFWorker();
        sharedWorkers.set(lib, worker);
    }
    return worker;
}

window.__getSharedPdfWorker = getSharedPdfWorker;

export const pdfjsReady = Promise.resolve(pdfjsLib);
