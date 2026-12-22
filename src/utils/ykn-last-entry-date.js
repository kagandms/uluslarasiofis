/**
 * @fileoverview Türkiye'ye son giriş tarihinin doğrulanması. Tarih resmî kayda gider;
 * tahmin edilmez, varsayılan üretilmez, yalnızca personelin yazdığı değer kabul edilir.
 */

/**
 * @param {string} text - Personelin GG.AA.YYYY biçiminde yazdığı tarih.
 * @param {Date} [now] - Bugünün tarihi.
 * @returns {{ iso: string, error: string }} Geçerliyse YYYY-AA-GG değeri, değilse kullanıcı mesajı.
 */
export function parseLastEntryDate(text, now = new Date()) {
    const value = typeof text === 'string' ? text.trim() : '';
    if (!value) return { iso: '', error: 'Türkiye’ye son giriş tarihini girin.' };

    const match = value.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
    const [day, month, year] = match ? match.slice(1).map(Number) : [];
    const date = match ? new Date(year, month - 1, day) : null;
    if (!date || year < 1920 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
        return { iso: '', error: 'Geçerli bir tarih girin (GG.AA.YYYY).' };
    }
    if (date.getTime() > now.getTime()) {
        return { iso: '', error: 'Son giriş tarihi bugünden ileri olamaz.' };
    }
    return { iso: `${match[3]}-${match[2]}-${match[1]}`, error: '' };
}
