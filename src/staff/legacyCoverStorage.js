const LEGACY_COVER_STORAGE_KEYS = Object.freeze(['ikamet-history', 'ikamet-history-trash', 'ikamet_draft']);

/**
 * Removes the student records that the retired cover screen kept in this browser.
 * A blocked or failing storage is ignored so it can never stop the staff page.
 * @param {Window} windowObject Window whose localStorage is cleaned.
 */
export function clearLegacyCoverStorage(windowObject) {
    try {
        for (const key of LEGACY_COVER_STORAGE_KEYS) windowObject.localStorage.removeItem(key);
    } catch {
        // Storage can be unavailable (for example blocked by browser settings).
    }
}
