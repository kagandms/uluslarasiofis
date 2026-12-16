import {
    compareAcademicTermsDesc,
    formatAcademicTermLabel,
    isValidAcademicTerm,
    listSelectableAcademicTerms
} from '../shared/academicTerm.js';

function createText(document, tagName, value) {
    const node = document.createElement(tagName);
    node.textContent = value;
    return node;
}

/** Dönem filtresinde "tüm dönemler" seçeneğinin değeri ve etiketi. */
export const ACADEMIC_TERM_ALL = 'all';
const ACADEMIC_TERM_ALL_LABEL = 'Tüm dönemler';

/**
 * Valid term counts from a queue response, newest term first. Invalid entries are dropped.
 * @param {unknown} termCounts Response `term_counts` (may be absent).
 * @returns {Array<{academic_term: string, count: number}>} Counts sorted newest first.
 */
export function readAcademicTermCounts(termCounts) {
    if (!Array.isArray(termCounts)) return [];
    const counts = new Map();
    for (const entry of termCounts) {
        if (!isValidAcademicTerm(entry?.academic_term)) continue;
        counts.set(entry.academic_term, Math.max(0, Number(entry.count) || 0));
    }
    return [...counts]
        .sort(([left], [right]) => compareAcademicTermsDesc(left, right))
        .map(([academic_term, count]) => ({ academic_term, count }));
}

/**
 * Builds the Dönem filter options: "Tüm dönemler" first, then the selectable terms (newest first), each labelled with
 * its count when it has records. The active filter term is kept even when the counts no longer list it.
 * @param {unknown} termCounts Response `term_counts`.
 * @param {string} [activeTerm='all'] Current filter value.
 * @param {Date|string} [referenceDate=new Date()] Reference date for the selectable window.
 * @returns {Array<[string, string]>} [value, label] pairs.
 */
export function buildAcademicTermFilterOptions(termCounts, activeTerm = ACADEMIC_TERM_ALL, referenceDate = new Date()) {
    const counts = readAcademicTermCounts(termCounts);
    const countByTerm = new Map(counts.map(({ academic_term: term, count }) => [term, count]));
    const terms = listSelectableAcademicTerms(referenceDate, counts.map(({ academic_term: term }) => term));
    if (isValidAcademicTerm(activeTerm) && !terms.includes(activeTerm)) {
        terms.push(activeTerm);
        terms.sort(compareAcademicTermsDesc);
    }
    return [
        [ACADEMIC_TERM_ALL, ACADEMIC_TERM_ALL_LABEL],
        ...terms.map((term) => {
            const label = formatAcademicTermLabel(term, 'tr');
            const count = countByTerm.get(term) || 0;
            return [term, count > 0 ? `${label} (${count})` : label];
        })
    ];
}

/**
 * Single-select Dönem control for editing one record's term. A record without a valid term gets a disabled
 * placeholder, so a save can only send a real term.
 * @param {Document} document Owner document.
 * @param {unknown} currentTerm Record's current academic_term (may be null).
 * @param {{id?: string, className?: string, referenceDate?: Date|string}} [options] Id, class and reference date.
 * @returns {HTMLSelectElement} Select with name="academic_term".
 */
export function createAcademicTermEditSelect(document, currentTerm, options = {}) {
    const select = document.createElement('select');
    const current = isValidAcademicTerm(currentTerm) ? currentTerm : '';
    select.className = options.className || 'glass-input';
    select.name = 'academic_term';
    if (options.id) select.id = options.id;
    if (!current) {
        const placeholder = createText(document, 'option', 'Dönem seçin');
        placeholder.value = '';
        placeholder.disabled = true;
        placeholder.selected = true;
        select.append(placeholder);
    }
    for (const term of listSelectableAcademicTerms(options.referenceDate || new Date(), current ? [current] : [])) {
        const option = createText(document, 'option', formatAcademicTermLabel(term, 'tr'));
        option.value = term;
        option.selected = term === current;
        select.append(option);
    }
    return select;
}

function createField(document, className, labelText, input) {
    const field = document.createElement('div');
    field.className = className;
    const label = createText(document, 'label', labelText);
    label.htmlFor = input.id;
    field.append(label, input);
    return field;
}

/* Durum seçimindeki not filtrelerini API'nin status ve has_note alanlarına ayırır. */
export function splitNoteStatus(status) {
    if (status === 'noted') return { status: 'all', has_note: 'yes' };
    if (status === 'not_noted') return { status: 'all', has_note: 'no' };
    return { status, has_note: 'all' };
}

/** Ön Kontrol filtresi: Temiz / Uyarı / Riskli ayrımı; 'all' her kaydı getirir. */
export const PRE_REVIEW_FILTER_OPTIONS = Object.freeze([
    ['all', 'Tümü'],
    ['clean', 'Temiz'],
    ['warning', 'Uyarı'],
    ['high_risk', 'Riskli']
]);

/** Default search placeholder. Physical intakes have no phone numbers, so phone search is advertised only by the Online queue. */
export const DEFAULT_SEARCH_PLACEHOLDER = 'ITU takip kodu, öğrenci no, ad, soyad veya pasaport no';

/** Renders the common searchable, status-filtered, date-bounded staff queue form.
 * `preReviewOptions` (an optional [value, label] list, or any truthy value for the defaults) adds the
 * Ön Kontrol select and makes onSubmit include `pre_review`; omitted, the form is unchanged.
 * `termOptions` (an optional [value, label] list, e.g. from buildAcademicTermFilterOptions) adds a Dönem select
 * right after Durum and makes onSubmit include `academic_term` (default 'all'); omitted, the form is unchanged.
 * `searchPlaceholder` (optional) overrides the default search placeholder.
 */
export function createApplicationQueueFilters(document, options) {
    const form = document.createElement('form');
    form.className = 'staff-applications-filters';

    const search = document.createElement('input');
    search.className = 'glass-input';
    search.name = 'q';
    search.value = options.query.q || '';
    search.placeholder = options.searchPlaceholder || DEFAULT_SEARCH_PLACEHOLDER;
    search.maxLength = 120;
    search.id = `${options.idPrefix}-search`;

    const status = document.createElement('select');
    status.className = 'glass-input';
    status.name = 'status';
    status.id = `${options.idPrefix}-status`;
    for (const [value, label] of options.statusOptions) {
        const option = createText(document, 'option', label);
        option.value = value;
        option.selected = value === options.query.status;
        status.append(option);
    }

    const fromDate = document.createElement('input');
    fromDate.type = 'date';
    fromDate.className = 'glass-input';
    fromDate.name = 'from_date';
    fromDate.value = options.query.from_date || '';
    fromDate.id = `${options.idPrefix}-from-date`;

    const toDate = document.createElement('input');
    toDate.type = 'date';
    toDate.className = 'glass-input';
    toDate.name = 'to_date';
    toDate.value = options.query.to_date || '';
    toDate.id = `${options.idPrefix}-to-date`;

    let termSelect = null;
    if (Array.isArray(options.termOptions)) {
        termSelect = document.createElement('select');
        termSelect.className = 'glass-input';
        termSelect.name = 'academic_term';
        termSelect.id = `${options.idPrefix}-academic-term`;
        form.classList.add('has-academic-term-filter');
        for (const [value, label] of options.termOptions) {
            const option = createText(document, 'option', label);
            option.value = value;
            option.selected = value === (options.query.academic_term || ACADEMIC_TERM_ALL);
            termSelect.append(option);
        }
    }

    const preReviewOptionList = options.preReviewOptions
        ? (Array.isArray(options.preReviewOptions) ? options.preReviewOptions : PRE_REVIEW_FILTER_OPTIONS)
        : null;
    let preReviewSelect = null;
    if (preReviewOptionList) {
        preReviewSelect = document.createElement('select');
        preReviewSelect.className = 'glass-input';
        preReviewSelect.name = 'pre_review';
        preReviewSelect.id = `${options.idPrefix}-pre-review`;
        form.classList.add('has-pre-review-filter');
        for (const [value, label] of preReviewOptionList) {
            const option = createText(document, 'option', label);
            option.value = value;
            option.selected = value === (options.query.pre_review || 'all');
            preReviewSelect.append(option);
        }
    }

    const reminderWrap = document.createElement('div');
    reminderWrap.className = 'physical-filter-reminder';
    const reminderLabel = document.createElement('label');
    reminderLabel.className = 'staff-reminder-filter-chip';
    reminderLabel.htmlFor = `${options.idPrefix}-reminder`;
    const reminderCheckbox = document.createElement('input');
    reminderCheckbox.type = 'checkbox';
    reminderCheckbox.name = 'reminder';
    reminderCheckbox.value = 'due';
    reminderCheckbox.id = `${options.idPrefix}-reminder`;
    reminderCheckbox.checked = options.query.reminder === 'due';
    reminderLabel.append(reminderCheckbox, createText(document, 'span', 'Hatırlatması olanlar'));
    reminderWrap.append(reminderLabel);

    const submit = createText(document, 'button', 'Filtrele');
    submit.type = 'submit';
    submit.className = 'btn btn-primary';
    submit.disabled = Boolean(options.disabled);
    form.addEventListener('submit', event => {
        event.preventDefault();
        const query = {
            q: search.value,
            status: status.value,
            from_date: fromDate.value,
            to_date: toDate.value
        };
        if (reminderCheckbox.checked) query.reminder = 'due';
        if (termSelect) query.academic_term = termSelect.value;
        if (preReviewSelect) query.pre_review = preReviewSelect.value;
        options.onSubmit(query);
    });
    const fields = [
        createField(document, 'physical-filter-search', 'Başvuru ara', search),
        createField(document, 'physical-filter-status', 'Durum', status)
    ];
    if (termSelect) {
        fields.push(createField(document, 'physical-filter-academic-term', 'Dönem', termSelect));
    }
    if (preReviewSelect) {
        fields.push(createField(document, 'physical-filter-pre-review', 'Ön Kontrol', preReviewSelect));
    }
    fields.push(
        createField(document, 'physical-filter-start-date', 'Başlangıç tarihi', fromDate),
        createField(document, 'physical-filter-end-date', 'Bitiş tarihi', toDate)
    );
    form.append(...fields, submit, reminderWrap);
    return form;
}
