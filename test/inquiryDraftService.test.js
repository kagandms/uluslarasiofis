import assert from 'node:assert/strict';
import test from 'node:test';
import {
    MANUAL_INQUIRY_FALLBACK_TEXTS,
    hasEmptyInquiryDraftBody
} from '../src/shared/inquiryManualFallback.js';
import { INQUIRY_REPLY_TEXTS } from '../src/server/domain/inquiryReplyTexts.js';
import {
    INQUIRY_AUTO_AI_BATCH_LIMIT,
    INQUIRY_DRAFT_BATCH_LIMIT,
    INQUIRY_DRAFT_MAX_AGE_MS,
    comparePhones,
    ensureInquiryDrafts,
    prepareInquiryDraft
} from '../src/server/services/inquiryDraftService.js';

function createFakeRepositories({
    byStudentNumber = new Map(),
    activeByStudentNumber = new Map(),
    referencesByPassport = new Map(),
    trackableByReference = new Map(),
    storedByReference = new Map(),
    studentPhoneByReference = new Map(),
    phoneHits = [],
    nameHits = [],
    physicalHits = [],
    onSaveReplyDraft = null
} = {}) {
    const saveCalls = [];
    const trackingCalls = [];
    const storedCalls = [];
    const phoneLookupCalls = [];
    const nameLookupCalls = [];
    const physicalLookupCalls = [];
    const studentPhoneLookupCalls = [];

    return {
        saveCalls,
        trackingCalls,
        storedCalls,
        phoneLookupCalls,
        nameLookupCalls,
        physicalLookupCalls,
        studentPhoneLookupCalls,
        repositories: {
            applications: {
                async findTrackableByStudentNumber(studentNumber) {
                    return byStudentNumber.get(studentNumber) ?? null;
                },
                async findActiveByStudentNumber(studentNumber) {
                    return activeByStudentNumber.get(studentNumber) ?? null;
                },
                async findTrackableReferenceNumbersByPassport(passportNumber) {
                    return referencesByPassport.get(passportNumber) ?? [];
                },
                async findTrackableByReferenceNumber(referenceNumber) {
                    trackingCalls.push(referenceNumber);
                    return trackableByReference.get(referenceNumber) ?? null;
                },
                async findByReferenceNumber(referenceNumber) {
                    storedCalls.push(referenceNumber);
                    return storedByReference.get(referenceNumber) ?? null;
                },
                async findStudentPhoneByReferenceNumber(referenceNumber) {
                    studentPhoneLookupCalls.push(referenceNumber);
                    return studentPhoneByReference.get(referenceNumber) ?? null;
                }
            },
            documents: {
                async listStudentRequirements() {
                    return [];
                }
            },
            applicationNotes: {
                async listLatestStudentDocumentMessages() {
                    return new Map();
                },
                async readLatestStudentApplicationRejection() {
                    return null;
                }
            },
            inquiryPersonLookup: {
                async findByPhone(phone) {
                    phoneLookupCalls.push(phone);
                    return typeof phoneHits === 'function' ? phoneHits(phone) : phoneHits;
                },
                async findByName(firstName, lastName) {
                    nameLookupCalls.push({ firstName, lastName });
                    return typeof nameHits === 'function' ? nameHits(firstName, lastName) : nameHits;
                },
                async findPhysicalByIdentifiers(identifiers) {
                    physicalLookupCalls.push(identifiers);
                    return typeof physicalHits === 'function' ? physicalHits(identifiers) : physicalHits;
                }
            },
            officeInquiries: {
                async saveReplyDraft(payload) {
                    saveCalls.push(payload);
                    if (onSaveReplyDraft) {
                        await onSaveReplyDraft(payload);
                    }
                }
            }
        }
    };
}

test('comparePhones matches across formatting variations, detects mismatches, and returns unknown for short or null inputs', () => {
    assert.equal(comparePhones('+90 555 010 23 45', '05550102345'), 'match');
    assert.equal(comparePhones('0 (555) 010-23-45', '+905550102345'), 'match');
    assert.equal(comparePhones('5550102345', '0090 555 010 2345'), 'match');
    assert.equal(comparePhones('1234567', '123-4567'), 'match');

    assert.equal(comparePhones('+90 555 010 23 45', '05550109999'), 'mismatch');

    assert.equal(comparePhones('123456', '05550102345'), 'unknown');
    assert.equal(comparePhones('+90 555 010 23 45', '123456'), 'unknown');
    assert.equal(comparePhones(null, '05550102345'), 'unknown');
    assert.equal(comparePhones('05550102345', null), 'unknown');
    assert.equal(comparePhones(undefined, ''), 'unknown');
    assert.equal(comparePhones('not-a-phone', '05550102345'), 'unknown');
});

test('prepareInquiryDraft returns partial/no_identifier when message has no identifiers and phone/name lookup finds nothing', async () => {
    const {
        repositories,
        saveCalls,
        trackingCalls,
        storedCalls,
        phoneLookupCalls,
        nameLookupCalls
    } = createFakeRepositories();

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-no-id',
        language: 'en',
        message: 'Hello, when will my application be reviewed?',
        phone: '+90 555 010 23 45',
        first_name: 'Ali',
        last_name: 'Yilmaz'
    });

    assert.equal(result.kind, 'partial');
    assert.equal(result.reason, 'no_identifier');
    assert.equal(result.phone_match, 'unknown');
    assert.equal(result.match_source, null);
    assert.equal(typeof result.text, 'string');
    assert.ok(result.text.length > 0);
    assert.ok(!Number.isNaN(Date.parse(result.generated_at)));

    assert.equal(trackingCalls.length, 0);
    assert.equal(storedCalls.length, 0);
    assert.deepEqual(phoneLookupCalls, ['+90 555 010 23 45']);
    assert.deepEqual(nameLookupCalls, [{ firstName: 'Ali', lastName: 'Yilmaz' }]);
    assert.equal(saveCalls.length, 1);
    assert.deepEqual(saveCalls[0], {
        id: 'inq-no-id',
        kind: 'partial',
        reason: 'no_identifier',
        text: result.text,
        applicationId: null,
        phoneMatch: 'unknown',
        matchSource: null,
        nowIso: result.generated_at
    });
});

test('prepareInquiryDraft resolves unique phone hit with sent_to_migration and result_time message to ready/status_migration', async () => {
    const { repositories, saveCalls, phoneLookupCalls, nameLookupCalls } = createFakeRepositories({
        phoneHits: [{
            source: 'online',
            id: 'app-mig-1',
            reference_number: 'ITU-23AB-45CD',
            status: 'sent_to_migration',
            updated_at: '2026-01-02T00:00:00.000Z'
        }]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-phone-hit',
        language: 'tr',
        message: 'Sonuçlar ne zaman çıkacak',
        phone: '+90 555 010 23 45',
        first_name: 'Ayşe',
        last_name: 'Demir'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_migration');
    assert.equal(result.match_source, 'phone');
    assert.equal(result.phone_match, 'match');
    assert.ok(result.text.includes(INQUIRY_REPLY_TEXTS.migration.tr));

    assert.deepEqual(phoneLookupCalls, ['+90 555 010 23 45']);
    assert.equal(nameLookupCalls.length, 0);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'ready');
    assert.equal(saveCalls[0].reason, 'status_migration');
    assert.equal(saveCalls[0].applicationId, 'app-mig-1');
    assert.equal(saveCalls[0].matchSource, 'phone');
    assert.equal(saveCalls[0].phoneMatch, 'match');
});

test('prepareInquiryDraft returns manual/ambiguous_match when phone lookup returns two hits', async () => {
    const { repositories, saveCalls, nameLookupCalls } = createFakeRepositories({
        phoneHits: [
            {
                source: 'online',
                id: 'app-1',
                reference_number: 'ITU-23AB-45CD',
                status: 'submitted',
                updated_at: '2026-01-02T00:00:00.000Z'
            },
            {
                source: 'online',
                id: 'app-2',
                reference_number: 'ITU-7HJK-8MNP',
                status: 'under_review',
                updated_at: '2026-01-01T00:00:00.000Z'
            }
        ]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-phone-ambig',
        language: 'tr',
        message: 'Sonuçlar ne zaman çıkacak',
        phone: '05550102345',
        first_name: 'Ayşe',
        last_name: 'Demir'
    });

    assert.equal(result.kind, 'manual');
    assert.equal(result.reason, 'ambiguous_match');
    assert.equal(result.match_source, 'phone');
    assert.equal(result.phone_match, 'match');
    assert.equal(nameLookupCalls.length, 0);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'manual');
    assert.equal(saveCalls[0].reason, 'ambiguous_match');
    assert.equal(saveCalls[0].applicationId, null);
    assert.equal(saveCalls[0].matchSource, 'phone');
    assert.equal(saveCalls[0].phoneMatch, 'match');
});

test('prepareInquiryDraft falls back to unique online name hit and reads stored phone by reference_number', async () => {
    const {
        repositories,
        saveCalls,
        phoneLookupCalls,
        nameLookupCalls,
        studentPhoneLookupCalls
    } = createFakeRepositories({
        phoneHits: [],
        nameHits: [{
            source: 'online',
            id: 'app-name-1',
            reference_number: 'ITU-23AB-45CD',
            status: 'under_review',
            updated_at: '2026-01-02T00:00:00.000Z'
        }],
        studentPhoneByReference: new Map([
            ['ITU-23AB-45CD', '+90 555 010 23 45']
        ])
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-name-hit',
        language: 'tr',
        message: 'Sonuçlar ne zaman çıkacak',
        phone: '05550102345',
        first_name: 'Mehmet',
        last_name: 'Kaya'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_review');
    assert.equal(result.match_source, 'name');
    assert.equal(result.phone_match, 'match');
    assert.ok(result.text.includes(INQUIRY_REPLY_TEXTS.review.tr));

    assert.deepEqual(phoneLookupCalls, ['05550102345']);
    assert.deepEqual(nameLookupCalls, [{ firstName: 'Mehmet', lastName: 'Kaya' }]);
    assert.deepEqual(studentPhoneLookupCalls, ['ITU-23AB-45CD']);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].applicationId, 'app-name-1');
    assert.equal(saveCalls[0].matchSource, 'name');
    assert.equal(saveCalls[0].phoneMatch, 'match');
});

test('prepareInquiryDraft returns manual/ambiguous_match when phone lookup misses and name lookup returns two hits', async () => {
    const { repositories, saveCalls, studentPhoneLookupCalls } = createFakeRepositories({
        phoneHits: [],
        nameHits: [
            {
                source: 'online',
                id: 'app-name-1',
                reference_number: 'ITU-23AB-45CD',
                status: 'submitted',
                updated_at: '2026-01-02T00:00:00.000Z'
            },
            {
                source: 'physical',
                id: 'phys-name-1',
                reference_number: null,
                status: 'sent_to_migration',
                updated_at: '2026-01-01T00:00:00.000Z'
            }
        ]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-name-ambig',
        language: 'tr',
        message: 'Sonuçlar ne zaman çıkacak',
        phone: '05550102345',
        first_name: 'Mehmet',
        last_name: 'Kaya'
    });

    assert.equal(result.kind, 'manual');
    assert.equal(result.reason, 'ambiguous_match');
    assert.equal(result.match_source, 'name');
    assert.equal(result.phone_match, 'unknown');
    assert.equal(studentPhoneLookupCalls.length, 0);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'manual');
    assert.equal(saveCalls[0].reason, 'ambiguous_match');
    assert.equal(saveCalls[0].applicationId, null);
    assert.equal(saveCalls[0].matchSource, 'name');
    assert.equal(saveCalls[0].phoneMatch, 'unknown');
});

test('prepareInquiryDraft resolves unsent draft via student number to draft_application with matchSource student_number', async () => {
    const { repositories, saveCalls } = createFakeRepositories({
        activeByStudentNumber: new Map([
            ['2024001234', {
                id: 'app-draft-1',
                status: 'draft',
                student_phone: '+90 555 010 23 45'
            }]
        ])
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-draft-student',
        language: 'tr',
        message: 'Öğrenci numaram 2024001234, sonuçlar ne zaman çıkacak?',
        phone: '05550102345'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'draft_application');
    assert.equal(result.match_source, 'student_number');
    assert.equal(result.phone_match, 'match');
    assert.ok(result.text.includes(INQUIRY_REPLY_TEXTS.unsubmittedDraft.tr));

    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'ready');
    assert.equal(saveCalls[0].reason, 'draft_application');
    assert.equal(saveCalls[0].applicationId, 'app-draft-1');
    assert.equal(saveCalls[0].matchSource, 'student_number');
    assert.equal(saveCalls[0].phoneMatch, 'match');
});

test('prepareInquiryDraft resolves physical record via student number and uses status body from the physical status', async () => {
    const { repositories, saveCalls, physicalLookupCalls } = createFakeRepositories({
        physicalHits: [{
            source: 'physical',
            id: 'phys-1',
            reference_number: null,
            status: 'sent_to_migration',
            updated_at: '2026-01-03T00:00:00.000Z'
        }]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-physical-student',
        language: 'tr',
        message: 'Öğrenci numaram 2024005678, sonuçlar ne zaman çıkacak?',
        phone: '05550102345'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_migration');
    assert.equal(result.match_source, 'student_number');
    assert.equal(result.phone_match, 'unknown');
    assert.ok(result.text.includes(INQUIRY_REPLY_TEXTS.migration.tr));

    assert.equal(physicalLookupCalls.length, 1);
    assert.deepEqual(physicalLookupCalls[0].studentNumbers, ['2024005678']);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'ready');
    assert.equal(saveCalls[0].reason, 'status_migration');
    assert.equal(saveCalls[0].applicationId, null);
    assert.equal(saveCalls[0].matchSource, 'student_number');
    assert.equal(saveCalls[0].phoneMatch, 'unknown');
});

test('prepareInquiryDraft falls through to phone/name lookup before returning partial/application_not_found when reference is not found anywhere', async () => {
    const {
        repositories,
        saveCalls,
        trackingCalls,
        storedCalls,
        phoneLookupCalls,
        nameLookupCalls
    } = createFakeRepositories();

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-missing-ref',
        language: 'tr',
        message: 'Başvuru kodum ITU-23AB-45CD, sonuçlar ne zaman çıkacak?',
        phone: '05550102345',
        first_name: 'Ayşe',
        last_name: 'Demir'
    });

    assert.equal(result.kind, 'partial');
    assert.equal(result.reason, 'application_not_found');
    assert.equal(result.phone_match, 'unknown');
    assert.deepEqual(trackingCalls, ['ITU-23AB-45CD']);
    assert.deepEqual(storedCalls, ['ITU-23AB-45CD']);
    assert.deepEqual(phoneLookupCalls, ['05550102345']);
    assert.deepEqual(nameLookupCalls, [{ firstName: 'Ayşe', lastName: 'Demir' }]);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'partial');
    assert.equal(saveCalls[0].reason, 'application_not_found');
    assert.equal(saveCalls[0].applicationId, null);
    assert.equal(saveCalls[0].phoneMatch, 'unknown');
});

test('prepareInquiryDraft returns manual/ambiguous_match when student number and passport resolve to two different references', async () => {
    const { repositories, saveCalls, trackingCalls, storedCalls } = createFakeRepositories({
        byStudentNumber: new Map([
            ['2024001234', { reference_number: 'ITU-23AB-45CD' }]
        ]),
        referencesByPassport: new Map([
            ['U12345678', ['ITU-7HJK-8MNP']]
        ])
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-ambiguous',
        language: 'en',
        message: 'Student 2024001234, passport U12345678. Please check status.',
        phone: '05550102345'
    });

    assert.equal(result.kind, 'manual');
    assert.equal(result.reason, 'ambiguous_match');
    assert.equal(result.phone_match, 'unknown');
    assert.equal(result.match_source, 'student_number');
    assert.equal(trackingCalls.length, 0);
    assert.equal(storedCalls.length, 0);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].kind, 'manual');
    assert.equal(saveCalls[0].reason, 'ambiguous_match');
    assert.equal(saveCalls[0].applicationId, null);
    assert.equal(saveCalls[0].phoneMatch, 'unknown');
    assert.equal(saveCalls[0].matchSource, 'student_number');
});

test('prepareInquiryDraft deduplicates the same reference found via both student number and passport into one candidate', async () => {
    const { repositories, saveCalls, trackingCalls, storedCalls } = createFakeRepositories({
        byStudentNumber: new Map([
            ['2024001234', { reference_number: 'itu-23ab-45cd' }]
        ]),
        referencesByPassport: new Map([
            ['U12345678', ['ITU-23AB-45CD']]
        ]),
        trackableByReference: new Map([
            ['ITU-23AB-45CD', {
                id: 'app-1',
                status: 'submitted',
                application_type: 'initial',
                application_route: null,
                is_under_18: 0,
                created_at: '2026-01-01T00:00:00.000Z',
                updated_at: '2026-01-02T00:00:00.000Z',
                submitted_at: '2026-01-01T00:00:00.000Z'
            }]
        ]),
        storedByReference: new Map([
            ['ITU-23AB-45CD', {
                id: 'app-1',
                student_phone: '+90 555 010 23 45'
            }]
        ])
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-dedup',
        language: 'en',
        message: 'Student 2024001234 and passport U12345678, when will the result be ready?',
        phone: '05550102345'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_review');
    assert.equal(result.phone_match, 'match');
    assert.equal(result.match_source, 'student_number');
    assert.deepEqual(trackingCalls, ['ITU-23AB-45CD']);
    assert.deepEqual(storedCalls, ['ITU-23AB-45CD']);
    assert.equal(saveCalls.length, 1);
    assert.equal(saveCalls[0].applicationId, 'app-1');
    assert.equal(saveCalls[0].phoneMatch, 'match');
    assert.equal(saveCalls[0].matchSource, 'student_number');
    assert.equal(saveCalls[0].kind, 'ready');
    assert.equal(saveCalls[0].reason, 'status_review');
});

test('ensureInquiryDrafts skips non-new and fresh drafts, regenerates stale or missing ones, enforces batch limit, and continues on save errors', async () => {
    const nowMs = Date.parse('2026-12-10T12:00:00.000Z');
    const freshIso = new Date(nowMs - (INQUIRY_DRAFT_MAX_AGE_MS - 1)).toISOString();
    const staleIso = new Date(nowMs - INQUIRY_DRAFT_MAX_AGE_MS).toISOString();

    const rows = [
        { id: 'answered-row', status: 'answered', language: 'en', message: 'Hello', phone: null, reply_draft_generated_at: null },
        { id: 'fresh-row', status: 'new', language: 'en', message: 'Hello', phone: null, reply_draft_generated_at: freshIso },
        { id: 'stale-row', status: 'new', language: 'en', message: 'Hello', phone: null, reply_draft_generated_at: staleIso },
        { id: 'failing-row', status: 'new', language: 'en', message: 'Hello', phone: null, reply_draft_generated_at: null }
    ];

    for (let i = 1; i <= INQUIRY_DRAFT_BATCH_LIMIT + 2; i += 1) {
        rows.push({
            id: `batch-row-${i}`,
            status: 'new',
            language: 'en',
            message: 'Hello',
            phone: null,
            reply_draft_generated_at: null
        });
    }

    const { repositories, saveCalls } = createFakeRepositories({
        onSaveReplyDraft(payload) {
            if (payload.id === 'failing-row') {
                throw new Error('Synthetic D1 write failure');
            }
        }
    });

    const prepared = await ensureInquiryDrafts(repositories, null, rows, nowMs);

    assert.equal(prepared.has('answered-row'), false);
    assert.equal(prepared.has('fresh-row'), false);
    assert.equal(prepared.has('stale-row'), true);
    assert.equal(prepared.has('failing-row'), false);
    assert.equal(prepared.size, INQUIRY_DRAFT_BATCH_LIMIT);

    // 1 stale + 1 failing + 11 batch rows = 13 save attempts, 12 succeeded
    assert.equal(saveCalls.length, INQUIRY_DRAFT_BATCH_LIMIT + 1);
    assert.equal(prepared.has(`batch-row-${INQUIRY_DRAFT_BATCH_LIMIT - 1}`), true);
    assert.equal(prepared.has(`batch-row-${INQUIRY_DRAFT_BATCH_LIMIT}`), false);
});

test('prepareInquiryDraft uses detected message language when it differs from the form UI language', async () => {
    const { repositories } = createFakeRepositories();

    const trOnRu = await prepareInquiryDraft(repositories, null, {
        id: 'inq-tr-on-ru',
        language: 'ru',
        message: 'Merhaba, başvuru türünü ilk başvuru olarak düzeltebilir misiniz?',
        phone: '+90 555 010 00 00'
    });
    assert.equal(trOnRu.kind, 'ready');
    assert.equal(trOnRu.reason, 'topic_type_immutable');
    assert.ok(trOnRu.text.startsWith('Merhaba,'));
    assert.ok(trOnRu.text.includes('başvuru türü'));

    const enOnTr = await prepareInquiryDraft(repositories, null, {
        id: 'inq-en-on-tr',
        language: 'tr',
        message: 'I already submitted my document today and want to confirm if anything else is needed',
        phone: '+90 555 010 00 01'
    });
    assert.equal(enOnTr.kind, 'partial');
    assert.equal(enOnTr.reason, 'no_identifier');
    assert.ok(enOnTr.text.startsWith('Hello,'));
    assert.ok(enOnTr.text.includes('Track my application'));
});

test('prepareInquiryDraft passes updated_at from phone lookup so migration-date inquiries include the forwarding date', async () => {
    const { repositories } = createFakeRepositories({
        phoneHits: [{
            source: 'online',
            id: 'app-mig-date',
            reference_number: 'ITU-23AB-45CD',
            status: 'sent_to_migration',
            updated_at: '2026-11-20 10:00:00'
        }]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        id: 'inq-mig-date',
        language: 'tr',
        message: 'Başvurum hangi tarihte göç idaresine iletildi öğrenmek istiyorum',
        phone: '+90 555 010 23 45'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_migration');
    assert.ok(result.text.includes('20.11.2026 tarihinde'));
});

function phoneRow(id, firstName, lastName, status) {
    return {
        source: 'online',
        id,
        reference_number: null,
        status,
        updated_at: '2026-11-20T10:00:00.000Z',
        first_name: firstName,
        last_name: lastName
    };
}

const SHARED_PHONE_INQUIRY = Object.freeze({
    language: 'en',
    message: 'When will my application be completed?',
    phone: '+90 555 010 23 45'
});

test('prepareInquiryDraft narrows shared-phone hits by the inquiry name and exposes application_id', async () => {
    const { repositories, saveCalls } = createFakeRepositories({
        phoneHits: [
            phoneRow('app-other', 'Veli', 'Demir', 'under_review'),
            phoneRow('app-self', 'Ali', 'Yilmaz', 'submitted')
        ]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        ...SHARED_PHONE_INQUIRY,
        id: 'inq-shared-name',
        first_name: 'ALİ',
        last_name: 'Yılmaz'
    });

    assert.equal(result.kind, 'ready');
    assert.equal(result.reason, 'status_review');
    assert.equal(result.application_id, 'app-self');
    assert.equal(result.match_source, 'phone');
    assert.equal(saveCalls[0].applicationId, 'app-self');
});

test('prepareInquiryDraft tolerates a one-letter name typo and name-token order when narrowing by phone', async () => {
    const { repositories } = createFakeRepositories({
        phoneHits: [
            phoneRow('app-other', 'Veli', 'Demir', 'under_review'),
            phoneRow('app-self', 'Ali Can', 'Yilmaz', 'submitted')
        ]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        ...SHARED_PHONE_INQUIRY,
        id: 'inq-shared-typo',
        first_name: 'Ali',
        last_name: 'Yilmas'
    });

    assert.equal(result.application_id, 'app-self');
});

test('prepareInquiryDraft picks the single non-draft record when the same person has drafts and one submitted application', async () => {
    const { repositories } = createFakeRepositories({
        phoneHits: [
            phoneRow('app-draft-1', 'Ali', 'Yilmaz', 'draft'),
            phoneRow('app-live', 'Ali', 'Yilmaz', 'sent_to_migration'),
            phoneRow('app-draft-2', 'Ali', 'Yilmaz', 'draft')
        ]
    });

    const result = await prepareInquiryDraft(repositories, null, {
        ...SHARED_PHONE_INQUIRY,
        id: 'inq-shared-drafts',
        first_name: 'Ali',
        last_name: 'Yilmaz'
    });

    assert.equal(result.application_id, 'app-live');
    assert.equal(result.reason, 'status_migration');
});

test('prepareInquiryDraft stays ambiguous when shared-phone hits remain multiple distinct active records', async () => {
    const sameNameTwoActive = createFakeRepositories({
        phoneHits: [
            phoneRow('app-a', 'Ali', 'Yilmaz', 'submitted'),
            phoneRow('app-b', 'Ali', 'Yilmaz', 'under_review')
        ]
    });
    const first = await prepareInquiryDraft(sameNameTwoActive.repositories, null, {
        ...SHARED_PHONE_INQUIRY, id: 'inq-amb-1', first_name: 'Ali', last_name: 'Yilmaz'
    });
    assert.equal(first.reason, 'ambiguous_match');
    assert.equal(first.application_id, null);

    const differentPeople = createFakeRepositories({
        phoneHits: [
            phoneRow('app-c', 'Veli', 'Demir', 'submitted'),
            phoneRow('app-d', 'Ayse', 'Kaya', 'draft')
        ]
    });
    const second = await prepareInquiryDraft(differentPeople.repositories, null, {
        ...SHARED_PHONE_INQUIRY, id: 'inq-amb-2', first_name: 'Ali', last_name: 'Yilmaz'
    });
    assert.equal(second.reason, 'ambiguous_match');
    assert.equal(second.application_id, null);
});

test('prepareInquiryDraft auto-fills manual drafts with AI suggestion and falls back to 5-language safe text on error or missing AI', async () => {
    const aiInputs = [];
    const { repositories } = createFakeRepositories({
        phoneHits: [
            phoneRow('app-a', 'Ali', 'Yilmaz', 'submitted'),
            phoneRow('app-b', 'Ali', 'Yilmaz', 'under_review')
        ]
    });

    const aiFilled = await prepareInquiryDraft(
        repositories,
        null,
        {
            ...SHARED_PHONE_INQUIRY,
            id: 'inq-manual-ai',
            language: 'tr',
            message: 'Evraklarım ne durumda?'
        },
        {
            suggestAi: async (payload) => {
                aiInputs.push(payload);
                return 'Başvurunuzu inceleyebilmemiz için lütfen öğrenci numaranızı paylaşın.';
            }
        }
    );

    assert.equal(aiFilled.kind, 'manual');
    assert.equal(aiFilled.reason, 'ambiguous_match');
    assert.equal(hasEmptyInquiryDraftBody(aiFilled.text), false);
    assert.ok(aiFilled.text.includes('Başvurunuzu inceleyebilmemiz için lütfen öğrenci numaranızı paylaşın.'));
    assert.equal(aiInputs.length, 1);
    assert.equal(aiInputs[0].applicationId, null);
    assert.equal(aiInputs[0].language, 'tr');

    const languageSamples = {
        tr: 'Evraklarım ne durumda?',
        en: 'Where is my residence permit application?',
        ru: 'Когда будет готов мой вид на жительство?',
        tk: 'Meniň arzam haçan taýýar bolar?',
        ar: 'ما هي حالة طلب الإقامة الخاص بي؟'
    };
    for (const [lang, msg] of Object.entries(languageSamples)) {
        const fallbackResult = await prepareInquiryDraft(
            repositories,
            null,
            {
                ...SHARED_PHONE_INQUIRY,
                id: `inq-manual-fallback-${lang}`,
                language: lang,
                message: msg
            },
            {
                suggestAi: async () => {
                    throw new Error('Workers AI unavailable');
                }
            }
        );
        assert.equal(fallbackResult.kind, 'manual');
        assert.equal(hasEmptyInquiryDraftBody(fallbackResult.text), false);
        assert.ok(
            fallbackResult.text.includes(MANUAL_INQUIRY_FALLBACK_TEXTS[lang]),
            `expected ${lang} fallback body in manual draft`
        );
    }
});

test('ensureInquiryDrafts refreshes legacy empty manual drafts and caps automatic AI calls per batch', async () => {
    const { repositories } = createFakeRepositories({
        phoneHits: [
            phoneRow('app-a', 'Ali', 'Yilmaz', 'submitted'),
            phoneRow('app-b', 'Ali', 'Yilmaz', 'under_review')
        ]
    });
    const nowMs = Date.parse('2026-12-31T10:00:00.000Z');
    const freshIso = '2026-12-31T09:55:00.000Z';

    const rows = [
        {
            ...SHARED_PHONE_INQUIRY,
            id: 'inq-legacy-empty',
            status: 'new',
            reply_draft_kind: 'manual',
            reply_draft_text: 'Merhaba,\n«Soru»\n\n\n\nAnlayışınız için teşekkür ederiz.',
            reply_draft_generated_at: freshIso
        },
        {
            ...SHARED_PHONE_INQUIRY,
            id: 'inq-already-filled',
            status: 'new',
            reply_draft_kind: 'manual',
            reply_draft_text: 'Merhaba,\n«Soru»\n\nHazır AI önerisi.\n\nAnlayışınız için teşekkür ederiz.',
            reply_draft_generated_at: freshIso
        },
        ...Array.from({ length: INQUIRY_AUTO_AI_BATCH_LIMIT }, (_, index) => ({
            ...SHARED_PHONE_INQUIRY,
            id: `inq-manual-${index + 1}`,
            status: 'new',
            reply_draft_generated_at: null
        }))
    ];

    let aiCallCount = 0;
    const prepared = await ensureInquiryDrafts(repositories, null, rows, nowMs, {
        suggestAi: async () => {
            aiCallCount += 1;
            return `AI önerisi #${aiCallCount}`;
        }
    });

    assert.equal(prepared.has('inq-already-filled'), false, 'filled fresh manual draft is not regenerated');
    assert.equal(prepared.has('inq-legacy-empty'), true, 'legacy empty manual draft is refreshed immediately');
    assert.equal(aiCallCount, INQUIRY_AUTO_AI_BATCH_LIMIT, 'auto AI calls are capped per list batch');

    const overflowDraft = prepared.get(`inq-manual-${INQUIRY_AUTO_AI_BATCH_LIMIT}`);
    assert.ok(overflowDraft);
    assert.equal(hasEmptyInquiryDraftBody(overflowDraft.text), false);
    assert.ok(overflowDraft.text.includes(MANUAL_INQUIRY_FALLBACK_TEXTS.en));
});
