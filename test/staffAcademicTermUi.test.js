import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import { initializeStaffApplicationsManager } from '../src/staff/applicationsManager.js';
import { buildAcademicTermFilterOptions, createApplicationQueueFilters } from '../src/staff/application-queue-filters.js';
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
const pillLabels = (bar) => [...bar.querySelectorAll('button.staff-term-chip')].map((pill) => pill.textContent);
const termSelect = (root) => root.querySelector('.staff-applications-filters select[name="academic_term"]');
const findDetailItem = (root, label) => [...root.querySelectorAll('.staff-application-detail-item')]
    .find((item) => item.querySelector('dt')?.textContent === label);

test('createApplicationQueueFilters renders a Dönem select that defaults to all and submits the chosen term', () => {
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

test('online queue shows term pills, defaults to all, and filters by pill or dropdown', async (context) => {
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

    const bar = root.querySelector('.staff-term-summary-bar');
    assert.ok(bar);
    assert.deepEqual(pillLabels(bar), ['Tüm dönemler (49)', '2026-2027 Bahar (7)', '2026-2027 Güz (42)']);
    assert.equal(bar.querySelector('.is-active').dataset.academicTerm, 'all');
    assert.equal(Object.hasOwn(queries[0], 'academic_term'), false);
    assert.equal(termSelect(root).value, 'all');
    assert.equal(termSelect(root).querySelector('option[value="2026-2027-fall"]').textContent, '2026-2027 Güz (42)');

    root.querySelector('[data-academic-term="2026-2027-fall"]').click();
    await settle();
    assert.equal(queries.at(-1).academic_term, '2026-2027-fall');
    assert.equal(root.querySelector('.staff-term-summary-bar .is-active').dataset.academicTerm, '2026-2027-fall');
    assert.equal(termSelect(root).value, '2026-2027-fall');

    termSelect(root).value = '2026-2027-spring';
    termSelect(root).dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    await settle();
    assert.equal(queries.at(-1).academic_term, '2026-2027-spring');

    termSelect(root).value = 'all';
    root.querySelector('.staff-applications-filters').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assert.equal(Object.hasOwn(queries.at(-1), 'academic_term'), false);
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

test('physical queue renders the Dönem select and term pills, defaults to all, and submits the term', () => {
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

    const select = root.querySelector('select[name="academic_term"]');
    assert.equal(select.value, 'all');
    assert.equal(select.options[0].textContent, 'Tüm dönemler');
    const bar = root.querySelector('.staff-term-summary-bar');
    assert.deepEqual(pillLabels(bar), ['Tüm dönemler (49)', '2026-2027 Bahar (7)', '2026-2027 Güz (42)']);
    assert.equal(bar.querySelector('.is-active').dataset.academicTerm, 'all');

    root.querySelector('select[name="academic_term"]').value = '2026-2027-fall';
    root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(submitted.at(-1).academic_term, '2026-2027-fall');

    root.querySelector('[data-academic-term="2026-2027-spring"]').click();
    assert.equal(submitted.at(-1).academic_term, '2026-2027-spring');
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
