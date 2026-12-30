/** Markers that start a frame header; C4, C8 and CC in the same range mean something else. */
function isFrameHeader(marker) {
    return marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
}

/**
 * Reads the pixel size from a JPEG's header without decoding it.
 * @param {Uint8Array} bytes Untrusted file content.
 * @returns {{width: number, height: number}|null} Null when this is not a JPEG or its size cannot be read.
 */
export function readJpegSize(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return null;
    let offset = 2;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xFF) return null;
        const marker = bytes[offset + 1];
        // A marker may be padded with extra FF bytes.
        if (marker === 0xFF) { offset += 1; continue; }
        // Image data or the end before any frame header: there is no size.
        if (marker === 0xDA || marker === 0xD9) return null;
        const length = bytes[offset + 2] * 256 + bytes[offset + 3];
        if (length < 2) return null;
        if (isFrameHeader(marker)) {
            if (length < 8 || offset + 9 > bytes.length) return null;
            return { height: bytes[offset + 5] * 256 + bytes[offset + 6], width: bytes[offset + 7] * 256 + bytes[offset + 8] };
        }
        offset += 2 + length;
    }
    return null;
}
