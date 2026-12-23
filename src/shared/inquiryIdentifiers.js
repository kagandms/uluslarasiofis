// Gelen soru mesajından başvuru numarası, öğrenci numarası ve pasaport numarası adaylarını
// yalnızca kurallarla (yapay zekâ olmadan) ayıklar. Çıktı kesin eşleşme değil, aday listesidir;
// kesin eşleşme başvuru kaydıyla karşılaştırılarak yapılır.

// Küçük harf "l" ile yazılmış "I" (ör. lTU) yaygın bir yazım hatasıdır; yalnızca ilk harf için hoşgörülür.
const REFERENCE_PATTERN = /(?<![\p{L}\p{N}])[İIıil]TU[\s-]?(?:(\d{2})[\s-]?([2-9A-HJKMNP-Z]{7})|([2-9A-HJKMNP-Z]{4})[\s-]?([2-9A-HJKMNP-Z]{4}))\b/giu;
// Öğrenci numarası: 6-12 haneli, başka harf/rakama bitişik olmayan rakam dizisi.
// "no", "no:", "numara", "numaram" gibi etiketlerin boşluksuz bitişik yazıldığı biçim de kabul edilir.
const STUDENT_NUMBER_PATTERN = /(?<![\p{L}\p{N}])\d{6,12}(?![\p{L}\p{N}])|(?<=(?<![\p{L}\p{N}])(?:no|numara|numaram)[:.\-]?)\d{6,12}(?![\p{L}\p{N}])/giu;
// Pasaport numarası: 1-2 harf + 6-9 rakam (ör. U12345678).
const PASSPORT_PATTERN = /(?<![\p{L}\p{N}])[A-Z]{1,2}\d{6,9}(?![\p{L}\p{N}])/gu;

const MAX_CANDIDATES_PER_KIND = 3;

function unique(values) {
    return [...new Set(values)];
}

/**
 * Mesajdaki kimlik adaylarını ayıklar.
 * @param {string} message Ziyaretçinin soru metni.
 * @returns {{referenceNumbers: string[], studentNumbers: string[], passportNumbers: string[]}}
 *   Her tür için en çok 3 aday; boş olabilir.
 */
export function extractInquiryIdentifiers(message) {
    const text = typeof message === 'string' ? message : '';
    const referenceNumbers = unique(
        [...text.matchAll(REFERENCE_PATTERN)].map((match) => `ITU-${match[1] ?? match[3]}-${match[2] ?? match[4]}`.toUpperCase())
    ).slice(0, MAX_CANDIDATES_PER_KIND);
    // Başvuru numarasının parçaları öğrenci/pasaport adayı sayılmasın.
    const withoutReferences = text.replace(REFERENCE_PATTERN, ' ');
    const passportNumbers = unique(
        [...withoutReferences.toUpperCase().matchAll(PASSPORT_PATTERN)].map((match) => match[0])
    ).slice(0, MAX_CANDIDATES_PER_KIND);
    const studentNumbers = unique(
        [...withoutReferences.matchAll(STUDENT_NUMBER_PATTERN)].map((match) => match[0])
    ).slice(0, MAX_CANDIDATES_PER_KIND);
    return { referenceNumbers, studentNumbers, passportNumbers };
}
