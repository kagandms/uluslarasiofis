/** Yetkili ekranındaki son giriş tarihi adımının test karşılığı (yetkili/index.html ile aynı kimlikler). */
export const LAST_ENTRY_PANEL_HTML = `<div id="ykn-last-entry-panel" hidden>
    <input type="text" id="ykn-last-entry-date" />
    <button type="button" id="btn-ykn-last-entry-continue">Devam et</button>
    <p id="ykn-last-entry-error"></p>
</div>`;

/** Personelin tarihi yazıp "Devam et" düğmesine basmasını taklit eder. */
export function continueWithLastEntryDate(document, text = '01.12.2025') {
    document.getElementById('ykn-last-entry-date').value = text;
    document.getElementById('btn-ykn-last-entry-continue').click();
}
