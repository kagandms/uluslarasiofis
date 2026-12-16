function createText(document, tagName, value) {
    const node = document.createElement(tagName);
    node.textContent = value;
    return node;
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
        if (preReviewSelect) query.pre_review = preReviewSelect.value;
        options.onSubmit(query);
    });
    const fields = [
        createField(document, 'physical-filter-search', 'Başvuru ara', search),
        createField(document, 'physical-filter-status', 'Durum', status)
    ];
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
