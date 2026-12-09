/** Reports whether this runtime has date data for the language. Browsers without Turkmen data silently fall
 * back to the device language (a Russian-language PC showed Turkmen pages with "9 дек. 2026 г.", 2026-12-09).
 * @param {string} locale Display language.
 * @returns {boolean} Whether Intl supports the language.
 */
export function hasIntlDateLocale(locale) {
    try {
        return Intl.DateTimeFormat.supportedLocalesOf([locale]).length > 0;
    } catch {
        return false;
    }
}

/** Formats persisted application instants in the office timezone, including SQLite UTC values.
 * Unsupported languages get a numeric "DD.MM.YYYY HH:mm" value instead of another language's month names.
 * @param {string|null|undefined} value Database timestamp.
 * @param {string} locale Display language.
 * @returns {string|null} Formatted timestamp, or null for unavailable dates.
 */
export function formatApplicationTimestamp(value, locale = 'tr-TR') {
    if (typeof value !== 'string' || !value) return null;
    // SQLite CURRENT_TIMESTAMP omits the UTC offset; never interpret it as device-local time.
    const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value)
        ? `${value.replace(' ', 'T')}Z` : value;
    const date = new Date(timestamp);
    if (!Number.isFinite(date.valueOf())) return null;
    if (!hasIntlDateLocale(locale)) {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
            day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
            hourCycle: 'h23', timeZone: 'Europe/Istanbul'
        }).formatToParts(date).map((part) => [part.type, part.value]));
        return `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}`;
    }
    return new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Istanbul'
    }).format(date);
}
