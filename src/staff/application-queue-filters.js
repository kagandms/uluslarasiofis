import { attachReferenceFormatting } from '../shared/applicationReference.js';
import {
    compareAcademicTermsAsc,
    compareAcademicTermsDesc,
    deriveAcademicTermFromDate,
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

/** Staff window: the current term and three future terms; past terms appear only when they hold records. */
const STAFF_TERM_WINDOW = Object.freeze({ pastCount: 0, futureCount: 3 });

/**
 * Orders terms forward-looking: current and future terms chronologically, then past terms newest first.
 * Without a valid current term the order falls back to newest first.
 * @param {string[]} terms Valid term codes.
 * @param {Date|string} referenceDate Reference date.
 * @returns {string[]} Ordered copy.
 */
function orderTermsForStaff(terms, referenceDate) {
    const currentTerm = deriveAcademicTermFromDate(referenceDate);
    if (!currentTerm) return [...terms].sort(compareAcademicTermsDesc);
    const upcoming = terms.filter((term) => compareAcademicTermsAsc(term, currentTerm) >= 0).sort(compareAcademicTermsAsc);
    const past = terms.filter((term) => compareAcademicTermsAsc(term, currentTerm) < 0).sort(compareAcademicTermsDesc);
    return [...upcoming, ...past];
}

/**
 * Selectable terms for the staff pickers: the staff window plus terms with records, the active term, and extras.
 * @param {Date|string} referenceDate Reference date.
 * @param {Array<{academic_term: string, count: number}>} counts Valid term counts.
 * @param {unknown[]} [extraTerms] Terms that must stay selectable (active or current record term).
 * @param {{pastCount?: number, futureCount?: number}} [window] Window override.
 * @returns {string[]} Ordered unique terms.
 */
function listStaffTerms(referenceDate, counts, extraTerms = [], window = STAFF_TERM_WINDOW) {
    const used = counts.filter(({ count }) => count > 0).map(({ academic_term: term }) => term);
    const terms = listSelectableAcademicTerms(referenceDate, used, window);
    for (const term of extraTerms) {
        if (isValidAcademicTerm(term) && !terms.includes(term)) terms.push(term);
    }
    return orderTermsForStaff(terms, referenceDate);
}

/**
 * Builds the Dönem filter options: "Tüm dönemler" first, then the current and future terms chronologically, then any
 * past terms that hold records (newest first), each labelled with its count when it has records. The active filter
 * term is kept even when the counts no longer list it.
 * @param {unknown} termCounts Response `term_counts`.
 * @param {string} [activeTerm='all'] Current filter value.
 * @param {Date|string} [referenceDate=new Date()] Reference date for the selectable window.
 * @returns {Array<[string, string]>} [value, label] pairs.
 */
export function buildAcademicTermFilterOptions(termCounts, activeTerm = ACADEMIC_TERM_ALL, referenceDate = new Date()) {
    const counts = readAcademicTermCounts(termCounts);
    const countByTerm = new Map(counts.map(({ academic_term: term, count }) => [term, count]));
    const terms = listStaffTerms(referenceDate, counts, [activeTerm]);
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
    const referenceDate = options.referenceDate || new Date();
    // Editing keeps the default window so a record can still be corrected to a recent past term.
    const editTerms = orderTermsForStaff(listSelectableAcademicTerms(referenceDate, current ? [current] : []), referenceDate);
    for (const term of editTerms) {
        const option = createText(document, 'option', formatAcademicTermLabel(term, 'tr'));
        option.value = term;
        option.selected = term === current;
        select.append(option);
    }
    return select;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgIcon(document, className, size, children) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', className);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const [tag, attrs] of children) {
        const node = document.createElementNS(SVG_NS, tag);
        for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
        svg.append(node);
    }
    return svg;
}

/**
 * Compact Dönem popover picker shown above a queue table: one trigger pill (active term + count) that opens a
 * listbox with "Tüm dönemler" and every selectable term (newest first). Always renders, even without counts.
 * Outside-click / Escape listeners exist only while the menu is open, so queue re-renders never leak them.
 * @param {Document} document Owner document.
 * @param {{termCounts?: unknown, activeTerm?: string, referenceDate?: Date|string, onSelect: (term: string) => void}} options
 * @returns {HTMLDivElement} Picker wrapper (`.staff-term-picker`).
 */
export function createAcademicTermPicker(document, { termCounts, activeTerm = ACADEMIC_TERM_ALL, referenceDate = new Date(), onSelect }) {
    const counts = readAcademicTermCounts(termCounts);
    const hasCounts = counts.length > 0;
    const countByTerm = new Map(counts.map(({ academic_term: term, count }) => [term, count]));
    const total = counts.reduce((sum, entry) => sum + entry.count, 0);
    const active = isValidAcademicTerm(activeTerm) ? activeTerm : ACADEMIC_TERM_ALL;
    const terms = listStaffTerms(referenceDate, counts, [active]);
    const labelOf = (term) => (term === ACADEMIC_TERM_ALL ? ACADEMIC_TERM_ALL_LABEL : formatAcademicTermLabel(term, 'tr'));
    const activeCount = active === ACADEMIC_TERM_ALL ? total : (countByTerm.get(active) || 0);

    const wrapper = document.createElement('div');
    wrapper.className = 'staff-term-picker';

    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = active === ACADEMIC_TERM_ALL ? 'staff-term-picker-trigger' : 'staff-term-picker-trigger is-filtered';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.dataset.action = 'toggle-academic-term-menu';
    trigger.append(
        createSvgIcon(document, 'staff-term-picker-icon', 15, [
            ['rect', { x: '3', y: '4', width: '18', height: '18', rx: '2' }],
            ['path', { d: 'M16 2v4M8 2v4M3 10h18' }]
        ]),
        createText(document, 'span', 'Dönem'),
        createText(document, 'span', labelOf(active))
    );
    trigger.children[1].className = 'staff-term-picker-caption';
    trigger.children[2].className = 'staff-term-picker-value';
    if (hasCounts) {
        const badge = createText(document, 'span', String(activeCount));
        badge.className = 'staff-term-picker-badge';
        trigger.append(badge);
    }
    trigger.append(createSvgIcon(document, 'staff-term-picker-chevron', 14, [['path', { d: 'm6 9 6 6 6-6' }]]));

    const menu = document.createElement('div');
    menu.className = 'staff-term-picker-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', 'Akademik Dönem');
    menu.hidden = true;
    const header = createText(document, 'div', 'Akademik Dönem');
    header.className = 'staff-term-picker-header';
    menu.append(header);

    const entries = [[ACADEMIC_TERM_ALL, ACADEMIC_TERM_ALL_LABEL, total], ...terms.map((term) => [term, labelOf(term), countByTerm.get(term) || 0])];
    for (const [term, label, count] of entries) {
        const isActive = term === active;
        const option = document.createElement('button');
        option.type = 'button';
        option.className = isActive ? 'staff-term-picker-option is-active' : 'staff-term-picker-option';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', isActive ? 'true' : 'false');
        option.dataset.academicTerm = term;
        const check = createText(document, 'span', isActive ? '✓' : '');
        check.className = 'staff-term-picker-check';
        check.setAttribute('aria-hidden', 'true');
        const text = createText(document, 'span', label);
        text.className = 'staff-term-picker-option-label';
        option.append(check, text);
        if ((term === ACADEMIC_TERM_ALL && hasCounts) || count > 0) {
            const badge = createText(document, 'span', String(count));
            badge.className = 'staff-term-picker-badge';
            option.append(badge);
        }
        option.addEventListener('click', () => {
            setOpen(false);
            onSelect(term);
        });
        menu.append(option);
    }

    function onDocumentClick(event) {
        if (!wrapper.isConnected) { setOpen(false); return; }
        if (!wrapper.contains(event.target)) setOpen(false);
    }
    function onDocumentKeydown(event) {
        if (!wrapper.isConnected) { setOpen(false); return; }
        if (event.key === 'Escape') {
            setOpen(false);
            trigger.focus?.();
        }
    }
    function setOpen(open) {
        const isOpen = !menu.hidden;
        if (open === isOpen) return;
        menu.hidden = !open;
        trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
        wrapper.classList.toggle('is-open', open);
        if (open) {
            document.addEventListener('click', onDocumentClick);
            document.addEventListener('keydown', onDocumentKeydown);
        } else {
            document.removeEventListener('click', onDocumentClick);
            document.removeEventListener('keydown', onDocumentKeydown);
        }
    }
    trigger.addEventListener('click', () => setOpen(menu.hidden));

    wrapper.append(trigger, menu);
    return wrapper;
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
    attachReferenceFormatting(search);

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
        else if (options.query.academic_term) query.academic_term = options.query.academic_term;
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
