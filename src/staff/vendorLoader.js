// Lazy loaders for heavy third-party libraries (served from the local bundle, not a CDN).
const XLSX_LOAD_ERROR = 'Excel kütüphanesi (XLSX) yüklenemedi. Sayfayı yenileyip tekrar deneyin.';

let xlsxPromise = null;
let cropperPromise = null;

export async function loadXlsx(view = globalThis) {
    if (view?.XLSX) return view.XLSX;
    if (!xlsxPromise) {
        xlsxPromise = import('xlsx').then((mod) => (mod.default && mod.default.utils ? mod.default : mod));
    }
    try {
        const XLSX = await xlsxPromise;
        try { if (view) view.XLSX = XLSX; } catch { /* read-only global */ }
        return XLSX;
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
