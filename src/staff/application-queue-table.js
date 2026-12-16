import { formatApplicationTimestamp } from '../shared/application-timestamps.js';
import { createRecordNoteButton, loadTableRecordNotes } from './record-note.js';
import { formatDeadlineWithRemaining } from './yoksisExcelImport.js';
import { formatIstanbulDateTime } from './missingDocumentDialog.js';
import { formatAcademicTermLabel } from '../shared/academicTerm.js';
import { ACADEMIC_TERM_ALL, readAcademicTermCounts } from './application-queue-filters.js';

const HEADERS = ['Öğrenci No', 'Ad Soyad', 'Başvuru Türü', 'Durum', 'Gönderim Tarihi', 'Son Güncelleme', ''];
/* Sütun başlıklarına göre masaüstü genişlik ve kaydırma CSS sınıflarını eşler. */
const COLUMN_CLASS_BY_LABEL = Object.freeze({
    'Öğrenci No': 'staff-queue-col-nowrap',
    'Takip No': 'staff-queue-col-nowrap',
    'Sıra': 'staff-queue-col-nowrap',
    'Ad Soyad': 'staff-queue-col-name',
    'Durum': 'staff-queue-col-status',
    'Ofis Durumu': 'staff-queue-col-status',
    'Gönderim Tarihi': 'staff-queue-col-nowrap',
    'Son Güncelleme': 'staff-queue-col-nowrap',
    'Teslim Tarihi': 'staff-queue-col-nowrap'
});

function resolveColumnClass(label) {
    return COLUMN_CLASS_BY_LABEL[label] || '';
}

const PRE_REVIEW_LABELS = new Map([['clean', 'Temiz'], ['warning', 'Uyarı'], ['high_risk', 'Riskli']]);

/** Turkish document titles for Ön Kontrol document codes, shown in the queue reason card. */
export const PRE_REVIEW_DOCUMENT_LABELS = Object.freeze({
    residence_application_form: 'İkamet İzni Başvuru Formu',
    passport: 'Pasaport ve Vize',
    passport_identity: 'Pasaport ve Vize',
    student_certificate: 'Öğrenci Belgesi',
    health_insurance: 'Sağlık Sigortası',
    residence_permit_fee: 'Harç Makbuzu',
    photographs: 'Biyometrik Fotoğraf',
    uets: 'UETS Belgesi',
    address_rental_contract: 'Kira Sözleşmesi',
    address_residence_certificate: 'Yerleşim Yeri Belgesi',
    address_dormitory: 'Yurt Belgesi',
    address_hotel: 'Otel / Konaklama Belgesi',
    address_undertaking: 'Noter Onaylı Taahhütname',
    host_residence_certificate: 'Taahhüt Veren Yerleşim Yeri',
    host_population_record: 'Vukuatlı Nüfus Kayıt Örneği',
    home_utility_bill: 'Fatura',
    minor_consent: 'Muvafakatname',
    residence_card: 'İkamet Kartı',
    dormitory_tax_certificate: 'Yurt Vergi Levhası',
    dormitory_signature_circular: 'Yurt İmza Sirküleri',
    address_dask: 'DASK'
});

/**
 * Counts flags in a summary: a document result ({ flags }), an application summary ({ by_code }), a flag array, or a number.
 * @returns {number|null} Flag count, or null when the summary carries no count.
 */
export function countPreReviewFlags(summary) {
    if (typeof summary === 'number' && Number.isFinite(summary)) return summary;
    if (Array.isArray(summary)) return summary.length;
    if (Array.isArray(summary?.flags)) return summary.flags.length;
    if (summary?.by_code && typeof summary.by_code === 'object') {
        return Object.values(summary.by_code)
            .reduce((total, entry) => total + (Array.isArray(entry?.flags) ? entry.flags.length : 0), 0);
    }
    return null;
}

/**
 * Compact Ön Kontrol badge. Its text is only the label (Temiz / Uyarı / Riskli) plus a flag count when known;
 * the colour dot comes from CSS so the text stays exactly the label.
 * @param {Document} document Owner document. @param {'clean'|'warning'|'high_risk'} level Risk level.
 * @param {object|number|Array|null} [summary] Flags source for the count (see countPreReviewFlags).
 * @returns {HTMLSpanElement|null} Badge, or null for an unknown level.
 */
export function createPreReviewBadge(document, level, summary) {
    const label = PRE_REVIEW_LABELS.get(level);
    if (!label) return null;
    const badge = document.createElement('span');
    badge.className = `pre-review-badge pre-review-badge-${level}`;
    const count = level === 'clean' ? null : countPreReviewFlags(summary);
    badge.textContent = count ? `${label} (${count})` : label;
    return badge;
}

/**
 * Reason card for a warning/high_risk row: one block per document that has flags, each with its Turkish title,
 * an optional Önizle button and the flag messages (textContent only).
 * @param {Document} document Owner document. @param {{ id: string, pre_review_summary?: object }} item Queue row.
 * @param {{ onToggleReasonCard: Function, onPreviewDocument?: Function }} options Card callbacks.
 * @returns {HTMLDivElement} Reason card region.
 */
function createPreReviewReasonCard(document, item, options) {
    const card = document.createElement('div');
    card.className = 'staff-pre-review-popover';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Ön kontrol nedenleri');

    const head = document.createElement('div');
    head.className = 'staff-pre-review-popover-head';
    const title = document.createElement('strong');
    title.textContent = 'Ön Kontrol Nedenleri';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'staff-pre-review-popover-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Kapat');
    close.dataset.action = 'close-pre-review-card';
    close.addEventListener('click', () => options.onToggleReasonCard(item.id));
    head.append(title, close);
    card.append(head);

    let flaggedDocuments = 0;
    for (const [code, entry] of Object.entries(item.pre_review_summary?.by_code || {})) {
        if (!Array.isArray(entry?.flags) || entry.flags.length === 0) continue;
        flaggedDocuments += 1;
        const section = document.createElement('div');
        section.className = 'staff-pre-review-popover-item';

        const sectionHead = document.createElement('div');
        sectionHead.className = 'staff-pre-review-popover-item-head';
        const docName = document.createElement('span');
        docName.className = 'staff-pre-review-popover-doc';
        docName.textContent = PRE_REVIEW_DOCUMENT_LABELS[code] || code;
        sectionHead.append(docName);
        if (typeof options.onPreviewDocument === 'function') {
            const preview = document.createElement('button');
            preview.type = 'button';
            preview.className = 'btn btn-secondary staff-pre-review-popover-preview';
            preview.textContent = 'Önizle';
            preview.dataset.action = 'preview-flagged-document';
            preview.dataset.documentCode = code;
            preview.addEventListener('click', () => options.onPreviewDocument(item.id, code));
            sectionHead.append(preview);
        }
        section.append(sectionHead);

        const list = document.createElement('ul');
        list.className = 'staff-pre-review-popover-flags';
        for (const flag of entry.flags) {
            if (typeof flag?.message !== 'string') continue;
            const line = document.createElement('li');
            line.textContent = flag.message;
            list.append(line);
        }
        section.append(list);
        card.append(section);
    }

    if (flaggedDocuments === 0) {
        const empty = document.createElement('p');
        empty.className = 'staff-pre-review-popover-empty';
        empty.textContent = 'Ayrıntılı neden kaydı bulunamadı.';
        card.append(empty);
    }
    return card;
}

/**
 * Appends the Ön Kontrol badge after a status value when the row carries a pre-review level.
 * With options.onToggleReasonCard, a warning or high_risk badge becomes a button that opens the reason card
 * (rendered when options.isReasonCardOpen is true). Without options the output is the plain badge, as before.
 * @param {Document} document Owner document. @param {string|HTMLElement} statusValue Existing status cell content.
 * @param {{ id?: string, pre_review_level?: string, pre_review_summary?: object }|null|undefined} item Queue row.
 * @param {{ onToggleReasonCard?: Function, isReasonCardOpen?: boolean, onPreviewDocument?: Function }|null} [options]
 * @returns {string|HTMLElement} The unchanged value, or a wrapper holding it and the badge.
 */
export function createStatusWithPreReviewBadge(document, statusValue, item, options = null) {
    const badge = item ? createPreReviewBadge(document, item.pre_review_level, item.pre_review_summary) : null;
    if (!badge) return statusValue;
    const clickable = typeof options?.onToggleReasonCard === 'function'
        && (item.pre_review_level === 'warning' || item.pre_review_level === 'high_risk');
    const wrap = document.createElement('div');
    wrap.className = 'staff-pre-review-status-wrap';
    if (statusValue?.nodeType) {
        wrap.append(statusValue);
    } else {
        const statusEl = document.createElement('span');
        statusEl.textContent = statusValue || '—';
        wrap.append(statusEl);
    }
    if (clickable) {
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = `${badge.className} pre-review-badge-clickable`;
        toggle.textContent = badge.textContent;
        toggle.dataset.action = 'toggle-pre-review-card';
        toggle.setAttribute('aria-expanded', options.isReasonCardOpen ? 'true' : 'false');
        toggle.addEventListener('click', () => options.onToggleReasonCard(item.id));
        wrap.append(toggle);
        if (options.isReasonCardOpen) wrap.append(createPreReviewReasonCard(document, item, options));
    } else {
        wrap.append(badge);
    }
    return wrap;
}

/**
 * Compact, clickable Dönem summary above a queue table: "Tüm dönemler (total)" plus one pill per term with its count.
 * The active filter gets `is-active`; a click calls onSelect with the pill's term ('all' or a canonical code).
 * @param {Document} document Owner document.
 * @param {{termCounts: unknown, activeTerm?: string, onSelect: (term: string) => void}} options Counts, active filter, click handler.
 * @returns {HTMLDivElement} Summary bar.
 */
export function createAcademicTermSummaryBar(document, { termCounts, activeTerm = ACADEMIC_TERM_ALL, onSelect }) {
    const counts = readAcademicTermCounts(termCounts);
    const total = counts.reduce((sum, entry) => sum + entry.count, 0);
    const pills = [
        [ACADEMIC_TERM_ALL, `Tüm dönemler (${total})`],
        ...counts.map(({ academic_term: term, count }) => [term, `${formatAcademicTermLabel(term, 'tr')} (${count})`])
    ];
    const bar = document.createElement('div');
    bar.className = 'staff-term-summary-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Dönem özeti');
    for (const [term, label] of pills) {
        const pill = document.createElement('button');
        const isActive = term === activeTerm;
        pill.type = 'button';
        pill.className = isActive ? 'staff-term-chip is-active' : 'staff-term-chip';
        pill.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        pill.dataset.academicTerm = term;
        pill.textContent = label;
        pill.addEventListener('click', () => onSelect(term));
        bar.append(pill);
    }
    return bar;
}

/** Formats a queue timestamp. @param {string} value ISO timestamp. @returns {string} Turkish date or placeholder. */
export function formatQueueDate(value) {
    return formatApplicationTimestamp(value) || '—';
}

/**
 * Renders a status label with an optional Göç İdaresi missing-documents badge, deadline, and note.
 * @param {Document} document Owner document.
 * @param {string} statusLabel Human-readable status text.
 * @param {{ state?: string, deadline?: string|null, note?: string }|null|undefined} migrationOffice Overlay info.
 * @returns {string|HTMLElement} Plain label or wrapper element.
 */
export function createStatusWithMigrationBadge(document, statusLabel, migrationOffice) {
    if (!migrationOffice || migrationOffice.state !== 'missing_documents') {
        return statusLabel;
    }
    const wrap = document.createElement('div');
    wrap.className = 'staff-migration-status-wrap';

    const statusEl = document.createElement('span');
    statusEl.textContent = statusLabel;
    wrap.append(statusEl);

    const badge = document.createElement('span');
    badge.className = 'staff-migration-missing-badge';
    badge.textContent = 'Göç: Eksik evrak';
    wrap.append(badge);

    if (migrationOffice.deadline) {
        const deadlineText = formatDeadlineWithRemaining(migrationOffice.deadline) || migrationOffice.deadline;
        const deadlineEl = document.createElement('span');
        deadlineEl.className = 'staff-migration-missing-deadline';
        deadlineEl.textContent = `Son tarih: ${deadlineText}`;
        wrap.append(deadlineEl);
    }

    if (migrationOffice.note) {
        const noteEl = document.createElement('span');
        noteEl.className = 'staff-migration-missing-note';
        noteEl.textContent = migrationOffice.note;
        wrap.append(noteEl);
    }

    return wrap;
}

/**
 * Renders the student's name with an optional missing-document reminder or open-case badge,
 * plus a "Benzer eşleşme" badge for fuzzy (non-exact) search matches.
 * Returns the plain string when no reminder, open-case flag, or similar-match flag is present.
 * @param {Document} document Owner document.
 * @param {string} studentName Student full name.
 * @param {{ missingDocumentReminder?: { dueMark?: number, daysSince?: number, lastMessageAt?: string }|null, missingDocumentOpen?: boolean }|null|undefined} item Queue row.
 * @returns {string|HTMLSpanElement}
 */
export function createStudentNameWithMissingDocBadge(document, studentName, item) {
    const displayName = studentName || '—';
    const reminder = item?.missingDocumentReminder;
    const isOpen = item?.missingDocumentOpen === true;
    const isSimilar = item?.search_match_type === 'similar';
    if (!reminder && !isOpen && !isSimilar) {
        return displayName;
    }

    const wrap = document.createElement('span');
    wrap.className = 'staff-missing-doc-name-wrap';

    const nameEl = document.createElement('span');
    nameEl.className = 'staff-missing-doc-student-name';
    nameEl.textContent = displayName;
    wrap.append(nameEl);

    const badge = document.createElement('span');
    if (reminder && reminder.dueMark != null) {
        const labelText = `Hatırlat · ${reminder.dueMark}. gün`;
        const formattedLast = reminder.lastMessageAt ? formatIstanbulDateTime(reminder.lastMessageAt) : '';
        badge.className = 'staff-missing-doc-badge staff-missing-doc-badge--reminder';
        badge.dataset.missingDocBadge = 'reminder';
        badge.textContent = labelText;
        badge.title = formattedLast && formattedLast !== '—'
            ? `Son mesaj: ${formattedLast}`
            : 'Eksik evrak hatırlatması';
        badge.setAttribute(
            'aria-label',
            formattedLast && formattedLast !== '—'
                ? `${labelText} (Son mesaj: ${formattedLast})`
                : labelText
        );
    } else {
        badge.className = 'staff-missing-doc-badge staff-missing-doc-badge--open';
        badge.dataset.missingDocBadge = 'open';
        badge.textContent = 'Eksik evrak';
        badge.title = 'Eksik evrak açık';
        badge.setAttribute('aria-label', 'Eksik evrak açık');
    }
    if (reminder || isOpen) wrap.append(badge);
    if (isSimilar) {
        const similarBadge = document.createElement('span');
        similarBadge.className = 'staff-fuzzy-match-badge';
        similarBadge.dataset.matchBadge = 'similar';
        similarBadge.textContent = 'Benzer eşleşme';
        similarBadge.title = 'Arama metniyle tam eşleşmedi; ad benzerliğine göre listelendi.';
        wrap.append(similarBadge);
    }
    return wrap;
}

function resolveHeaders(options) {
    if (options.headers) return options.headers;
    return options.noteKind ? ['', ...HEADERS] : HEADERS;
}

function createRow(document, item, options, index, noteEntries) {
    const row = document.createElement('tr');
    const headers = resolveHeaders(options);
    const hasNotes = Boolean(options.noteKind);
    const columnOffset = (hasNotes ? 1 : 0) + (options.rowNumber ? 1 : 0);
    if (hasNotes) {
        const noteId = options.noteId ? options.noteId(item) : item.id;
        const studentName = options.noteStudentName
            ? options.noteStudentName(item)
            : [item.first_name, item.last_name].filter(Boolean).join(' ');
        const noteCell = document.createElement('td');
        noteCell.className = 'staff-record-note-cell';
        noteCell.dataset.label = 'Not';
        const { button, setNote } = createRecordNoteButton(document, {
            kind: options.noteKind,
            id: noteId,
            studentName,
            note: options.initialNotes?.get?.(noteId) ?? null,
            api: options.notesApi,
            onChange: options.onNoteChange
        });
        noteCell.append(button);
        row.append(noteCell);
        if (noteId) noteEntries.push({ id: noteId, setNote });
    }
    if (options.rowNumber) {
        const number = document.createElement('td');
        const numberLabel = headers[hasNotes ? 1 : 0];
        const numberClass = resolveColumnClass(numberLabel);
        number.textContent = options.rowNumber(item, index);
        number.dataset.label = numberLabel;
        if (numberClass) number.className = numberClass;
        row.append(number);
    }
    const values = options.values ? options.values(item) : [item.student_number || '—',
        createStudentNameWithMissingDocBadge(document, [item.first_name, item.last_name].filter(Boolean).join(' ') || '—', item),
        item.application_type === 'transition' ? 'Geçiş başvurusu' : item.application_type === 'renewal' ? 'Uzatma' : 'İlk başvuru',
        createStatusWithPreReviewBadge(document, options.statusLabel(item.status), item),
        formatQueueDate(item.submitted_at), formatQueueDate(item.updated_at)];
    values.forEach((value, valueIndex) => {
        const cell = document.createElement('td');
        const label = headers[valueIndex + columnOffset];
        const columnClass = resolveColumnClass(label);
        if (value?.nodeType) cell.append(value);
        else cell.textContent = value || '—';
        cell.dataset.label = label;
        if (columnClass) cell.className = columnClass;
        row.append(cell);
    });
    const actions = document.createElement('td');
    actions.className = 'staff-queue-actions-cell';
    actions.dataset.label = 'Detay';
    options.actions(item).forEach(action => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-outline staff-queue-action-btn';
        button.textContent = action.label;
        button.dataset.action = action.action;
        button.disabled = Boolean(action.isDisabled);
        if (action.ariaLabel) button.setAttribute('aria-label', action.ariaLabel);
        button.addEventListener('click', async (event) => {
            if (button.disabled) return;
            button.disabled = true;
            try {
                await action.run(event);
            } catch (error) {
                console.error('Queue action failed.', { errorName: error.name });
            } finally {
                button.disabled = Boolean(action.isDisabled);
            }
        });
        actions.append(button);
    });
    row.append(actions);
    return row;
}

/** Renders the common online/physical queue layout.
 * @param {Document} document Owner document. @param {object[]} items Queue rows.
 * @param {object} options Status label and row actions. @returns {HTMLTableElement} Queue table.
 */
export function createApplicationQueueTable(document, items, options) {
    const table = document.createElement('table');
    table.className = 'staff-applications-table';
    const headers = resolveHeaders(options);
    const hasNotes = Boolean(options.noteKind);
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    headers.forEach((label, index) => {
        const cell = document.createElement('th');
        cell.textContent = label;
        if (hasNotes && index === 0) {
            cell.className = 'staff-record-note-col';
            cell.setAttribute('aria-label', 'Not');
        } else if (index === headers.length - 1 && label === '') {
            cell.className = 'staff-queue-col-actions';
        } else {
            const columnClass = resolveColumnClass(label);
            if (columnClass) cell.className = columnClass;
        }
        headerRow.append(cell);
    });
    head.append(headerRow);
    const body = document.createElement('tbody');
    const noteEntries = [];
    items.forEach((item, index) => body.append(createRow(document, item, options, index, noteEntries)));
    table.append(head, body);
    if (hasNotes && !options.skipNoteLoad && noteEntries.length > 0) {
        void loadTableRecordNotes(document, options.noteKind, noteEntries, options.notesApi);
    }
    return table;
}
