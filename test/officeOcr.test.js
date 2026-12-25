import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from '../src/server/worker.js';
import { summarizeOfficeOcr } from '../src/server/domain/office-ocr.js';
import { TestD1Database } from './helpers/d1-test-binding.js';
import { applyAllMigrations } from './helpers/apply-migrations.js';

const SECRET = 's'.repeat(43);
const SHA = 'a'.repeat(64);
const TEXT = 'T.C. YÜKSEKÖĞRETİM KURULU BAŞKANLIĞI ÖĞRENCİ BELGESİ Adı / Soyadı : ÖRNEK KİŞİ Öğrencilik Durumu : AKTİF ÖĞRENCİ '
    + 'Program : İSTANBUL TOPKAPI ÜNİVERSİTESİ Belge Tarihi : 12.10.2026';

function fixture(mode = 'observe') {
    const database = new TestD1Database();
    applyAllMigrations(database);
    database.exec(`
        INSERT INTO students(id, student_number, normalized_student_number) VALUES ('s', 'OCR', 'OCR');
        INSERT INTO applications(id, student_id, application_type) VALUES ('app', 's', 'initial');
        INSERT INTO document_records(id, application_id, requirement_id, application_type)
          SELECT 'd', 'app', id, 'initial' FROM document_requirements WHERE code='student_certificate' AND application_type='initial';
        INSERT INTO document_revisions(id, document_record_id, revision_number, status, is_current, submitted_by_type) VALUES ('r', 'd', 1, 'submitted', 1, 'student');
        INSERT INTO document_revision_files(id,revision_id,page_order,storage_key,original_filename,media_type,byte_size,upload_status,scan_status)
          VALUES ('f','r',0,'quarantine/00000000-0000-4000-8000-000000000001','synthetic.pdf','application/pdf',10,'finalized','clean');
        INSERT INTO document_scan_jobs(id,file_id,revision_id,storage_key,byte_size,media_type,status,outcome,available_at,runner_id,content_sha256,created_at,updated_at)
          VALUES ('j','f','r','quarantine/00000000-0000-4000-8000-000000000001',10,'application/pdf','complete','clean','2026-01-01','pc','${SHA}','2026-01-01','2026-01-01');
    `);
    return { database, environment: { DB: database, DOCUMENTS: {}, SCANNER_SECRET: SECRET, APP_ENV: 'local', OFFICE_OCR_MODE: mode } };
}

function send(environment, changes = {}, secret = SECRET) {
    return worker.fetch(new Request('https://scanner.test/api/scanner/jobs/j/ocr', { method: 'POST',
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ runner_id: 'pc', sha256: SHA, engine: 'ppocrv5-latin-onnx-1', page_count: 1, text: TEXT, ...changes })
    }), environment);
}

const readFacts = (database) => database.prepare('SELECT * FROM document_ocr_facts').first();

test('OCR endpoint is off by default and needs the scanner secret', async () => {
    const off = fixture(undefined);
    delete off.environment.OFFICE_OCR_MODE;
    assert.equal((await send(off.environment)).status, 404);
    assert.equal((await send(fixture().environment, {}, 'wrong')).status, 401);
    assert.equal(await readFacts(off.database), null);
});

test('OCR text is reduced to a kind and flag codes; the text is not stored', async () => {
    const { database, environment } = fixture();
    assert.equal((await send(environment)).status, 200);
    assert.equal((await send(environment)).status, 200);
    const facts = await readFacts(database);
    assert.deepEqual([facts.file_id, facts.has_text, facts.detected_kind, facts.flag_codes_json], ['f', 1, 'student_certificate', '[]']);
    assert.doesNotMatch(JSON.stringify(facts), /ÖRNEK|KİŞİ/);
});

test('OCR for another file, runner, replaced revision or malformed body is refused', async () => {
    const { database, environment } = fixture();
    assert.equal((await send(environment, { sha256: 'b'.repeat(64) })).status, 409);
    assert.equal((await send(environment, { runner_id: 'other' })).status, 409);
    assert.equal((await send(environment, { extra: 1 })).status, 400);
    assert.equal((await send(environment, { text: 'x'.repeat(40_001) })).status, 400);
    database.exec("UPDATE document_revisions SET is_current=0 WHERE id='r'");
    assert.equal((await send(environment)).status, 409);
    assert.equal(await readFacts(database), null);
});

test('deleting the file removes its OCR facts', async () => {
    const { database, environment } = fixture();
    await send(environment);
    database.exec("DELETE FROM document_scan_jobs WHERE file_id='f'; DELETE FROM document_revision_files WHERE id='f';");
    assert.equal(await readFacts(database), null);
});

test('nearly empty OCR text is recorded as unreadable, not as risky', () => {
    assert.deepEqual(summarizeOfficeOcr({ text: ' . ', page_count: 1 }, { code: 'student_certificate', application_type: 'initial' }),
        { hasText: false, detectedKind: null, flagCodes: [] });
});
