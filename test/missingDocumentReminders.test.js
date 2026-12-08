import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { buildReminderDueSqlPredicate } from '../src/server/repositories/d1/missingDocumentsReader.js';
import {
    REMINDER_MARKS,
    computeMissingDocumentReminder,
    getReminderDueCutoffUtc,
    getReminderDueCutoffsUtc,
    toIstanbulCalendarDate
} from '../src/shared/missingDocumentReminders.js';

function addDaysIso(baseIso, days) {
    return new Date(Date.parse(baseIso) + days * 24 * 60 * 60 * 1000).toISOString();
}

test('computeMissingDocumentReminder evaluates marks counted from openedAt across 0/1/2/3/6/7/13/14/29/30/45 days', () => {
    assert.deepEqual(REMINDER_MARKS, [1, 3, 7, 14, 30]);
    const openedAt = '2026-11-01T10:00:00.000Z'; // 2026-11-01 13:00 Europe/Istanbul

    const cases = [
        { days: 0, dueMark: null, nextMark: 1 },
        { days: 1, dueMark: 1, nextMark: 3 },
        { days: 2, dueMark: 1, nextMark: 3 },
        { days: 3, dueMark: 3, nextMark: 7 },
        { days: 6, dueMark: 3, nextMark: 7 },
        { days: 7, dueMark: 7, nextMark: 14 },
        { days: 13, dueMark: 7, nextMark: 14 },
        { days: 14, dueMark: 14, nextMark: 30 },
        { days: 29, dueMark: 14, nextMark: 30 },
        { days: 30, dueMark: 30, nextMark: null },
        { days: 45, dueMark: 30, nextMark: null }
    ];

    for (const expected of cases) {
        const result = computeMissingDocumentReminder({
            isOpen: true,
            openedAt,
            lastMessageAt: openedAt,
            now: addDaysIso(openedAt, expected.days)
        });
        assert.deepEqual(result, {
            dueMark: expected.dueMark,
            nextMark: expected.nextMark,
            daysSince: expected.days
        }, `day ${expected.days}`);
    }
});

test('computeMissingDocumentReminder uses Europe/Istanbul calendar boundaries', () => {
    // 2026-12-07T20:59:59.000Z is 2026-12-07 23:59:59 in Europe/Istanbul
    // 2026-12-07T21:00:01.000Z is 2026-12-08 00:00:01 in Europe/Istanbul
    assert.equal(toIstanbulCalendarDate('2026-12-07T20:59:59.000Z'), '2026-12-07');
    assert.equal(toIstanbulCalendarDate('2026-12-07T21:00:01.000Z'), '2026-12-08');

    const acrossMidnight = computeMissingDocumentReminder({
        isOpen: true,
        openedAt: '2026-12-07T20:59:59.000Z',
        lastMessageAt: '2026-12-07T20:59:59.000Z',
        now: '2026-12-07T21:00:01.000Z'
    });
    assert.deepEqual(acrossMidnight, { dueMark: 1, nextMark: 3, daysSince: 1 });

    // Resending right after Istanbul midnight (same calendar day as day 1 mark) handles day 1 even though < 24h elapsed.
    const handledAfterMidnight = computeMissingDocumentReminder({
        isOpen: true,
        openedAt: '2026-12-07T20:59:59.000Z',
        lastMessageAt: '2026-12-07T21:00:00.000Z',
        now: '2026-12-08T10:00:00.000Z'
    });
    assert.deepEqual(handledAfterMidnight, { dueMark: null, nextMark: 3, daysSince: 1 });

    const sameIstanbulDay = computeMissingDocumentReminder({
        isOpen: true,
        openedAt: '2026-12-07T21:05:00.000Z',
        lastMessageAt: '2026-12-07T21:05:00.000Z',
        now: '2026-12-08T18:00:00.000Z'
    });
    assert.deepEqual(sameIstanbulDay, { dueMark: null, nextMark: 1, daysSince: 0 });

    const cutoff = getReminderDueCutoffUtc('2026-12-08T14:00:00.000Z');
    assert.equal(cutoff, '2026-12-07T21:00:00.000Z');
    assert.ok('2026-12-07T20:59:59.000Z' < cutoff);
    assert.ok(!('2026-12-07T21:05:00.000Z' < cutoff));

    const cutoffs = getReminderDueCutoffsUtc('2026-12-08T14:00:00.000Z');
    assert.deepEqual(cutoffs, {
        1: '2026-12-07T21:00:00.000Z',
        3: '2026-12-05T21:00:00.000Z',
        7: '2026-12-01T21:00:00.000Z',
        14: '2026-11-24T21:00:00.000Z',
        30: '2026-11-08T21:00:00.000Z'
    });
});

test('sending at/after a mark handles that mark on the openedAt schedule, day-30 handled ends reminders, closed cases never remind', () => {
    const openedAt = '2026-11-01T09:00:00.000Z';

    // Resend on day 1 handles day 1; day 2 stays quiet; day 3 becomes due on schedule from openedAt.
    const day1 = addDaysIso(openedAt, 1);
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day1, now: day1 }),
        { dueMark: null, nextMark: 3, daysSince: 1 }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day1, now: addDaysIso(openedAt, 2) }),
        { dueMark: null, nextMark: 3, daysSince: 2 }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day1, now: addDaysIso(openedAt, 3) }),
        { dueMark: 3, nextMark: 7, daysSince: 3 }
    );

    // Resend on day 2 handles day 1 only; day 3 still becomes due on day 3.
    const day2 = addDaysIso(openedAt, 2);
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day2, now: addDaysIso(openedAt, 3) }),
        { dueMark: 3, nextMark: 7, daysSince: 3 }
    );

    // Resend on day 5 handles day 3; day 6 is quiet; day 7 is due.
    const day5 = addDaysIso(openedAt, 5);
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day5, now: addDaysIso(openedAt, 6) }),
        { dueMark: null, nextMark: 7, daysSince: 6 }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day5, now: addDaysIso(openedAt, 7) }),
        { dueMark: 7, nextMark: 14, daysSince: 7 }
    );

    // Day-30 handled -> no further reminders at day 30 or day 45.
    const day30 = addDaysIso(openedAt, 30);
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day30, now: day30 }),
        { dueMark: null, nextMark: null, daysSince: 30 }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day30, now: addDaysIso(openedAt, 45) }),
        { dueMark: null, nextMark: null, daysSince: 45 }
    );

    // Day-30 never handled (last message on day 14) -> stays due at day 30 and day 45.
    const day14 = addDaysIso(openedAt, 14);
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day14, now: day30 }),
        { dueMark: 30, nextMark: null, daysSince: 30 }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: true, openedAt, lastMessageAt: day14, now: addDaysIso(openedAt, 45) }),
        { dueMark: 30, nextMark: null, daysSince: 45 }
    );

    // Closed case always returns nulls.
    assert.deepEqual(
        computeMissingDocumentReminder({ isOpen: false, openedAt, lastMessageAt: openedAt, now: addDaysIso(openedAt, 7) }),
        { dueMark: null, nextMark: null, daysSince: null }
    );
    assert.deepEqual(
        computeMissingDocumentReminder({ closedAt: '2026-11-05T10:00:00.000Z', openedAt, lastMessageAt: openedAt, now: addDaysIso(openedAt, 7) }),
        { dueMark: null, nextMark: null, daysSince: null }
    );
});

test('SQL reminder=due predicate and computeMissingDocumentReminder agree across all marks, resends, midnight edges, and closed cases', () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
        CREATE TABLE missing_document_cases (
            id TEXT PRIMARY KEY,
            record_kind TEXT NOT NULL,
            record_id TEXT NOT NULL,
            opened_at TEXT NOT NULL,
            closed_at TEXT,
            last_message_at TEXT NOT NULL
        );
    `);

    const insert = sqlite.prepare(`
        INSERT INTO missing_document_cases (id, record_kind, record_id, opened_at, closed_at, last_message_at)
        VALUES (?, 'online', ?, ?, ?, ?)
    `);

    const nowReference = '2026-12-16T10:00:00.000Z'; // 2026-12-16 13:00 Europe/Istanbul
    const daysGrid = [0, 1, 2, 3, 6, 7, 13, 14, 29, 30, 45];
    const messageOffsets = [0, 1, 2, 3, 6, 7, 13, 14, 29, 30, 35];
    const fixtures = [];

    for (const daysSinceOpened of daysGrid) {
        const openedAt = addDaysIso(nowReference, -daysSinceOpened);
        for (const msgOffset of messageOffsets) {
            if (msgOffset > daysSinceOpened) continue;
            const id = `d${daysSinceOpened}-m${msgOffset}`;
            const lastMessageAt = addDaysIso(openedAt, msgOffset);
            fixtures.push({ id, openedAt, closedAt: null, lastMessageAt });
            insert.run(id, id, openedAt, null, lastMessageAt);
        }
    }

    // Istanbul midnight edge cases relative to 2026-12-16 (todayStartUtc = 2026-12-15T21:00:00.000Z):
    const edgeFixtures = [
        // Opened 2026-12-15 23:59:59 Istanbul (day 1), no resend -> due
        {
            id: 'edge-day1-unhandled',
            openedAt: '2026-12-15T20:59:59.000Z',
            closedAt: null,
            lastMessageAt: '2026-12-15T20:59:59.000Z'
        },
        // Opened 2026-12-15 23:59:59 Istanbul (day 1), resent 2026-12-16 00:00:01 Istanbul -> handled
        {
            id: 'edge-day1-handled-midnight',
            openedAt: '2026-12-15T20:59:59.000Z',
            closedAt: null,
            lastMessageAt: '2026-12-15T21:00:01.000Z'
        },
        // Opened 2026-12-16 00:00:01 Istanbul (day 0) -> not due
        {
            id: 'edge-day0-after-midnight',
            openedAt: '2026-12-15T21:00:01.000Z',
            closedAt: null,
            lastMessageAt: '2026-12-15T21:00:01.000Z'
        },
        // Opened 2026-12-13 23:59:59 Istanbul (day 3), resent 2026-12-15 23:59:59 Istanbul (day 2) -> due (mark 3)
        {
            id: 'edge-day3-msg-day2-late',
            openedAt: '2026-12-13T20:59:59.000Z',
            closedAt: null,
            lastMessageAt: '2026-12-15T20:59:59.000Z'
        },
        // Opened 2026-12-13 23:59:59 Istanbul (day 3), resent 2026-12-16 00:00:00 Istanbul (day 3) -> handled
        {
            id: 'edge-day3-msg-day3-midnight',
            openedAt: '2026-12-13T20:59:59.000Z',
            closedAt: null,
            lastMessageAt: '2026-12-15T21:00:00.000Z'
        },
        // Closed case at day 30 -> never due
        {
            id: 'edge-closed-day30',
            openedAt: addDaysIso(nowReference, -30),
            closedAt: addDaysIso(nowReference, -2),
            lastMessageAt: addDaysIso(nowReference, -30)
        }
    ];
    for (const fixture of edgeFixtures) {
        fixtures.push(fixture);
        insert.run(fixture.id, fixture.id, fixture.openedAt, fixture.closedAt, fixture.lastMessageAt);
    }

    const predicate = buildReminderDueSqlPredicate('mdc', nowReference);
    const sqlDueIds = sqlite.prepare(`
        SELECT mdc.id
        FROM missing_document_cases AS mdc
        WHERE mdc.record_kind = 'online'
          AND mdc.closed_at IS NULL
          AND ${predicate.sql}
        ORDER BY mdc.id
    `).all(...predicate.bindings).map((row) => row.id);

    const jsDueIds = fixtures
        .filter((fixture) => computeMissingDocumentReminder({
            closedAt: fixture.closedAt,
            openedAt: fixture.openedAt,
            lastMessageAt: fixture.lastMessageAt,
            now: nowReference
        }).dueMark !== null)
        .map((fixture) => fixture.id)
        .sort();

    assert.ok(jsDueIds.length > 0, 'expected non-empty due fixture set');
    assert.deepEqual(sqlDueIds, jsDueIds);
});
