const BLOB_REVOKE_DELAY_MS = 60_000;
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const ZIP_TYPE = 'application/zip';

export function downloadFile(doc, { fileName, bytes }, type) {
    const view = doc.defaultView || globalThis;
    const BlobCtor = view.Blob || globalThis.Blob;
    const objectUrl = view.URL.createObjectURL(new BlobCtor([bytes], { type }));
    const link = doc.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    link.hidden = true;
    doc.body.append(link);
    link.click();
    link.remove();
    // Revoking at once can cancel the download in some browsers.
    const timer = view.setTimeout(() => view.URL.revokeObjectURL?.(objectUrl), BLOB_REVOKE_DELAY_MS);
    timer?.unref?.();
}
