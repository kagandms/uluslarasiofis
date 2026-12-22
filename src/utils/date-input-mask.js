/**
 * @fileoverview GG.AA.YYYY tarih kutuları için yazım biçimlendirmesi. Tarihin ortasındaki gün, ay veya
 * yıl düzeltilirken diğer bölümler kaymaz ve imleç yazılan yerde kalır.
 */

const PART_LENGTHS = [2, 2, 4];

// Dolu bölüme fazladan yazılan rakam, imlecin önündeki eski rakamın yerine geçer.
function fitPart(part, maxLength, caretInPart) {
    if (part.length <= maxLength) return part;
    if (caretInPart < 1 || caretInPart > part.length) return part.slice(0, maxLength);
    const extra = part.length - maxLength;
    return (part.slice(0, caretInPart) + part.slice(caretInPart + extra)).slice(0, maxLength);
}

/**
 * @param {string} text Kutudaki metin.
 * @param {number} [caret] İmlecin metindeki yeri.
 * @returns {{ value: string, caret: number }} Biçimlenmiş metin ve imlecin yeni yeri.
 */
export function formatDateInput(text, caret = text.length) {
    const iso = text.trim().match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (iso) {
        const value = `${iso[3].padStart(2, '0')}.${iso[2].padStart(2, '0')}.${iso[1]}`;
        return { value, caret: value.length };
    }

    // Gün, ay ve yıl ayrıysa her bölüm kendi içinde düzenlenir; rakamlar bölümler arasında taşınmaz.
    const parts = text.match(/^(\d*)[./\-\s](\d*)[./\-\s](\d*)$/)?.slice(1);
    if (parts) {
        let sourceStart = 0;
        let targetStart = 0;
        let nextCaret = 0;
        const fitted = parts.map((part, index) => {
            const caretInPart = caret - sourceStart;
            const value = fitPart(part, PART_LENGTHS[index], caretInPart);
            if (caretInPart >= 0) nextCaret = targetStart + Math.min(caretInPart, value.length);
            sourceStart += part.length + 1;
            targetStart += value.length + 1;
            return value;
        });
        return { value: fitted.join('.'), caret: nextCaret };
    }

    const endsWithSeparator = /[./\-\s]$/.test(text);
    const digits = text.replace(/\D/g, '').slice(0, 8);
    const groups = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean);
    const isPartComplete = digits.length === 2 || digits.length === 4;
    const value = groups.join('.') + (isPartComplete && endsWithSeparator ? '.' : '');
    if (caret >= text.length) return { value, caret: value.length };

    const digitsBeforeCaret = text.slice(0, caret).replace(/\D/g, '').length;
    const separatorsBeforeCaret = digitsBeforeCaret > 4 ? 2 : digitsBeforeCaret > 2 ? 1 : 0;
    return { value, caret: Math.min(digitsBeforeCaret + separatorsBeforeCaret, value.length) };
}

/**
 * Tarih kutusunun metnini biçimlendirir ve imleci yazılan yerde tutar.
 * @param {HTMLInputElement} input Tarih kutusu.
 */
export function applyDateInputMask(input) {
    const { value, caret } = formatDateInput(input.value, input.selectionStart ?? input.value.length);
    if (input.value === value) return;
    input.value = value;
    // Odakta olmayan kutuda imleç ayarlamak bazı tarayıcılarda odağı çalar.
    if (input.ownerDocument.activeElement === input) input.setSelectionRange(caret, caret);
}
