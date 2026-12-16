import assert from 'node:assert/strict';
import test from 'node:test';
import {
    evaluateFuzzyNameMatch,
    extractPhoneSearchDigits,
    fastLevenshtein,
    hasFuzzyNameQuery,
    rankSimilarNameMatches
} from '../src/shared/fuzzyNameMatch.js';

test('exact substring matches score 100 regardless of Turkish letters and case', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Ayşe Demir', 'ayse'), { isMatch: true, isExact: true, score: 100 });
    assert.deepEqual(evaluateFuzzyNameMatch('ŞAHİN Çağlar', 'sahin'), { isMatch: true, isExact: true, score: 100 });
});

test('punctuation is ignored: hyphen, apostrophe, and dot match a space-separated name', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Al Hasan', 'Al-Hasan'), { isMatch: true, isExact: true, score: 100 });
    assert.deepEqual(evaluateFuzzyNameMatch('Al-Hasan', 'Al Hasan'), { isMatch: true, isExact: true, score: 100 });
    assert.deepEqual(evaluateFuzzyNameMatch("O'Neil Ann", "O'Neil"), { isMatch: true, isExact: true, score: 100 });
});

test('a one-letter typo in a long token still matches as similar (Muhammed vs Mohammed)', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Mohammed Yusuf', 'Muhammed'), { isMatch: true, isExact: false, score: 70 });
});

test('a one-letter typo in a short token still matches as similar (Yusuf vs Yusup)', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Yusup Ali', 'Yusuf'), { isMatch: true, isExact: false, score: 70 });
});

test('each typo costs points, so two typos score lower than one', () => {
    const oneTypo = evaluateFuzzyNameMatch('Muhammed Yusuf', 'Mohammed Yusuf');
    const twoTypos = evaluateFuzzyNameMatch('Muhammed Yusup', 'Mohammed Yusuf');
    assert.equal(oneTypo.score, 70);
    assert.equal(twoTypos.score, 55);
    assert.equal(twoTypos.isMatch, true);
});

test('short query tokens (under 3 letters) require an exact token and never fuzzy-match', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Ali Kemal', 'Ax Kemal'), { isMatch: false, isExact: false, score: 0 });
});

test('queries under 3 characters and queries without letter tokens never match', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Ali Veli', 'Al'), { isMatch: false, isExact: false, score: 0 });
    assert.deepEqual(evaluateFuzzyNameMatch('Ali Veli', '532 123'), { isMatch: false, isExact: false, score: 0 });
});

test('a query token that matches no name token rejects the whole candidate', () => {
    assert.deepEqual(evaluateFuzzyNameMatch('Ali Veli', 'Ali Kemal'), { isMatch: false, isExact: false, score: 0 });
});

test('fastLevenshtein returns the true distance within the band and maxDist + 1 beyond it', () => {
    assert.equal(fastLevenshtein('muhammed', 'mohammed', 2), 1);
    assert.equal(fastLevenshtein('kitten', 'sitting', 3), 3);
    assert.equal(fastLevenshtein('abc', 'xyzuvw', 2), 3);
});

test('hasFuzzyNameQuery needs 3+ folded characters and at least one letter token', () => {
    assert.equal(hasFuzzyNameQuery('Muhammed'), true);
    assert.equal(hasFuzzyNameQuery('ab'), false);
    assert.equal(hasFuzzyNameQuery('532 123 45 67'), false);
    assert.equal(hasFuzzyNameQuery('ITU-2026-1003'), true);
});

test('extractPhoneSearchDigits keeps the trailing 10 digits for any phone format', () => {
    assert.equal(extractPhoneSearchDigits('+90 532 123 45 67'), '5321234567');
    assert.equal(extractPhoneSearchDigits('05321234567'), '5321234567');
    assert.equal(extractPhoneSearchDigits('532 123 45 67'), '5321234567');
});

test('extractPhoneSearchDigits ignores queries that contain letters or have too few or too many digits', () => {
    assert.equal(extractPhoneSearchDigits('Tel 0532 123 45 67'), '');
    assert.equal(extractPhoneSearchDigits('12345'), '');
    assert.equal(extractPhoneSearchDigits('1234567890123456'), '');
});

test('rankSimilarNameMatches orders by score, then most recent update, then id', () => {
    const rows = [
        { id: 'y', first_name: 'Muhammed', last_name: 'Yusuf', updated_at: '2026-01-02' },
        { id: 'z', first_name: 'Muhammed', last_name: 'Yusup', updated_at: '2026-01-03' },
        { id: 'w', first_name: 'Ali', last_name: 'Veli', updated_at: '2026-01-04' },
        { id: 'v', first_name: 'Muhammed', last_name: 'Yusuf', updated_at: '2026-01-05' }
    ];
    const ranked = rankSimilarNameMatches(rows, 'Mohammed Yusuf');
    assert.deepEqual(ranked.map((match) => match.id), ['v', 'y', 'z']);
    assert.deepEqual(ranked.map((match) => match.score), [70, 70, 55]);
});
