// Lazy loaders for heavy third-party libraries (served from the local bundle, not a CDN).
const XLSX_LOAD_ERROR = 'Excel kütüphanesi (XLSX) yüklenemedi. Sayfayı yenileyip tekrar deneyin.';
const XLSX_SCRIPT_SRC = '/vendor/xlsx.full.min.js';

let xlsxPromise = null;
let cropperPromise = null;

// Injects (or reuses) the self-hosted SheetJS classic script. The bundle defines window.XLSX itself.
function injectXlsxScript(view) {
    const doc = view.document;
    return new Promise((resolve, reject) => {
        let script = doc.querySelector('script[data-vendor-xlsx]');
        const isNew = !script;
        if (isNew) {
            script = doc.createElement('script');
            script.src = XLSX_SCRIPT_SRC;
            script.async = true;
            script.dataset.vendorXlsx = '';
        }
        const onError = () => {
            script.remove();
            reject(new Error(XLSX_LOAD_ERROR));
        };
        script.addEventListener('load', () => {
            if (view.XLSX) resolve(view.XLSX);
            else onError();
        }, { once: true });
        script.addEventListener('error', onError, { once: true });
        if (isNew) (doc.head || doc.documentElement).appendChild(script);
    });
}

export async function loadXlsx(view = globalThis) {
    if (view?.XLSX) return view.XLSX;
    if (!view?.document) throw new Error(XLSX_LOAD_ERROR);
    if (!xlsxPromise) xlsxPromise = injectXlsxScript(view);
    try {
        return await xlsxPromise;
    } catch {
        xlsxPromise = null;
        throw new Error(XLSX_LOAD_ERROR);
    }
}

export async function loadCropper(view = globalThis) {
    if (typeof view?.Cropper === 'function') return view.Cropper;
    if (!cropperPromise) {
        cropperPromise = (async () => {
            await import('cropperjs/dist/cropper.css').catch(() => {});
            const mod = await import('cropperjs');
            return mod.default || mod;
        })();
    }
    try {
        const Cropper = await cropperPromise;
        try { if (view) view.Cropper = Cropper; } catch { /* read-only global */ }
        return Cropper;
    } catch (error) {
        cropperPromise = null;
        throw error;
    }
}
