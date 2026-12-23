import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createD1Repositories } from '../src/server/repositories/d1/index.js';
import { readIstanbulDay } from '../src/server/domain/physical-tracking-policy.js';
import { createPortFixture, portRequest } from './physical-port-fixtures.js';

const YEAR = readIstanbulDay(new Date()).slice(2, 4);
const FIRST = `ITU-${YEAR}-2222222`;
const SECOND = `ITU-${YEAR}-3333333`;

// Code generation draws 16-byte blocks: the first code is all "2", every later one all "3".
function forceCodeSequence(t) {
    const original = crypto.getRandomValues.bind(crypto);
    let draws = 0;
    t.mock.method(crypto, 'getRandomValues', (array) => (
        array.length === 16 ? array.fill(draws++ === 0 ? 0 : 1) : original(array)
    ));
}

async function createOnlineDraft(context, studentNumber, referenceNumber) {
    const now = new Date().toISOString();
    return createD1Repositories(context.database).applications.createDraftWithSession({
        applicationId: crypto.randomUUID(), studentId: crypto.randomUUID(), studentNumber, applicationType: 'initial',
        studentEmail: 'unique@example.invalid', studentPhone: '+905550000101', sessionId: crypto.randomUUID(),
        tokenHash: crypto.randomUUID().replaceAll('-', '').repeat(2), expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        createdAt: now, auditEventId: crypto.randomUUID(), requestId: 'req_unique', accessCodeHash: 'a'.repeat(64), referenceNumber
    });
}

async function reserveInPerson(context) {
    const response = await portRequest(context, '/api/staff/physical-intakes/reference-reservations', {
        method: 'POST', cookie: context.staffCookie,
        json: { draft_id: crypto.randomUUID(), application_date: readIstanbulDay(new Date()), application_type: 'initial' }
    });
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
}

test('a new online application never receives a code already reserved for an in-person file', async (t) => {
    const context = await createPortFixture();
    context.environment.PHYSICAL_RECEIPTS_CREATE_ENABLED = 'true';
    forceCodeSequence(t);
    assert.equal((await reserveInPerson(context)).tracking_reference, FIRST);
    t.mock.restoreAll();
    forceCodeSequence(t);
    assert.equal((await createOnlineDraft(context, 'UNIQUE-1')).reference_number, SECOND);
});

test('a new in-person file never receives a code already given to an online application', async (t) => {
    const context = await createPortFixture();
    context.environment.PHYSICAL_RECEIPTS_CREATE_ENABLED = 'true';
    await createOnlineDraft(context, 'UNIQUE-2', FIRST);
    forceCodeSequence(t);
    assert.equal((await reserveInPerson(context)).tracking_reference, SECOND);
});
