import { PRE_REVIEW_DOCUMENT_LABELS } from './application-queue-table.js';
import { collectDocumentKindObservations } from './preReviewRunner.js';

/**
 * Document-kind measurement (plan 2026-12-08, section C.3).
 * Runs in the staff browser over the documents the office already stores, reads each file the same way Ön Kontrol
 * Stage 1 does (text layer only, no OCR, nothing saved) and keeps only counts per slot code. No document text,
 * student name or file leaves the browser; the report and its CSV contain numbers and document-type names only.
 */

export const MEASUREMENT_PAGE_SIZE = 50;
const MEASUREMENT_CONCURRENCY = 2;

/** A visa page uploaded into the passport slot is expected, so the rules engine does not treat it as a mismatch. */
function isExpectedKind(code, detectedKind) {
    return detectedKind === code || (code === 'passport' && detectedKind === 'visa');
}

/**
 * Creates an empty measurement report.
 * @returns {{ applications: number, skippedApplications: number, documents: number, byCode: object }}
 */
export function createMeasurementReport() {
    return { applications: 0, skippedApplications: 0, documents: 0, byCode: {} };
}

/**
 * Adds one application's observations to the report (pure; mutates and returns the report).
 * @param {ReturnType<typeof createMeasurementReport>} report Report to update.
 * @param {Array<{ code: string, hasText: boolean, detectedKind: string|null }>} observations Per-document results.
 * @returns {ReturnType<typeof createMeasurementReport>}
 */
export function addObservations(report, observations) {
    report.applications += 1;
    for (const observation of observations) {
        if (!observation?.code) continue;
        report.documents += 1;
        const entry = report.byCode[observation.code] ??= {
            total: 0, noText: 0, correct: 0, wrong: 0, unknown: 0, wrongAs: {}
        };
        entry.total += 1;
        if (!observation.hasText) entry.noText += 1;
        else if (!observation.detectedKind) entry.unknown += 1;
        else if (isExpectedKind(observation.code, observation.detectedKind)) entry.correct += 1;
        else {
            entry.wrong += 1;
            entry.wrongAs[observation.detectedKind] = (entry.wrongAs[observation.detectedKind] || 0) + 1;
        }
    }
    return report;
}

function percent(numerator, denominator) {
    return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
}

function labelFor(code) {
    return PRE_REVIEW_DOCUMENT_LABELS[code] || code;
}

/**
 * Turns the report into rows sorted by volume.
 * accuracy = correct / (correct + wrong): how often a confident answer is right (the "yanlış kutu" false-alarm side).
 * coverage = (correct + wrong) / documents with text: how often the detector dares to answer at all.
 * @returns {Array<object>}
 */
export function summarizeMeasurement(report) {
    return Object.entries(report.byCode)
        .map(([code, entry]) => {
            const withText = entry.total - entry.noText;
            const answered = entry.correct + entry.wrong;
            const topConfusion = Object.entries(entry.wrongAs).sort((a, b) => b[1] - a[1])[0] || null;
            return {
                code,
                label: labelFor(code),
                ...entry,
                accuracy: percent(entry.correct, answered),
                coverage: percent(answered, withText),
                topConfusion: topConfusion ? { code: topConfusion[0], label: labelFor(topConfusion[0]), count: topConfusion[1] } : null
            };
        })
        .sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, 'tr'));
}

/** Overall totals across every slot code. */
export function totalsOf(report) {
    const totals = { total: 0, noText: 0, correct: 0, wrong: 0, unknown: 0 };
    for (const entry of Object.values(report.byCode)) {
        for (const key of Object.keys(totals)) totals[key] += entry[key];
    }
    return {
        ...totals,
        accuracy: percent(totals.correct, totals.correct + totals.wrong),
        coverage: percent(totals.correct + totals.wrong, totals.total - totals.noText)
    };
}

function csvCell(value) {
    const text = value === null || value === undefined ? '' : String(value);
    return /[";\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Builds a counts-only CSV (semicolon separated for Turkish Excel).
 * @returns {string}
 */
export function formatMeasurementCsv(report) {
    const header = ['Evrak türü', 'Kod', 'Toplam', 'Metin okunamadı', 'Doğru', 'Yanlış', 'Emin değil',
        'Doğruluk %', 'Cevap verme %', 'En sık karıştığı tür', 'Karışma sayısı'];
    const rows = summarizeMeasurement(report).map((row) => [
        row.label, row.code, row.total, row.noText, row.correct, row.wrong, row.unknown,
        row.accuracy, row.coverage, row.topConfusion?.label ?? '', row.topConfusion?.count ?? ''
    ]);
    const totals = totalsOf(report);
    rows.push(['TOPLAM', '', totals.total, totals.noText, totals.correct, totals.wrong, totals.unknown,
        totals.accuracy, totals.coverage, '', '']);
    return `﻿${[header, ...rows].map((row) => row.map(csvCell).join(';')).join('\n')}\n`;
}

/**
 * Walks every non-draft online application page by page and measures its current documents.
 * Applications whose documents cannot be read (scan pending, file missing, unreadable PDF) are counted as skipped.
 *
 * @param {object} input
 * @param {{ queryApplications: Function, getApplication: Function, createArchiveManifest: Function, readArchiveFile: Function }} input.api
 * @param {object} input.pdfjsLib Configured PDF.js.
 * @param {string} [input.fromDate] Optional inclusive start date (YYYY-MM-DD).
 * @param {string} [input.toDate] Optional inclusive end date (YYYY-MM-DD).
 * @param {(report: object, progress: { done: number, total: number }) => void} [input.onProgress]
 * @param {() => boolean} [input.shouldStop] Returns true to stop after the applications in flight.
 * @param {Function} [input.collect] Observation collector (tests inject a fake).
 * @returns {Promise<{ report: object, stopped: boolean }>}
 */
export async function runDocumentKindMeasurement({
    api,
    pdfjsLib,
    fromDate = '',
    toDate = '',
    onProgress = () => {},
    shouldStop = () => false,
    collect = collectDocumentKindObservations
}) {
    const normalizedFrom = typeof fromDate === 'string' ? fromDate.trim() : '';
    const normalizedTo = typeof toDate === 'string' ? toDate.trim() : '';
    const report = createMeasurementReport();
    let done = 0;
    let total = 0;
    let page = 1;
    while (!shouldStop()) {
        const query = { status: 'all', page, page_size: MEASUREMENT_PAGE_SIZE };
        if (normalizedFrom) query.from_date = normalizedFrom;
        if (normalizedTo) query.to_date = normalizedTo;
        const result = await api.queryApplications(query);
        const items = Array.isArray(result?.items) ? result.items : [];
        const reportedTotal = result?.pagination?.total_items;
        if (typeof reportedTotal === 'number') total = reportedTotal;
        else total = Math.max(total, done + items.length);
        if (items.length === 0) break;
        let cursor = 0;
        const lane = async () => {
            while (cursor < items.length && !shouldStop()) {
                const item = items[cursor];
                cursor += 1;
                try {
                    const detail = await api.getApplication(item.id);
                    const observations = await collect({
                        application: detail.application, documents: detail.documents, api, pdfjsLib
                    });
                    addObservations(report, observations);
                } catch {
                    report.skippedApplications += 1;
                } finally {
                    done += 1;
                    onProgress(report, { done, total });
                }
            }
        };
        await Promise.all(Array.from({ length: MEASUREMENT_CONCURRENCY }, lane));
        if (items.length < MEASUREMENT_PAGE_SIZE) break;
        page += 1;
    }
    return { report, stopped: shouldStop() };
}

function cell(document, tag, text, className = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    element.textContent = text === null || text === undefined ? '—' : String(text);
    return element;
}

function renderReportTable(document, report) {
    const table = document.createElement('table');
    table.className = 'doc-kind-measurement-table';
    const head = document.createElement('tr');
    ['Evrak türü', 'Toplam', 'Metin yok', 'Doğru', 'Yanlış', 'Emin değil', 'Doğruluk', 'Cevap verme', 'En sık karıştığı']
        .forEach((title) => head.append(cell(document, 'th', title)));
    const thead = document.createElement('thead');
    thead.append(head);
    const tbody = document.createElement('tbody');
    const addRow = (row, label, isTotal = false) => {
        const tr = document.createElement('tr');
        if (isTotal) tr.className = 'doc-kind-measurement-total';
        tr.append(
            cell(document, 'td', label),
            cell(document, 'td', row.total),
            cell(document, 'td', row.noText),
            cell(document, 'td', row.correct),
            cell(document, 'td', row.wrong, row.wrong > 0 ? 'doc-kind-measurement-wrong' : ''),
            cell(document, 'td', row.unknown),
            cell(document, 'td', row.accuracy === null ? null : `%${row.accuracy}`),
            cell(document, 'td', row.coverage === null ? null : `%${row.coverage}`),
            cell(document, 'td', row.topConfusion ? `${row.topConfusion.label} (${row.topConfusion.count})` : (isTotal ? '' : null))
        );
        tbody.append(tr);
    };
    summarizeMeasurement(report).forEach((row) => addRow(row, row.label));
    addRow({ ...totalsOf(report), topConfusion: null }, 'TOPLAM', true);
    table.append(thead, tbody);
    return table;
}

/**
 * Mounts the "Evrak tanıma ölçümü" panel. The returned element is created once and keeps its own state, so the
 * caller can re-append it on every queue render without losing a running measurement.
 * @param {Document} document Staff document.
 * @param {{ api: object, loadPdfJs: () => Promise<object> }} deps
 * @returns {HTMLDetailsElement}
 */
export function createDocumentKindMeasurementPanel(document, { api, loadPdfJs }) {
    const panel = document.createElement('details');
    panel.className = 'doc-kind-measurement';
    const summary = document.createElement('summary');
    summary.textContent = 'Evrak tanıma ölçümü';
    const intro = cell(document, 'p',
        'Kayıtlı başvurulardaki belgeleri bu bilgisayarda okur ve otomatik evrak tanımanın hangi belge türünde ne kadar doğru çalıştığını sayar. '
        + 'Belge içeriği veya öğrenci bilgisi kaydedilmez ve hiçbir yere gönderilmez; sonuç yalnızca sayılardan oluşur. '
        + 'Yazı katmanı olmayan taranmış belgeler "Metin yok" sayılır (OCR kullanılmaz). '
        + 'Toplu belge bırakma (10 Ara sonrası) ile eski sıralı yükleme dönemini ayırmak için tarih aralığı seçebilirsiniz.',
        'doc-kind-measurement-intro');
    const filters = document.createElement('div');
    filters.className = 'doc-kind-measurement-filters';
    const makeDateField = (labelText, name) => {
        const field = document.createElement('label');
        field.className = 'doc-kind-measurement-date-field';
        const caption = cell(document, 'span', labelText);
        const input = document.createElement('input');
        input.type = 'date';
        input.name = name;
        field.append(caption, input);
        return { field, input };
    };
    const { field: fromField, input: fromInput } = makeDateField('Başlangıç tarihi', 'measurement_from_date');
    const { field: toField, input: toInput } = makeDateField('Bitiş tarihi', 'measurement_to_date');
    const clearDates = document.createElement('button');
    clearDates.type = 'button';
    clearDates.className = 'btn btn-secondary doc-kind-measurement-clear-dates';
    clearDates.textContent = 'Tarihi temizle';
    filters.append(fromField, toField, clearDates);
    const status = cell(document, 'p', '', 'doc-kind-measurement-status');
    status.setAttribute('role', 'status');
    status.textContent = '';
    const start = document.createElement('button');
    start.type = 'button';
    start.className = 'btn btn-secondary';
    start.textContent = 'Ölçümü başlat';
    const stop = document.createElement('button');
    stop.type = 'button';
    stop.className = 'btn btn-secondary';
    stop.textContent = 'Durdur';
    stop.hidden = true;
    const download = document.createElement('button');
    download.type = 'button';
    download.className = 'btn btn-secondary';
    download.textContent = 'Sonucu CSV indir';
    download.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'doc-kind-measurement-actions';
    actions.append(start, stop, download);
    const output = document.createElement('div');
    output.className = 'doc-kind-measurement-output';
    panel.append(summary, intro, filters, actions, status, output);

    let stopRequested = false;
    let lastReport = null;
    let lastRange = { fromDate: '', toDate: '' };
    let lastRender = 0;

    const formatRangeNote = ({ fromDate, toDate }) => {
        if (fromDate && toDate) return ` (${fromDate} – ${toDate})`;
        if (fromDate) return ` (${fromDate} ve sonrası)`;
        if (toDate) return ` (${toDate} ve öncesi)`;
        return '';
    };

    const show = (report, { done, total }, final = false) => {
        lastReport = report;
        status.textContent = `${final ? 'Tamamlandı' : 'Ölçülüyor'}${formatRangeNote(lastRange)}: ${done}${total ? ` / ${total}` : ''} başvuru · `
            + `${report.documents} belge · atlanan başvuru: ${report.skippedApplications}`;
        const now = Date.now();
        if (!final && now - lastRender < 1500) return;
        lastRender = now;
        output.replaceChildren(renderReportTable(document, report));
    };

    clearDates.addEventListener('click', () => {
        fromInput.value = '';
        toInput.value = '';
    });

    start.addEventListener('click', async () => {
        const fromDate = fromInput.value.trim();
        const toDate = toInput.value.trim();
        if (fromDate && toDate && fromDate > toDate) {
            status.textContent = 'Başlangıç tarihi bitiş tarihinden sonra olamaz.';
            return;
        }
        stopRequested = false;
        lastRange = { fromDate, toDate };
        start.disabled = true;
        fromInput.disabled = true;
        toInput.disabled = true;
        clearDates.disabled = true;
        stop.hidden = false;
        stop.disabled = false;
        download.hidden = true;
        output.replaceChildren();
        status.textContent = 'PDF okuyucu hazırlanıyor…';
        let pdfjsLib;
        try {
            pdfjsLib = await loadPdfJs();
        } catch {
            status.textContent = 'Ölçüm başlatılamadı: PDF okuyucu yüklenemedi.';
            start.disabled = false;
            fromInput.disabled = false;
            toInput.disabled = false;
            clearDates.disabled = false;
            stop.hidden = true;
            return;
        }
        let progress = { done: 0, total: 0 };
        try {
            const { report, stopped } = await runDocumentKindMeasurement({
                api,
                pdfjsLib,
                fromDate,
                toDate,
                shouldStop: () => stopRequested,
                onProgress: (report, next) => {
                    progress = next;
                    show(report, next);
                }
            });
            show(report, progress, true);
            if (stopped) status.textContent = `Durduruldu. ${status.textContent.replace(/^Tamamlandı/, '')}`;
            download.hidden = report.documents === 0;
        } catch {
            status.textContent = 'Ölçüm sırasında başvuru listesi okunamadı. Sayfayı yenileyip tekrar deneyin.';
        } finally {
            start.disabled = false;
            fromInput.disabled = false;
            toInput.disabled = false;
            clearDates.disabled = false;
            start.textContent = 'Yeniden ölç';
            stop.hidden = true;
        }
    });
    stop.addEventListener('click', () => {
        stopRequested = true;
        stop.disabled = true;
        status.textContent = 'Sürmekte olan başvurular bitince duracak…';
    });
    download.addEventListener('click', () => {
        if (!lastReport) return;
        const view = document.defaultView;
        const blob = new view.Blob([formatMeasurementCsv(lastReport)], { type: 'text/csv;charset=utf-8' });
        const url = view.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        const suffix = lastRange.fromDate || lastRange.toDate
            ? `${lastRange.fromDate || 'baslangic'}_${lastRange.toDate || 'bugun'}`
            : new Date().toISOString().slice(0, 10);
        link.download = `evrak-tanima-olcumu-${suffix}.csv`;
        document.body.append(link);
        link.click();
        link.remove();
        view.setTimeout(() => view.URL.revokeObjectURL(url), 1000);
    });
    return panel;
}
