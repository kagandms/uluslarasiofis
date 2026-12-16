import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { createPortFixture, portRequest } from './physical-port-fixtures.js';
import { deriveAcademicTermFromDate } from '../src/shared/academicTerm.js';
import { isTermEntitlementConflict, resolvePhysicalAcademicTerm,
    readAcademicTermFilter } from '../src/server/domain/physical-intake-policy.js';

// All fixtures are synthetic. Terms are derived from the real clock because the Worker stamps new intakes with "now".
const BASE = '/api/staff/physical-intakes';
const CURRENT_TERM = deriveAcademicTermFromDate(new Date());
const OLD_TERM = '2020-2021-fall';
const MID_TERM = '2025-2026-spring';
const ENTITLEMENT_MESSAGE = 'Bu akademik dönem için başvuru hakkınızı zaten kullandınız.';
const METADATA = { first_name: 'Synthetic', last_name: 'Student', passport_number: 'term-test', application_type: 'initial', application_date: '2026-10-12', student_number: '' };

/** Adds what migration 0053 provides, but only when it is not applied yet, so the suite works before and after the merge. */
function ensureTermSchema(database) {
    for (const table of ['physical_intakes', 'applications']) {
        const columns = database.database.prepare(`PRAGMA table_info(${table})`).all();
        if (!columns.some(column => column.name === 'academic_term')) database.exec(`ALTER TABLE ${table} ADD COLUMN academic_term TEXT`);
    }
    const sqlOf = name => database.database.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name)?.sql ?? '';
    if (!sqlOf('physical_intakes_one_active').includes('migration_approved')) {
        database.exec(`DROP INDEX physical_intakes_one_active;
            CREATE UNIQUE INDEX physical_intakes_one_active ON physical_intakes(student_number)
            WHERE student_number<>'' AND deleted_at IS NULL AND status NOT IN ('rejected','completed','migration_approved')
            AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed';`);
    }
    if (!sqlOf('physical_passport_insert').includes('migration_approved')) {
        const open = (alias) => `${alias}deleted_at IS NULL AND ${alias}status NOT IN ('rejected','completed','migration_approved')
            AND ${alias}processing_closed_at IS NULL AND coalesce(${alias}legacy_status,'')<>'completed'`;
        database.exec(`DROP TRIGGER physical_passport_insert; DROP TRIGGER physical_passport_update;
            CREATE TRIGGER physical_passport_insert BEFORE INSERT ON physical_intakes
             WHEN ${open('NEW.')} AND trim(NEW.passport_number)<>''
             AND EXISTS(SELECT 1 FROM physical_intakes WHERE ${open('')}
             AND upper(trim(passport_number))=upper(trim(NEW.passport_number)) AND application_type=NEW.application_type
             AND application_route=NEW.application_route)
             BEGIN SELECT RAISE(ABORT,'physical_active_passport_conflict'); END;
            CREATE TRIGGER physical_passport_update BEFORE UPDATE ON physical_intakes
             WHEN ${open('NEW.')} AND trim(NEW.passport_number)<>''
             AND (upper(trim(OLD.passport_number))<>upper(trim(NEW.passport_number)) OR OLD.application_type<>NEW.application_type
             OR OLD.application_route<>NEW.application_route OR OLD.deleted_at IS NOT NULL
             OR OLD.status IN ('rejected','completed','migration_approved') OR OLD.processing_closed_at IS NOT NULL OR OLD.legacy_status='completed')
             AND EXISTS(SELECT 1 FROM physical_intakes WHERE id<>NEW.id AND ${open('')}
             AND upper(trim(passport_number))=upper(trim(NEW.passport_number)) AND application_type=NEW.application_type
             AND application_route=NEW.application_route)
             BEGIN SELECT RAISE(ABORT,'physical_active_passport_conflict'); END;`);
    }
    database.exec(`CREATE UNIQUE INDEX IF NOT EXISTS physical_intakes_one_per_student_term ON physical_intakes(student_number, academic_term)
        WHERE student_number<>'' AND academic_term IS NOT NULL AND deleted_at IS NULL AND status NOT IN ('rejected','cancelled')`);
}

async function fixture() {
    const context = await createPortFixture();
    ensureTermSchema(context.database);
    Object.assign(context.environment, { PHYSICAL_RECEIPTS_CREATE_ENABLED: 'true', PUBLIC_PORTAL_ORIGIN: 'https://portal.test', PUBLIC_PORTAL_ORIGIN_ALLOWLIST: 'https://portal.test' });
    return context;
}

function seedIntake(context, { id = crypto.randomUUID(), student, term, status = 'under_review', passport, deletedAt = null }) {
    context.database.prepare(`INSERT INTO physical_intakes
        (id,student_number,first_name,last_name,passport_number,application_type,submitted_at,updated_at,created_by_staff_id,status,academic_term,deleted_at)
        VALUES(?,?,?,?,?,'initial','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z','staff',?,?,?)`)
        .bind(id, student, 'Synthetic', 'Student', passport ?? `P-${id.slice(0, 8)}`, status, term, deletedAt).run();
    return id;
}

function seedOnlineApplication(context, { student, term, status }) {
    const key = crypto.randomUUID().slice(0, 8);
    context.database.exec(`INSERT INTO students(id,student_number,normalized_student_number) VALUES('st-${key}','${student}','${student}')`);
    context.database.exec(`INSERT INTO applications(id,student_id,application_type,status,first_name,last_name,reference_number,academic_term)
        VALUES('app-${key}','st-${key}','initial','${status}','Synthetic','Student','ITU-${key}','${term}')`);
}

const json = (context, path, body, method = 'POST') => portRequest(context, `${BASE}${path}`, { method, cookie: context.staffCookie, json: body });
const query = (context, body) => json(context, '/query', body);

async function registerReceipt(context, overrides = {}) {
    const reservation = await json(context, '/reference-reservations', { draft_id: crypto.randomUUID(), application_date: METADATA.application_date, application_type: 'initial' });
    assert.equal(reservation.status, 200, await reservation.clone().text());
    const { id } = await reservation.json();
    return json(context, '/registrations', { registration_id: crypto.randomUUID(), reservation_id: id, ...METADATA, ...overrides });
}

async function registerWithPdf(context, receipt) {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    const form = new FormData();
    form.set('metadata', JSON.stringify({ student_number: '', first_name: 'Synthetic', last_name: 'Student', passport_number: 'PDF-TEST', application_type: 'initial', ...receipt }));
    form.set('pdf', new Blob([await pdf.save()], { type: 'application/pdf' }), 'synthetic.pdf');
    return portRequest(context, `${BASE}/register`, { method: 'POST', cookie: context.staffCookie, body: form, headers: { 'X-Registration-Id': crypto.randomUUID() } });
}

async function assertEntitlementUsed(response) {
    const body = await response.json();
    assert.equal(response.status, 409, JSON.stringify(body));
    assert.equal(body.error.code, 'TERM_ENTITLEMENT_USED');
    assert.equal(body.error.message, ENTITLEMENT_MESSAGE);
}

test('policy helpers: explicit term only when valid, filter validation, and unique-index error detection', () => {
    assert.equal(resolvePhysicalAcademicTerm('2026-12-16T09:00:00.000Z'), '2026-2027-fall');
    assert.equal(resolvePhysicalAcademicTerm('2026-12-16T09:00:00.000Z', MID_TERM), MID_TERM);
    assert.equal(resolvePhysicalAcademicTerm('2026-12-16T09:00:00.000Z', 'bogus'), '2026-2027-fall');
    assert.equal(readAcademicTermFilter(undefined), 'all');
    assert.equal(readAcademicTermFilter(MID_TERM), MID_TERM);
    assert.throws(() => readAcademicTermFilter('2026-fall'), { code: 'VALIDATION_ERROR' });
    assert.equal(isTermEntitlementConflict(new Error('UNIQUE constraint failed: physical_intakes.student_number, physical_intakes.academic_term')), true);
    assert.equal(isTermEntitlementConflict(new Error('UNIQUE constraint failed: physical_intakes.student_number')), false);
    assert.equal(isTermEntitlementConflict(new Error('no such column: academic_term')), false);
});

test('staff list returns academic_term per item, term_counts newest first (deleted and untermed rows excluded) and filters by term', async () => {
    const context = await fixture();
    const newest = seedIntake(context, { student: 'S-1', term: '2026-2027-fall' });
    seedIntake(context, { student: 'S-2', term: '2026-2027-fall' });
    seedIntake(context, { student: 'S-3', term: MID_TERM });
    seedIntake(context, { student: 'S-4', term: '2024-2025-fall' });
    seedIntake(context, { student: 'S-5', term: '2026-2027-fall', deletedAt: '2026-02-01T00:00:00.000Z' });
    seedIntake(context, { student: 'S-6', term: null });

    const all = await (await query(context, {})).json();
    assert.deepEqual(all.term_counts, [
        { academic_term: '2026-2027-fall', count: 2 },
        { academic_term: MID_TERM, count: 1 },
        { academic_term: '2024-2025-fall', count: 1 }
    ]);
    assert.equal(all.pagination.total, 5);
    assert.ok(all.items.every(item => item.academic_term === null || typeof item.academic_term === 'string'));
    assert.equal(all.items.find(item => item.id === newest).academic_term, '2026-2027-fall');
    assert.equal((await (await query(context, { academic_term: 'all' })).json()).pagination.total, 5);

    const filtered = await (await query(context, { academic_term: MID_TERM })).json();
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].academic_term, MID_TERM);
    assert.equal(filtered.term_counts.length, 3, 'term counts ignore the active filter');

    const viaGet = await portRequest(context, `${BASE}?academic_term=2026-2027-fall&page_size=10`, { cookie: context.staffCookie });
    assert.equal(viaGet.status, 200);
    assert.equal((await viaGet.json()).pagination.total, 2);
});

test('staff list rejects an invalid academic_term with 400 VALIDATION_ERROR', async () => {
    const context = await fixture();
    for (const academicTerm of ['2026-fall', '2026-2028-fall', '', null, 5]) {
        const response = await query(context, { academic_term: academicTerm });
        assert.equal(response.status, 400, String(academicTerm));
        assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }
    const viaGet = await portRequest(context, `${BASE}?academic_term=nope`, { cookie: context.staffCookie });
    assert.equal(viaGet.status, 400);
});

test('detail DTO includes academic_term (null when unset)', async () => {
    const context = await fixture();
    const termed = seedIntake(context, { student: 'S-10', term: MID_TERM });
    const untermed = seedIntake(context, { student: 'S-11', term: null });

    assert.equal((await (await portRequest(context, `${BASE}/${termed}`, { cookie: context.staffCookie })).json()).intake.academic_term, MID_TERM);
    assert.equal((await (await portRequest(context, `${BASE}/${untermed}`, { cookie: context.staffCookie })).json()).intake.academic_term, null);
});

test('metadata PATCH edits academic_term and rejects invalid values', async () => {
    const context = await fixture();
    const id = seedIntake(context, { student: 'S-20', term: MID_TERM, passport: 'EDIT-1' });
    const fields = { first_name: 'Synthetic', last_name: 'Student', passport_number: 'EDIT-1', application_type: 'initial', application_date: '2026-10-12', student_number: 'S-20' };

    const updated = await json(context, `/${id}/metadata`, { lock_version: 1, ...fields, academic_term: OLD_TERM }, 'PATCH');
    assert.equal(updated.status, 200, await updated.clone().text());
    assert.equal((await updated.json()).intake.academic_term, OLD_TERM);

    const untouched = await json(context, `/${id}/metadata`, { lock_version: 2, ...fields }, 'PATCH');
    assert.equal(untouched.status, 200, await untouched.clone().text());
    assert.equal((await untouched.json()).intake.academic_term, OLD_TERM, 'omitting academic_term keeps the stored term');

    const invalid = await json(context, `/${id}/metadata`, { lock_version: 3, ...fields, academic_term: '2026-bogus' }, 'PATCH');
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).error.code, 'VALIDATION_ERROR');
});

test('metadata PATCH returns 409 TERM_ENTITLEMENT_USED when another physical or online record holds the term', async () => {
    const context = await fixture();
    seedIntake(context, { student: 'S-30', term: MID_TERM, passport: 'DUP-A' });
    const second = seedIntake(context, { student: 'S-30', term: OLD_TERM, status: 'migration_approved', passport: 'DUP-B' });
    const fields = { first_name: 'Synthetic', last_name: 'Student', passport_number: 'DUP-B', application_type: 'initial', application_date: '2026-10-12', student_number: 'S-30' };

    await assertEntitlementUsed(await json(context, `/${second}/metadata`, { lock_version: 1, ...fields, academic_term: MID_TERM }, 'PATCH'));
    assert.equal(context.database.prepare('SELECT academic_term FROM physical_intakes WHERE id=?').bind(second).first().academic_term, OLD_TERM);

    seedOnlineApplication(context, { student: 'S-31', term: OLD_TERM, status: 'submitted' });
    const third = seedIntake(context, { student: 'S-31', term: MID_TERM, passport: 'DUP-C' });
    await assertEntitlementUsed(await json(context, `/${third}/metadata`,
        { lock_version: 1, ...fields, passport_number: 'DUP-C', student_number: 'S-31', academic_term: OLD_TERM }, 'PATCH'));
});

test('receipt registration stamps the current term, honours a valid override and rejects an invalid one', async () => {
    const context = await fixture();

    const stamped = await registerReceipt(context, { student_number: 'S-40', passport_number: 'REC-40' });
    assert.equal(stamped.status, 200, await stamped.clone().text());
    assert.equal((await stamped.json()).intake.academic_term, CURRENT_TERM);

    const overridden = await registerReceipt(context, { student_number: 'S-41', passport_number: 'REC-41', academic_term: MID_TERM });
    assert.equal((await overridden.json()).intake.academic_term, MID_TERM);

    assert.equal((await registerReceipt(context, { student_number: 'S-42', passport_number: 'REC-42', academic_term: 'bogus' })).status, 400);
});

test('receipt registration blocks a same-term physical duplicate and a same-term online application', async () => {
    const context = await fixture();
    assert.equal((await registerReceipt(context, { student_number: 'S-50', passport_number: 'REC-50' })).status, 200);

    await assertEntitlementUsed(await registerReceipt(context, { student_number: 'S-50', passport_number: 'REC-50B' }));

    seedOnlineApplication(context, { student: 'S-51', term: CURRENT_TERM, status: 'submitted' });
    await assertEntitlementUsed(await registerReceipt(context, { student_number: 'S-51', passport_number: 'REC-51' }));

    seedOnlineApplication(context, { student: 'S-52', term: CURRENT_TERM, status: 'draft' });
    assert.equal((await registerReceipt(context, { student_number: 'S-52', passport_number: 'REC-52' })).status, 200, 'a draft does not consume the term');
    assert.equal(context.database.prepare("SELECT count(*) AS total FROM physical_intakes WHERE student_number='S-50'").first().total, 1);
});

test('a migration_approved intake from an older term does not block a new-term receipt registration', async () => {
    const context = await fixture();
    seedIntake(context, { student: 'S-60', term: OLD_TERM, status: 'migration_approved', passport: 'REC-60' });
    seedOnlineApplication(context, { student: 'S-61', term: OLD_TERM, status: 'migration_approved' });

    const reregistered = await registerReceipt(context, { student_number: 'S-60', passport_number: 'REC-60' });
    assert.equal(reregistered.status, 200, await reregistered.clone().text());
    assert.equal((await reregistered.json()).intake.academic_term, CURRENT_TERM);
    assert.equal((await registerReceipt(context, { student_number: 'S-61', passport_number: 'REC-61' })).status, 200);

    // An open record (not migration_approved) still blocks any new intake, whatever the term.
    seedIntake(context, { student: 'S-62', term: OLD_TERM, status: 'sent_to_migration', passport: 'REC-62' });
    const blocked = await registerReceipt(context, { student_number: 'S-62', passport_number: 'REC-62' });
    assert.equal(blocked.status, 409);
    assert.notEqual((await blocked.json()).error?.code, 'TERM_ENTITLEMENT_USED');
});

test('PDF registration stamps the term, blocks same-term duplicates and allows a new term after migration_approved', async () => {
    const context = await fixture();

    const first = await registerWithPdf(context, { student_number: 'S-70', passport_number: 'PDF-70' });
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal((await first.json()).intake.academic_term, CURRENT_TERM);

    await assertEntitlementUsed(await registerWithPdf(context, { student_number: 'S-70', passport_number: 'PDF-70B' }));
    assert.equal(context.database.prepare("SELECT count(*) AS total FROM physical_intake_files").first().total, 1);

    seedOnlineApplication(context, { student: 'S-71', term: CURRENT_TERM, status: 'under_review' });
    await assertEntitlementUsed(await registerWithPdf(context, { student_number: 'S-71', passport_number: 'PDF-71' }));

    seedIntake(context, { student: 'S-72', term: OLD_TERM, status: 'migration_approved', passport: 'PDF-72' });
    const nextTerm = await registerWithPdf(context, { student_number: 'S-72', passport_number: 'PDF-72' });
    assert.equal(nextTerm.status, 200, await nextTerm.clone().text());
    assert.equal((await nextTerm.json()).intake.academic_term, CURRENT_TERM);
});

test('the one-per-student-term unique index is translated to TERM_ENTITLEMENT_USED when the pre-check is raced', async () => {
    const context = await fixture();
    // Closed status keeps physical_intakes_one_active out of the way, so only the term index can fire.
    seedIntake(context, { student: 'S-80', term: CURRENT_TERM, status: 'migration_approved', passport: 'RACE-A' });
    const { registerPhysicalIntake } = await import('../src/server/repositories/d1/physical-registration-repository.js');
    const racing = new Proxy(context.database, {
        get(target, property) {
            if (property !== 'prepare') return typeof target[property] === 'function' ? target[property].bind(target) : target[property];
            // Make the entitlement look-ups see nothing, as if the competing row committed afterwards.
            return sql => /SELECT 1 AS found/.test(sql) ? { bind: () => ({ first: () => null }) } : target.prepare(sql);
        }
    });

    await assert.rejects(registerPhysicalIntake(racing, {
        id: crypto.randomUUID(), now: new Date().toISOString(), staffId: 'staff', requestId: 'req', storageKey: 'quarantine/x', byteSize: 1, sha256: 'a'.repeat(64),
        receipt: { student_number: 'S-80', first_name: 'Synthetic', last_name: 'Student', passport_number: 'RACE-B', application_type: 'initial', application_route: 'standard', linked_application_id: null }
    }), { code: 'TERM_ENTITLEMENT_USED', status: 409 });
});
