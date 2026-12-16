import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    ACADEMIC_TERM_PATTERN,
    compareAcademicTermsAsc,
    compareAcademicTermsDesc,
    deriveAcademicTermFromDate,
    formatAcademicTermLabel,
    isValidAcademicTerm,
    listSelectableAcademicTerms,
    parseAcademicTerm
} from '../src/shared/academicTerm.js';

test('canonical pattern accepts only lowercase fall and spring codes with four-digit years', () => {
    assert.equal(ACADEMIC_TERM_PATTERN.test('2026-2027-fall'), true);
    assert.equal(ACADEMIC_TERM_PATTERN.test('2026-2027-spring'), true);
    assert.equal(ACADEMIC_TERM_PATTERN.test('2026-2027-summer'), false);
    assert.equal(ACADEMIC_TERM_PATTERN.test('2026-2027-Fall'), false);
    assert.equal(ACADEMIC_TERM_PATTERN.test('26-27-fall'), false);
    assert.equal(ACADEMIC_TERM_PATTERN.test('2026-2027-fall\n'), false);
});

test('isValidAcademicTerm accepts canonical consecutive terms from 2020 through 2099 starts', () => {
    assert.equal(isValidAcademicTerm('2026-2027-fall'), true);
    assert.equal(isValidAcademicTerm('2026-2027-spring'), true);
    assert.equal(isValidAcademicTerm('2027-2028-fall'), true);
    assert.equal(isValidAcademicTerm('2020-2021-spring'), true, 'lower boundary');
    assert.equal(isValidAcademicTerm('2099-2100-fall'), true, 'upper boundary');
});

test('isValidAcademicTerm rejects malformed, non-consecutive, and out-of-range codes', () => {
    assert.equal(isValidAcademicTerm('2026-2028-fall'), false, 'end year is not start plus one');
    assert.equal(isValidAcademicTerm('2026-2026-spring'), false, 'end year equals start year');
    assert.equal(isValidAcademicTerm('2019-2020-fall'), false, 'start before 2020');
    assert.equal(isValidAcademicTerm('2100-2101-fall'), false, 'start after 2099');
    assert.equal(isValidAcademicTerm('2026-2027-summer'), false);
    assert.equal(isValidAcademicTerm('2026-2027'), false);
    assert.equal(isValidAcademicTerm(' 2026-2027-fall'), false);
    assert.equal(isValidAcademicTerm('2026-2027-FALL'), false);
    assert.equal(isValidAcademicTerm(''), false);
    assert.equal(isValidAcademicTerm(null), false);
    assert.equal(isValidAcademicTerm(undefined), false);
    assert.equal(isValidAcademicTerm(20262027), false);
});

test('parseAcademicTerm returns structured parts for valid codes and null otherwise', () => {
    assert.deepEqual(parseAcademicTerm('2026-2027-spring'), {
        startYear: 2026,
        endYear: 2027,
        season: 'spring',
        code: '2026-2027-spring'
    });
    assert.deepEqual(parseAcademicTerm('2027-2028-fall'), {
        startYear: 2027,
        endYear: 2028,
        season: 'fall',
        code: '2027-2028-fall'
    });
    assert.equal(parseAcademicTerm('2026-2028-fall'), null);
    assert.equal(parseAcademicTerm('nonsense'), null);
    assert.equal(parseAcademicTerm(null), null);
});

test('spring starts on January 11 and the Jan 10 / Jan 11 boundary switches terms', () => {
    assert.equal(deriveAcademicTermFromDate('2027-01-10'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2027-01-11'), '2026-2027-spring');
    assert.equal(deriveAcademicTermFromDate('2027-01-15'), '2026-2027-spring', 'master intake date');
});

test('fall covers January 1 through January 10 of the year that ends the term', () => {
    assert.equal(deriveAcademicTermFromDate('2027-01-01'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2027-01-05'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2027-01-10'), '2026-2027-fall');
});

test('spring runs through June 30 and the Jun 30 / Jul 1 boundary switches terms', () => {
    assert.equal(deriveAcademicTermFromDate('2027-06-30'), '2026-2027-spring');
    assert.equal(deriveAcademicTermFromDate('2027-07-01'), '2027-2028-fall');
    assert.equal(deriveAcademicTermFromDate('2026-06-30'), '2025-2026-spring');
    assert.equal(deriveAcademicTermFromDate('2026-07-01'), '2026-2027-fall');
});

test('fall covers July 1 through December 31 of the starting year', () => {
    assert.equal(deriveAcademicTermFromDate('2026-07-01'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2026-12-16'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2026-12-31'), '2026-2027-fall');
});

test('date-only strings are read as calendar dates without timezone shifts', () => {
    assert.equal(deriveAcademicTermFromDate('2026-12-16'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2027-02-28'), '2026-2027-spring');
    assert.equal(deriveAcademicTermFromDate('2028-02-29'), '2027-2028-spring', 'leap day');
});

test('Date instants are converted to the Istanbul calendar day (UTC+3)', () => {
    // 21:00 UTC on Jan 10 is midnight on Jan 11 in Istanbul: the spring term starts.
    assert.equal(deriveAcademicTermFromDate(new Date('2027-01-10T21:00:00.000Z')), '2026-2027-spring');
    // One millisecond earlier is still 23:59:59.999 on Jan 10 in Istanbul.
    assert.equal(deriveAcademicTermFromDate(new Date('2027-01-10T20:59:59.999Z')), '2026-2027-fall');
    // Jun 30 late evening UTC is already Jul 1 in Istanbul: the fall term starts.
    assert.equal(deriveAcademicTermFromDate(new Date('2027-06-30T21:00:00.000Z')), '2027-2028-fall');
    assert.equal(deriveAcademicTermFromDate(new Date('2027-06-30T20:59:59.999Z')), '2026-2027-spring');
});

test('ISO timestamp strings are converted to the Istanbul calendar day', () => {
    assert.equal(deriveAcademicTermFromDate('2027-01-10T21:30:00.000Z'), '2026-2027-spring');
    assert.equal(deriveAcademicTermFromDate('2027-01-10T21:00:00.000Z'), '2026-2027-spring');
    assert.equal(deriveAcademicTermFromDate('2027-01-10T20:59:59.999Z'), '2026-2027-fall');
    assert.equal(deriveAcademicTermFromDate('2027-01-11T02:59:00+03:00'), '2026-2027-spring', 'explicit offset');
    assert.equal(deriveAcademicTermFromDate('2027-01-10T23:30:00-05:00'), '2026-2027-spring', 'explicit offset crossing into Istanbul Jan 11');
});

test('invalid inputs derive no term', () => {
    assert.equal(deriveAcademicTermFromDate('2027-02-30'), null, 'impossible calendar day');
    assert.equal(deriveAcademicTermFromDate('2027-13-01'), null, 'impossible month');
    assert.equal(deriveAcademicTermFromDate('2027-00-10'), null);
    assert.equal(deriveAcademicTermFromDate('2027-01-10T21:00:00'), null, 'timestamp without zone is ambiguous');
    assert.equal(deriveAcademicTermFromDate('2027-01-10T25:00:00Z'), null, 'impossible hour');
    assert.equal(deriveAcademicTermFromDate('not-a-date'), null);
    assert.equal(deriveAcademicTermFromDate(''), null);
    assert.equal(deriveAcademicTermFromDate(new Date('invalid')), null);
    assert.equal(deriveAcademicTermFromDate(null), null);
    assert.equal(deriveAcademicTermFromDate(1798848000000), null, 'epoch numbers are not accepted');
});

test('derived terms outside the supported 2020–2099 start years are not returned', () => {
    assert.equal(deriveAcademicTermFromDate('2019-12-31'), null);
    assert.equal(deriveAcademicTermFromDate('2020-01-05'), null, 'fall 2019 is out of range');
    assert.equal(deriveAcademicTermFromDate('2020-01-11'), null, 'spring 2019 is out of range');
    assert.equal(deriveAcademicTermFromDate('2020-07-01'), '2020-2021-fall', 'lower boundary is supported');
    assert.equal(deriveAcademicTermFromDate('2099-07-01'), '2099-2100-fall', 'upper boundary is supported');
    assert.equal(deriveAcademicTermFromDate('2100-07-01'), null, 'fall 2100 is out of range');
});

test('deriveAcademicTermFromDate defaults to the current instant', () => {
    assert.equal(isValidAcademicTerm(deriveAcademicTermFromDate()), true);
});

test('labels are localized for all five supported locales', () => {
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'tr'), '2026-2027 Güz');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'tr'), '2026-2027 Bahar');
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'en'), '2026-2027 Fall');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'en'), '2026-2027 Spring');
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'ru'), '2026-2027 Осень');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'ru'), '2026-2027 Весна');
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'tk'), '2026-2027 Güýz');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'tk'), '2026-2027 Ýaz');
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'ar'), '2026-2027 الخريف');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'ar'), '2026-2027 الربيع');
});

test('labels default to Turkish and fall back to Turkish for unknown locales', () => {
    assert.equal(formatAcademicTermLabel('2026-2027-fall'), '2026-2027 Güz');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'de'), '2026-2027 Bahar');
    assert.equal(formatAcademicTermLabel('2026-2027-fall', 'constructor'), '2026-2027 Güz');
    assert.equal(formatAcademicTermLabel('2026-2027-spring', 'EN-us'), '2026-2027 Spring', 'region subtag and case are normalized');
});

test('labels are empty strings for invalid terms', () => {
    assert.equal(formatAcademicTermLabel('2026-2028-fall', 'en'), '');
    assert.equal(formatAcademicTermLabel('garbage', 'tr'), '');
    assert.equal(formatAcademicTermLabel(null, 'tr'), '');
    assert.equal(formatAcademicTermLabel(undefined), '');
});

test('compareAcademicTermsDesc puts newer terms first, with spring before fall in the same start year', () => {
    const terms = ['2026-2027-fall', '2027-2028-fall', '2026-2027-spring', '2025-2026-spring'];
    assert.deepEqual([...terms].sort(compareAcademicTermsDesc), [
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall',
        '2025-2026-spring'
    ]);
});

test('compareAcademicTermsDesc returns a sign consistent with the ordering and zero for equal terms', () => {
    assert.ok(compareAcademicTermsDesc('2027-2028-fall', '2026-2027-spring') < 0);
    assert.ok(compareAcademicTermsDesc('2026-2027-fall', '2026-2027-spring') > 0);
    assert.equal(compareAcademicTermsDesc('2026-2027-fall', '2026-2027-fall'), 0);
});

test('compareAcademicTermsDesc sorts invalid entries after valid ones without throwing', () => {
    const terms = ['bogus', '2026-2027-fall', null, '2026-2027-spring', '2026-2028-fall'];
    assert.deepEqual([...terms].sort(compareAcademicTermsDesc), [
        '2026-2027-spring',
        '2026-2027-fall',
        'bogus',
        null,
        '2026-2028-fall'
    ]);
    assert.equal(compareAcademicTermsDesc('bogus', null), 0);
});

test('listSelectableAcademicTerms returns two terms either side of the reference term, newest first', () => {
    assert.deepEqual(listSelectableAcademicTerms('2026-12-16'), [
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall',
        '2025-2026-spring',
        '2025-2026-fall'
    ]);
});

test('listSelectableAcademicTerms uses the Istanbul term for the reference instant', () => {
    // 15 Jan 2027 is in the spring term, so the window is centred on 2026-2027-spring.
    assert.deepEqual(listSelectableAcademicTerms(new Date('2027-01-15T09:00:00.000Z')), [
        '2027-2028-spring',
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall',
        '2025-2026-spring'
    ]);
    // Just after the Istanbul midnight crossover on 10 Jan 2027 the fall term is still selected.
    assert.equal(listSelectableAcademicTerms(new Date('2027-01-10T20:59:59.999Z'))[2], '2026-2027-fall');
});

test('listSelectableAcademicTerms omits terms whose starts fall outside 2020–2099', () => {
    assert.deepEqual(listSelectableAcademicTerms('2020-07-01'), [
        '2021-2022-fall',
        '2020-2021-spring',
        '2020-2021-fall'
    ]);
    assert.deepEqual(listSelectableAcademicTerms('2099-07-01'), [
        '2099-2100-spring',
        '2099-2100-fall',
        '2098-2099-spring',
        '2098-2099-fall'
    ]);
});

test('listSelectableAcademicTerms merges valid existing terms once and ignores invalid ones', () => {
    const terms = listSelectableAcademicTerms('2026-12-16', [
        '2030-2031-spring',
        '2026-2027-fall',
        '2026-2028-fall',
        'bogus',
        null,
        '2030-2031-spring'
    ]);
    assert.deepEqual(terms, [
        '2030-2031-spring',
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall',
        '2025-2026-spring',
        '2025-2026-fall'
    ]);
    assert.equal(new Set(terms).size, terms.length);
});

test('listSelectableAcademicTerms returns only valid existing terms when the reference date is invalid', () => {
    assert.deepEqual(listSelectableAcademicTerms('2027-02-30', ['2026-2027-fall', 'bogus']), ['2026-2027-fall']);
    assert.deepEqual(listSelectableAcademicTerms(new Date('invalid')), []);
});

test('listSelectableAcademicTerms tolerates a non-array existingTerms value', () => {
    assert.deepEqual(listSelectableAcademicTerms('2026-12-16', '2026-2027-fall'), listSelectableAcademicTerms('2026-12-16'));
});

test('listSelectableAcademicTerms always returns unique valid terms sorted newest first', () => {
    const terms = listSelectableAcademicTerms(new Date(), ['2026-2027-spring', '2026-2027-spring']);
    assert.ok(terms.length >= 5);
    assert.equal(new Set(terms).size, terms.length);
    assert.ok(terms.every(isValidAcademicTerm));
    assert.deepEqual([...terms].sort(compareAcademicTermsDesc), terms);
});

test('listSelectableAcademicTerms with no past window lists the current term and three future terms, newest first', () => {
    assert.deepEqual(listSelectableAcademicTerms('2026-12-16', [], { pastCount: 0, futureCount: 3 }), [
        '2027-2028-spring',
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall'
    ]);
});

test('listSelectableAcademicTerms with no past window still keeps valid existing past terms and ignores invalid ones', () => {
    assert.deepEqual(listSelectableAcademicTerms('2026-12-16', ['2025-2026-spring', 'bogus'], { pastCount: 0, futureCount: 3 }), [
        '2027-2028-spring',
        '2027-2028-fall',
        '2026-2027-spring',
        '2026-2027-fall',
        '2025-2026-spring'
    ]);
});

test('compareAcademicTermsAsc puts older terms first, with fall before spring in the same start year', () => {
    const terms = ['2027-2028-spring', '2026-2027-spring', '2027-2028-fall', '2026-2027-fall'];
    assert.deepEqual([...terms].sort(compareAcademicTermsAsc), [
        '2026-2027-fall',
        '2026-2027-spring',
        '2027-2028-fall',
        '2027-2028-spring'
    ]);
});

test('compareAcademicTermsAsc returns a sign consistent with the ordering, zero for equal terms, and sorts invalid entries last', () => {
    assert.ok(compareAcademicTermsAsc('2026-2027-fall', '2026-2027-spring') < 0);
    assert.ok(compareAcademicTermsAsc('2026-2027-spring', '2027-2028-fall') < 0);
    assert.ok(compareAcademicTermsAsc('2027-2028-fall', '2026-2027-spring') > 0);
    assert.equal(compareAcademicTermsAsc('2026-2027-spring', '2026-2027-spring'), 0);
    assert.equal(compareAcademicTermsAsc('bogus', null), 0);
    assert.deepEqual(['bogus', '2027-2028-spring', null, '2026-2027-fall'].sort(compareAcademicTermsAsc), [
        '2026-2027-fall',
        '2027-2028-spring',
        'bogus',
        null
    ]);
});
