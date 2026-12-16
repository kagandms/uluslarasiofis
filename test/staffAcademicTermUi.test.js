import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { buildAcademicTermFilterOptions, createAcademicTermPicker, createApplicationQueueFilters } from '../src/staff/application-queue-filters.js';
import { renderPhysicalIntakes } from '../src/staff/physical-intake-view.js';
import { createPhysicalIntakeClient } from '../src/staff/physical-intake-client.js';
import { initWorkspaceNavigation } from '../src/ui/workspaceNavigation.js';

// Synthetic fixtures only: no real students, references or codes.
const STAFF_HTML = readFileSync(new URL('../yetkili/index.html', import.meta.url), 'utf8');
const TERM_COUNTS = [
    { academic_term: '2026-2027-fall', count: 42 },
    { academic_term: '2026-2027-spring', count: 7 }
];
const QUEUE_ITEM = {
    id: 'app-001', student_number: 'STU-001', passport_number: 'P000000', first_name: 'Test', last_name: 'Öğrenci',
    application_type: 'renewal', status: 'under_review', submitted_at: '2026-09-29T10:00:00.000Z',
    updated_at: '2026-09-30T10:00:00.000Z'
};

function createStaffDom() {
    const dom = new JSDOM(STAFF_HTML, { url: 'https://portal.test/yetkili/' });
    return { dom, document: dom.window.document, root: dom.window.document.getElementById('staff-applications-manager') };
}

function installDocument(context, document) {
    const previousDocument = globalThis.document;
    globalThis.document = document;
    context.after(() => {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        document.defaultView.close();
    });
}

function createQueuePayload(items, totalItems = items.length) {
    return {
        items,
        pagination: { page: 1, page_size: 25, total_items: totalItems, total_pages: Math.max(1, Math.ceil(totalItems / 25)) }
    };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const termSelect = (root) => root.querySelector('.staff-applications-filters select[name="academic_term"]');
const findDetailItem = (root, label) => [...root.querySelectorAll('.staff-application-detail-item')]
    .find((item) => item.querySelector('dt')?.textContent === label);

const trigger = (root) => root.querySelector('.staff-term-picker-trigger');
const menu = (root) => root.querySelector('.staff-term-picker-menu');
const optionTerms = (root) => [...root.querySelectorAll('.staff-term-picker-option')].map((option) => option.dataset.academicTerm);
const optionByTerm = (root, term) => root.querySelector(`.staff-term-picker-option[data-academic-term="${term}"]`);

test('createAcademicTermPicker always renders, shows counts, and cleans up its document listeners', () => {
    const dom = new JSDOM('<main></main>');
    const { document } = dom.window;
    const picked = [];
    const referenceDate = new Date('2026-12-16T12:00:00Z');

    const empty = createAcademicTermPicker(document, { termCounts: [], referenceDate, onSelect: (term) => picked.push(term) });
    document.body.append(empty);
    assert.equal(empty.querySelector('.staff-term-picker-badge'), null);
    assert.equal(empty.querySelector('.staff-term-picker-value').textContent, 'Tüm dönemler');
    assert.ok(empty.querySelectorAll('.staff-term-picker-option').length > 1);
    empty.remove();

    const picker = createAcademicTermPicker(document, { termCounts: TERM_COUNTS, activeTerm: '2026-2027-fall', referenceDate, onSelect: (term) => picked.push(term) });
    document.body.append(picker);
    const button = picker.querySelector('.staff-term-picker-trigger');
    const listbox = picker.querySelector('.staff-term-picker-menu');
    assert.equal(button.getAttribute('aria-haspopup'), 'listbox');
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(button.dataset.action, 'toggle-academic-term-menu');
    assert.equal(button.querySelector('svg[aria-hidden="true"]').getAttribute('stroke'), 'currentColor');
    assert.ok(button.classList.contains('is-filtered'));
    assert.equal(button.querySelector('.staff-term-picker-value').textContent, '2026-2027 Güz');
    assert.equal(button.querySelector('.staff-term-picker-badge').textContent, '42');
    assert.equal(listbox.hidden, true);
    assert.equal(listbox.getAttribute('role'), 'listbox');
    assert.equal(picker.querySelector('.staff-term-picker-option.is-active').dataset.academicTerm, '2026-2027-fall');
    assert.equal(picker.querySelector('.staff-term-picker-option[data-academic-term="all"] .staff-term-picker-badge').textContent, '49');

    // Escape closes; the outside-click listener is gone afterwards (a later click must not throw or reopen).
    button.click();
    assert.equal(button.getAttribute('aria-expanded'), 'true');
    assert.equal(listbox.hidden, false);
    document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(button.getAttribute('aria-expanded'), 'false');
    assert.equal(listbox.hidden, true);

    button.click();
    document.body.click();
    assert.equal(listbox.hidden, true);

    // A disconnected picker closes itself on the next document event instead of lingering.
    button.click();
    picker.remove();
    document.body.click();
    assert.equal(listbox.hidden, true);

    const second = createAcademicTermPicker(document, { termCounts: TERM_COUNTS, referenceDate, onSelect: (term) => picked.push(term) });
    document.body.append(second);
    second.querySelector('.staff-term-picker-trigger').click();
    second.querySelector('[data-academic-term="2026-2027-spring"]').click();
    assert.deepEqual(picked, ['2026-2027-spring']);
    assert.equal(second.querySelector('.staff-term-picker-menu').hidden, true);
    dom.window.close();
});

test('createApplicationQueueFilters keeps the active term on submit without rendering a Dönem select', () => {
    const dom = new JSDOM('<main></main>');
    const document = dom.window.document;
    const submitted = [];
    const form = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '', academic_term: '2026-2027-fall' },
        statusOptions: [['all', 'Tüm durumlar']],
        idPrefix: 'test-term',
        onSubmit: (query) => submitted.push(query)
    });
    assert.equal(form.querySelector('select[name="academic_term"]'), null);
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(submitted.at(-1).academic_term, '2026-2027-fall');

    const withoutTerm = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '' },
        statusOptions: [['all', 'Tüm durumlar']],
        idPrefix: 'test-term-0',
        onSubmit: (query) => submitted.push(query)
    });
    withoutTerm.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(Object.hasOwn(submitted.at(-1), 'academic_term'), false);
    dom.window.close();
});

test('createApplicationQueueFilters still supports an optional termOptions select', () => {
    const dom = new JSDOM('<main></main>');
    const document = dom.window.document;
    const submitted = [];
    const options = buildAcademicTermFilterOptions(TERM_COUNTS, 'all', new Date('2026-12-16T12:00:00Z'));
    assert.deepEqual(options[0], ['all', 'Tüm dönemler']);
    assert.deepEqual(options.find(([value]) => value === '2026-2027-fall'), ['2026-2027-fall', '2026-2027 Güz (42)']);
    assert.deepEqual(options.find(([value]) => value === '2026-2027-spring'), ['2026-2027-spring', '2026-2027 Bahar (7)']);

    const form = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '' },
        statusOptions: [['all', 'Tüm durumlar']],
        termOptions: options,
        idPrefix: 'test-term',
        onSubmit: (query) => submitted.push(query)
    });
    const select = form.querySelector('select[name="academic_term"]');
    assert.equal(select.id, 'test-term-academic-term');
    assert.equal(form.querySelector('label[for="test-term-academic-term"]').textContent, 'Dönem');
    assert.equal(select.value, 'all');
    assert.equal(select.options[0].textContent, 'Tüm dönemler');

    select.value = '2026-2027-fall';
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(submitted.at(-1).academic_term, '2026-2027-fall');

    const selectedFromQuery = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '', academic_term: '2026-2027-spring' },
        statusOptions: [['all', 'Tüm durumlar']],
        termOptions: options,
        idPrefix: 'test-term-2',
        onSubmit: () => {}
    });
    assert.equal(selectedFromQuery.querySelector('select[name="academic_term"]').value, '2026-2027-spring');

    const withoutTerms = createApplicationQueueFilters(document, {
        query: { q: '', status: 'all', from_date: '', to_date: '' },
        statusOptions: [['all', 'Tüm durumlar']],
        idPrefix: 'test-term-3',
        onSubmit: (query) => submitted.push(query)
    });
    assert.equal(withoutTerms.querySelector('select[name="academic_term"]'), null);
    withoutTerms.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(Object.hasOwn(submitted.at(-1), 'academic_term'), false);
    dom.window.close();
});

test('online queue shows the Dönem picker, filters through it, keeps the term on Filtrele, and has no measurement panel', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const queries = [];
    const api = {
        async queryApplications(query) {
            queries.push(query);
            return { ...createQueuePayload([QUEUE_ITEM]), term_counts: TERM_COUNTS };
        },
        async readApplicationDetail() { return { application: QUEUE_ITEM, documents: [] }; }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await settle();

    assert.equal(root.querySelectorAll('.staff-term-picker').length, 1);
    assert.equal(root.querySelector('.staff-term-summary-bar'), null);
    assert.equal(termSelect(root), null);
    assert.equal(root.querySelector('.doc-kind-measurement'), null);
    assert.equal(trigger(root).getAttribute('aria-expanded'), 'false');
    assert.equal(menu(root).hidden, true);
    assert.equal(trigger(root).querySelector('.staff-term-picker-value').textContent, 'Tüm dönemler');
    assert.equal(trigger(root).querySelector('.staff-term-picker-badge').textContent, '49');
    assert.equal(trigger(root).classList.contains('is-filtered'), false);
    assert.equal(Object.hasOwn(queries[0], 'academic_term'), false);
    assert.ok(optionTerms(root).includes('2026-2027-spring'));

    trigger(root).click();
    assert.equal(trigger(root).getAttribute('aria-expanded'), 'true');
    assert.equal(menu(root).hidden, false);
    optionByTerm(root, '2026-2027-fall').click();
    await settle();
    assert.equal(queries.at(-1).academic_term, '2026-2027-fall');
    assert.equal(trigger(root).querySelector('.staff-term-picker-value').textContent, '2026-2027 Güz');
    assert.equal(trigger(root).querySelector('.staff-term-picker-badge').textContent, '42');
    assert.ok(trigger(root).classList.contains('is-filtered'));
    assert.equal(trigger(root).getAttribute('aria-expanded'), 'false');
    assert.equal(menu(root).hidden, true);
    assert.equal(optionByTerm(root, '2026-2027-fall').classList.contains('is-active'), true);

    // The top filter bar keeps the chosen term when it is submitted or when Durum changes.
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(queries.at(-1).academic_term, '2026-2027-fall');
    const status = root.querySelector('.staff-applications-filters select[name="status"]');
    status.value = 'under_review';
    status.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await settle();
    assert.equal(queries.at(-1).academic_term, '2026-2027-fall');
    assert.equal(queries.at(-1).status, 'under_review');

    // Escape and an outside click close the open menu.
    trigger(root).click();
    assert.equal(menu(root).hidden, false);
    document.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(menu(root).hidden, true);
    trigger(root).click();
    document.body.click();
    assert.equal(menu(root).hidden, true);

    // Choosing "Tüm dönemler" clears the filter again.
    trigger(root).click();
    optionByTerm(root, 'all').click();
    await settle();
    assert.equal(Object.hasOwn(queries.at(-1), 'academic_term'), false);
    assert.equal(trigger(root).classList.contains('is-filtered'), false);
});

test('online detail shows the formatted Dönem and saves an edited term through the PATCH', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const updates = [];
    const savedApplication = { ...QUEUE_ITEM, academic_term: '2026-2027-fall', lock_version: 3 };
    const api = {
        async queryApplications() { return { ...createQueuePayload([QUEUE_ITEM]), term_counts: TERM_COUNTS }; },
        async readApplicationDetail() { return { application: savedApplication, documents: [] }; },
        async updateApplicationFields(applicationId, lockVersion, fields) {
            updates.push([applicationId, lockVersion, fields]);
            return { application: { ...savedApplication, academic_term: fields.academic_term, lock_version: lockVersion + 1 } };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await settle();
    root.querySelector('[data-action="open-detail"]').click();
    await settle();

    assert.ok(findDetailItem(root, 'Dönem'));
    // Guardrail: the Dönem form must not share the text field editor's selector (it would hijack `.staff-detail-edit-form` queries).
    assert.equal(root.querySelector('.staff-detail-edit-form'), null);
    const select = root.querySelector('.staff-academic-term-form select[name="academic_term"]');
    assert.equal(select.value, '2026-2027-fall');
    assert.equal(select.options[select.selectedIndex].textContent, '2026-2027 Güz');
    assert.equal(root.querySelector('[data-action="save-academic-term"]').disabled, true);

    select.value = '2026-2027-spring';
    select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(root.querySelector('[data-action="save-academic-term"]').disabled, false);
    root.querySelector('.staff-academic-term-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    assert.deepEqual(updates, [['app-001', 3, { academic_term: '2026-2027-spring' }]]);
    assert.equal(root.querySelector('.staff-academic-term-form select[name="academic_term"]').value, '2026-2027-spring');
    assert.equal(root.querySelector('.staff-field-edit-notice')?.textContent, 'Dönem kaydedildi');
});

test('a term save that hits a lock conflict reloads the detail, keeps the chosen term, and retries with the new lock', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const updates = [];
    let detailReads = 0;
    const api = {
        async queryApplications() { return { ...createQueuePayload([QUEUE_ITEM]), term_counts: TERM_COUNTS }; },
        async readApplicationDetail() {
            detailReads += 1;
            return { application: { ...QUEUE_ITEM, academic_term: '2026-2027-fall', lock_version: detailReads === 1 ? 3 : 4 }, documents: [] };
        },
        async updateApplicationFields(applicationId, lockVersion, fields) {
            updates.push([applicationId, lockVersion, fields]);
            if (updates.length === 1) {
                throw Object.assign(new Error('Staff request failed.'), { status: 409, code: 'APPLICATION_UPDATE_CONFLICT' });
            }
            return { application: { ...QUEUE_ITEM, academic_term: fields.academic_term, lock_version: lockVersion + 1 } };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await settle();
    root.querySelector('[data-action="open-detail"]').click();
    await settle();

    const select = root.querySelector('.staff-academic-term-form select[name="academic_term"]');
    select.value = '2026-2027-spring';
    select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    root.querySelector('.staff-academic-term-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await settle();

    assert.equal(detailReads, 2);
    assert.equal(root.querySelector('.staff-academic-term-form select[name="academic_term"]').value, '2026-2027-spring');
    assert.match(root.querySelector('#staff-academic-term-error')?.textContent || '', /başka bir işlem tarafından güncellendi/);

    root.querySelector('.staff-academic-term-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.deepEqual(updates, [
        ['app-001', 3, { academic_term: '2026-2027-spring' }],
        ['app-001', 4, { academic_term: '2026-2027-spring' }]
    ]);
});

test('a read-only online detail shows the formatted Dönem without an edit select', async (context) => {
    const { document, root } = createStaffDom();
    installDocument(context, document);
    const api = {
        async queryApplications() { return { ...createQueuePayload([QUEUE_ITEM]), term_counts: TERM_COUNTS }; },
        async readApplicationDetail() {
            return { application: { ...QUEUE_ITEM, status: 'completed', academic_term: '2026-2027-spring' }, documents: [] };
        }
    };
    initWorkspaceNavigation();
    initializeStaffApplicationsManager(root, api);
    document.querySelector('.home-actions [data-workspace-view="applications"]').click();
    await settle();
    root.querySelector('[data-action="open-detail"]').click();
    await settle();

    assert.equal(findDetailItem(root, 'Dönem')?.querySelector('dd')?.textContent, '2026-2027 Bahar');
    assert.equal(root.querySelector('.staff-academic-term-form'), null);
});

test('physical queue renders the Dönem popover picker, defaults to all, and submits the term', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const submitted = [];
    const result = {
        items: [{ id: 'physical-1', first_name: 'Test', last_name: 'Öğrenci', passport_number: 'P000000', status: 'under_review', academic_term: '2026-2027-fall' }],
        pagination: { page: 1, page_size: 25, total_pages: 1, total_items: 1 }
    };
    const state = {
        view: 'queue',
        loading: false,
        error: false,
        query: { q: '', status: 'all', from_date: '', to_date: '', academic_term: 'all', page: 1, page_size: 25 },
        termCounts: TERM_COUNTS,
        result,
        recordNotes: new Map(),
        recordNotesResult: result
    };
    renderPhysicalIntakes(root, state, {
        newReceipt() {},
        open() {},
        back() {},
        page() {},
        retry() {},
        queryChange() {},
        search: (query) => submitted.push(query)
    });

    assert.equal(root.querySelector('select[name="academic_term"]'), null);
    assert.equal(root.querySelector('.staff-term-summary-bar'), null);
    assert.equal(root.querySelectorAll('.staff-term-picker').length, 1);
    assert.equal(trigger(root).querySelector('.staff-term-picker-value').textContent, 'Tüm dönemler');
    assert.equal(trigger(root).querySelector('.staff-term-picker-badge').textContent, '49');
    assert.equal(menu(root).hidden, true);

    trigger(root).click();
    assert.equal(menu(root).hidden, false);
    optionByTerm(root, '2026-2027-spring').click();
    assert.equal(submitted.at(-1).academic_term, '2026-2027-spring');
    assert.equal(menu(root).hidden, true);

    // Submitting the filter bar keeps the active term.
    state.query.academic_term = '2026-2027-fall';
    renderPhysicalIntakes(root, state, {
        newReceipt() {}, open() {}, back() {}, page() {}, retry() {}, queryChange() {},
        search: (query) => submitted.push(query)
    });
    assert.ok(trigger(root).classList.contains('is-filtered'));
    root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(submitted.at(-1).academic_term, '2026-2027-fall');
    dom.window.close();
});

test('physical list requests send academic_term only when it narrows the list', async (context) => {
    const bodies = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (_url, options) => {
        bodies.push(JSON.parse(options.body));
        return new Response(JSON.stringify({ items: [], term_counts: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    };
    context.after(() => { globalThis.fetch = previousFetch; });

    const client = createPhysicalIntakeClient();
    await client.query({ q: '', status: 'all', academic_term: 'all', page: 1 });
    await client.query({ q: '', status: 'all', academic_term: '2026-2027-fall', page: 1 });
    assert.deepEqual(bodies, [
        { q: '', status: 'all', page: 1 },
        { q: '', status: 'all', academic_term: '2026-2027-fall', page: 1 }
    ]);
});

// Forward-looking staff window on 2026-12-16: the current term plus three future terms; past terms only when they hold records.
const FORWARD_WINDOW_REFERENCE = new Date('2026-12-16T12:00:00Z');
const FORWARD_WINDOW_VALUES = ['all', '2026-2027-fall', '2026-2027-spring', '2027-2028-fall', '2027-2028-spring'];

test('staff term pickers hide empty past terms on 2026-12-16 and list the current and three future terms in order', () => {
    for (const termCounts of [[], [{ academic_term: '2025-2026-fall', count: 0 }]]) {
        const options = buildAcademicTermFilterOptions(termCounts, 'all', FORWARD_WINDOW_REFERENCE);
        assert.deepEqual(options.map(([value]) => value), FORWARD_WINDOW_VALUES);
        assert.deepEqual(options.slice(1).map(([, label]) => label), [
            '2026-2027 Güz',
            '2026-2027 Bahar',
            '2027-2028 Güz',
            '2027-2028 Bahar'
        ]);

        const dom = new JSDOM('<main></main>');
        const picker = createAcademicTermPicker(dom.window.document, {
            termCounts,
            referenceDate: FORWARD_WINDOW_REFERENCE,
            onSelect: () => {}
        });
        dom.window.document.querySelector('main').append(picker);
        assert.deepEqual(optionTerms(picker), FORWARD_WINDOW_VALUES);
        assert.equal(picker.querySelector('[data-academic-term="2025-2026-fall"]'), null);
        assert.equal(picker.querySelector('[data-academic-term="2025-2026-spring"]'), null);
        dom.window.close();
    }
});

test('a past term that holds records stays selectable after the upcoming terms on 2026-12-16', () => {
    const termCounts = [{ academic_term: '2025-2026-spring', count: 3 }];
    const options = buildAcademicTermFilterOptions(termCounts, 'all', FORWARD_WINDOW_REFERENCE);
    assert.deepEqual(options.map(([value]) => value), [...FORWARD_WINDOW_VALUES, '2025-2026-spring']);
    assert.deepEqual(options.at(-1), ['2025-2026-spring', '2025-2026 Bahar (3)']);

    const dom = new JSDOM('<main></main>');
    const picker = createAcademicTermPicker(dom.window.document, {
        termCounts,
        referenceDate: FORWARD_WINDOW_REFERENCE,
        onSelect: () => {}
    });
    dom.window.document.querySelector('main').append(picker);
    assert.deepEqual(optionTerms(picker), [...FORWARD_WINDOW_VALUES, '2025-2026-spring']);
    assert.equal(picker.querySelector('[data-academic-term="2025-2026-spring"] .staff-term-picker-badge').textContent, '3');
    dom.window.close();
});

test('physical queue wraps its table in .staff-applications-table-wrap', () => {
    const dom = new JSDOM('<main></main>');
    const root = dom.window.document.querySelector('main');
    const result = {
        items: [{ id: 'physical-wrap-1', first_name: 'Test', last_name: 'Öğrenci', passport_number: 'P000002', status: 'under_review', academic_term: '2026-2027-fall' }],
        pagination: { page: 1, page_size: 25, total_pages: 1, total_items: 1 }
    };
    const state = {
        view: 'queue',
        loading: false,
        error: false,
        query: { q: '', status: 'all', from_date: '', to_date: '', academic_term: 'all', page: 1, page_size: 25 },
        termCounts: TERM_COUNTS,
        result,
        recordNotes: new Map(),
        recordNotesResult: result
    };
    renderPhysicalIntakes(root, state, {
        newReceipt() {}, open() {}, back() {}, page() {}, retry() {}, queryChange() {}, search() {}
    });

    const wrap = root.querySelector('.staff-applications-table-wrap');
    assert.ok(wrap, 'table wrapper is rendered');
    assert.equal(wrap.firstElementChild?.tagName, 'TABLE');
    assert.equal(root.querySelectorAll('table').length, 1);
    assert.equal(root.querySelector('table').parentElement, wrap);
    assert.equal(wrap.querySelectorAll('tbody tr').length, 1);
    dom.window.close();
});
