import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { initializeApplicationTracking } from '../src/public/applicationTracking.js';
import { PUBLIC_MESSAGES, SUPPORTED_LOCALES } from '../src/public/i18n/messages.js';
import { readUpdateReasonCode, UPDATE_REASON_CODES } from '../src/server/domain/applicationUpdateReason.js';
import { createApplicationRepository } from '../src/server/repositories/d1/applicationRepository.js';
import { readApplicationUpdateReasons } from '../src/server/repositories/d1/applicationUpdateReasonReader.js';
import { PREVIEW_LIFETIME_MS } from '../src/staff/applicationsManager.js';
import { formatUpdateWithReason } from '../src/staff/update-reason.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';
import { TestD1Database } from './helpers/d1-test-binding.js';

const UPDATED_AT = '2026-12-23T06:08:20.400Z';

async function createDatabase() {
    const database = new TestD1Database();
    applyAllMigrations(database);
    await database.prepare("INSERT INTO students (id, student_number, normalized_student_number) VALUES ('s1','90000001','90000001')").run();
    await database.prepare(`INSERT INTO applications (id, student_id, application_type, status, submitted_at, updated_at)
        VALUES ('a1','s1','renewal','sent_to_migration','2026-12-22T13:32:00.000Z',?)`).bind(UPDATED_AT).run();
    return database;
}

const addEvent = (database, id, type, createdAt, metadata = {}, applicationId = 'a1') => database.prepare(`
    INSERT INTO audit_events (id, event_type, actor_type, application_id, request_id, safe_metadata_json, created_at)
    VALUES (?, ?, 'system', ?, 'r', ?, ?)`).bind(id, type, applicationId, JSON.stringify(metadata), createdAt).run();

const readReason = async (database, updatedAt = UPDATED_AT) => (await readApplicationUpdateReasons(database,
    [{ id: 'a1', status: 'sent_to_migration', updated_at: updatedAt }])).get('a1');

test('the reason comes from the event written with the last update, in both stored time formats', async () => {
    const database = await createDatabase();
    await addEvent(database, 'e1', 'application.submitted', '2026-12-22T13:32:00.000Z');
    await addEvent(database, 'e2', 'staff.document_approved', '2026-12-23T06:08:14.000Z');
    await addEvent(database, 'e3', 'staff.application_status_changed', '2026-12-23 06:08:20', { applicationStatus: 'sent_to_migration' });
    await addEvent(database, 'e4', 'staff.document_downloaded', UPDATED_AT);
    assert.equal(await readReason(database), 'sent_to_migration');
    assert.equal(await readReason(database, '2026-12-22 13:32:00'), 'submitted');
});

test('the match also works across midnight', async () => {
    const database = await createDatabase();
    await addEvent(database, 'e1', 'student.document_resubmitted', '2026-12-24 00:00:01');
    assert.equal(await readReason(database, '2026-12-23T23:59:59.900Z'), 'document_uploaded');
});

test('no reason is guessed when only a later or unrelated event exists', async () => {
    const database = await createDatabase();
    await addEvent(database, 'e1', 'staff.document_approved', '2026-12-23T06:20:00.000Z');
    await addEvent(database, 'e2', 'staff.document_downloaded', UPDATED_AT);
    assert.equal(await readReason(database), undefined);
});

test('an application untouched since submission needs no query', async () => {
    const forbidden = { prepare() { throw new Error('No query expected.'); } };
    const rows = [{ id: 'a1', status: 'under_review', submitted_at: UPDATED_AT, updated_at: UPDATED_AT }, { id: 'a2', status: 'draft', updated_at: UPDATED_AT }];
    assert.deepEqual([...await readApplicationUpdateReasons(forbidden, rows)], [['a1', 'submitted']]);
});

test('the lookup uses the application and date index', async () => {
    const database = await createDatabase();
    let text = '';
    const spy = { prepare(sql) { text = sql; return database.prepare(sql); } };
    await readReason(spy);
    const plan = await database.prepare(`EXPLAIN QUERY PLAN ${text}`).bind('[]').all();
    assert.match(plan.results.map((row) => row.detail).join('\n'), /idx_audit_events_application_created \(application_id=\? AND created_at>\? AND created_at<\?\)/);
});

test('staff list rows and the detail read carry the reason', async () => {
    const database = await createDatabase();
    await addEvent(database, 'e1', 'staff.yoksis_sync_applied', UPDATED_AT, { targetState: 'missing_documents' });
    const repository = createApplicationRepository(database);
    const { items } = await repository.queryStaffApplications({ statuses: null, pageSize: 20, offset: 0 });
    assert.equal(items[0].update_reason, 'migration_missing_documents');
    assert.equal(await repository.readUpdateReason(items[0]), 'migration_missing_documents');
});

test('every reason has a staff label and a student label in all languages', () => {
    for (const code of UPDATE_REASON_CODES) {
        assert.match(formatUpdateWithReason({ updated_at: UPDATED_AT, update_reason: code }), / \(.+\)$/, code);
        for (const locale of SUPPORTED_LOCALES) {
            assert.ok(PUBLIC_MESSAGES[locale][`trackingUpdateReason_${code}`], `${locale} ${code}`);
        }
    }
    assert.equal(readUpdateReasonCode({ event_type: 'staff.document_downloaded' }), null);
    assert.doesNotMatch(formatUpdateWithReason({ updated_at: UPDATED_AT, update_reason: null }), /\(/);
    assert.equal(formatUpdateWithReason({}), '—');
});

test('the student sees the ITU code and the reason beside the update time', async () => {
    const dom = new JSDOM('<!doctype html><html lang="tr"><body><div id="root"></div></body></html>',
        { url: 'https://portal.test/basvurum/?view=current' });
    const root = dom.window.document.getElementById('root');
    await initializeApplicationTracking(root, { async readCurrentApplicationTracking() {
        return { application: { status: 'sent_to_migration', application_type: 'renewal', student_number: '90000001',
            reference_number: 'ITU-7K9M-4X2P', updated_at: UPDATED_AT, update_reason: 'sent_to_migration' }, documents: [] };
    } });
    const rows = Object.fromEntries([...root.querySelectorAll('.tracking-details dt')]
        .map((term) => [term.textContent, term.nextElementSibling.textContent]));
    assert.equal(rows['Başvuru takip kodu'], 'ITU-7K9M-4X2P');
    assert.equal(rows['Son güncelleme'], '23 Ara 2026 09:08 (dosyanız Göç İdaresine gönderildi)');
    dom.window.close();
});

test('a document checked by the office is never described to the student as an approval', () => {
    const approvalWord = /onayla|approv|одобр|tassyk|موافق/iu;
    for (const locale of SUPPORTED_LOCALES) {
        const messages = PUBLIC_MESSAGES[locale];
        for (const key of ['trackingDocumentStatus_approved', 'documentApproved', 'trackingUpdateReason_document_approved']) {
            assert.ok(messages[key], `${locale} ${key}`);
            assert.doesNotMatch(messages[key], approvalWord, `${locale} ${key}`);
        }
    }
});

async function renderOwnerTracking(status, locale) {
    const dom = new JSDOM(`<!doctype html><html lang="${locale}"><body><div id="root"></div></body></html>`, { url: 'https://portal.test/basvurum/?view=current' });
    const root = dom.window.document.getElementById('root');
    await initializeApplicationTracking(root, {
        async readCurrentApplicationTracking() {
            return {
                application: { status, application_type: 'renewal', student_number: '90000001', reference_number: 'ITU-7K9M-4X2P' },
                documents: [{ code: 'passport', label_key: 'documentPassport', status: 'approved' },
                    { code: 'health_insurance', label_key: 'documentHealthInsurance', status: 'under_review' }]
            };
        }
    });
    return {
        labels: [...root.querySelectorAll('.tracking-document-status')].map((element) => element.textContent),
        notice: root.querySelector('.tracking-migration-pickup-notice')?.textContent
    };
}

test('only a file at the Migration Authority says so on its documents and asks the student to collect the notification', async () => {
    for (const locale of SUPPORTED_LOCALES) {
        const messages = PUBLIC_MESSAGES[locale];
        const sent = await renderOwnerTracking('sent_to_migration', locale);
        assert.deepEqual(sent.labels, [messages.trackingDocumentAtMigration, messages.trackingDocumentStatus_under_review]);
        assert.ok(sent.notice);
        assert.equal(sent.notice, messages.trackingMigrationPickupNotice);
        for (const status of ['submitted', 'under_review', 'approved_for_processing', 'migration_approved', 'completed']) {
            const other = await renderOwnerTracking(status, locale);
            assert.deepEqual(other.labels, [messages.trackingDocumentStatus_approved, messages.trackingDocumentStatus_under_review], status);
            assert.equal(other.notice, undefined, status);
        }
    }
});

test('a paper file at the Migration Authority shows the same collection notice, other stages do not', async () => {
    for (const [officeStatus, expected] of [['sent_to_migration', PUBLIC_MESSAGES.tr.trackingMigrationPickupNotice], ['received', undefined]]) {
        const dom = new JSDOM('<!doctype html><html lang="tr"><body><div id="root"></div></body></html>', { url: 'https://portal.test/basvurum/' });
        const root = dom.window.document.getElementById('root');
        await initializeApplicationTracking(root, {
            async readCurrentApplicationTracking() { throw Object.assign(new Error('no session'), { status: 401 }); },
            async lookupPhysicalApplicationTracking(reference) {
                return { found: true, tracking_reference: reference, office_status: officeStatus, application_date: '2026-12-22' };
            }
        });
        root.querySelector('[name="reference_number"]').value = 'ITU-26-ABCDEFG';
        const student = root.querySelector('[name="student_number"]');
        if (student) student.value = '90000001';
        root.querySelector('form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.ok(root.querySelector('.physical-tracking-panel'));
        assert.equal(root.querySelector('.tracking-migration-pickup-notice')?.textContent, expected);
    }
});

test('a staff document preview stays open for ten minutes', () => {
    assert.equal(PREVIEW_LIFETIME_MS, 600_000);
});
