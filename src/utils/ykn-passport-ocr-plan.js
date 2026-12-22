/**
 * @fileoverview Pasaportun OCR'a gönderilip gönderilmeyeceğine ve kaç sayfasının okunacağına karar verir.
 */

/**
 * Eksik alan kalmadıysa 0, yalnız Uyruk Kimlik No eksikse 1 (kimlik sayfası), başka alan da eksikse en fazla sayfa sayısı döner.
 * Kimlik numarası her pasaportta basılı olmadığı için tek başına ikinci sayfa okutmaz.
 * @param {{ issueDate?: string, expiryDate?: string, birthPlace?: string, issuingAuthority?: string, uyrukKimlikNo?: string }} fields Eldeki alanlar.
 * @param {number} maxPages Okunabilecek en fazla sayfa.
 * @returns {number} Okunacak sayfa sayısı.
 */
export function countPassportOcrPages(fields, maxPages) {
    const hasRequiredFields = Boolean(fields.issueDate && fields.expiryDate && fields.birthPlace && fields.issuingAuthority);
    if (!hasRequiredFields) return maxPages;
    return fields.uyrukKimlikNo ? 0 : Math.min(1, maxPages);
}
