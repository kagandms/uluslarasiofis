/**
 * Pure fuzzy name matching and phone-digit extraction for staff search.
 * Mirrors the Tebliğ-style tolerance in `src/ui/tebligatSearch.js`, but has no DOM dependencies,
 * so it runs in Cloudflare Workers and browser bundles alike.
 */
import { foldSearchText, searchTokens } from './searchFold.js';

const MIN_FUZZY_QUERY_LENGTH = 3;
const LETTER_PATTERN = /\p{L}/u;
const NO_MATCH = Object.freeze({ isMatch: false, isExact: false, score: 0 });

/**
 * Levenshtein distance with a band limit: returns `maxDist + 1` as soon as the distance is known to exceed `maxDist`.
 * @param {string} a First string.
 * @param {string} b Second string.
 * @param {number} [maxDist=2] Largest distance that still counts as a match.
 * @returns {number} Edit distance, or `maxDist + 1` when it exceeds `maxDist`.
 */
export function fastLevenshtein(a, b, maxDist = 2) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (la === 0) return lb;
    if (lb === 0) return la;

    let prev = new Int32Array(lb + 1);
    let curr = new Int32Array(lb + 1);

    for (let j = 0; j <= lb; j++) prev[j] = j;

    for (let i = 1; i <= la; i++) {
        curr[0] = i;
        let minInRow = curr[0];
        const ca = a.charCodeAt(i - 1);

        for (let j = 1; j <= lb; j++) {
            const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
            const ins = prev[j] + 1;
            const del = curr[j - 1] + 1;
            const sub = prev[j - 1] + cost;
            const val = ins < del ? (ins < sub ? ins : sub) : (del < sub ? del : sub);
            curr[j] = val;
            if (val < minInRow) minInRow = val;
        }

        if (minInRow > maxDist) return maxDist + 1;
        const tmp = prev;
        prev = curr;
        curr = tmp;
    }

    return prev[lb];
}

/**
 * Tells whether a raw search term is long enough and has a letter token, so fuzzy name matching applies.
 * @param {unknown} query Raw search text.
 * @returns {boolean} True when fuzzy name matching should run.
 */
export function hasFuzzyNameQuery(query) {
    const queryFolded = foldSearchText(query);
    if (queryFolded.length < MIN_FUZZY_QUERY_LENGTH) return false;
    return queryFolded.split(' ').some((token) => LETTER_PATTERN.test(token));
}

/**
 * Scores one full name against a query. Exact substring matches score 100; otherwise every query token
 * must match a distinct name token (exact, prefix of 3+ letters, or a small typo) to count as similar.
 * @param {string} fullName Candidate full name.
 * @param {string} query Raw search text.
 * @returns {{ isMatch: boolean, isExact: boolean, score: number }} Match result.
 */
export function evaluateFuzzyNameMatch(fullName, query) {
    const queryFolded = foldSearchText(query);
    if (!queryFolded || queryFolded.length < MIN_FUZZY_QUERY_LENGTH) return NO_MATCH;
    const queryTokens = queryFolded.split(' ');
    if (!queryTokens.some((token) => LETTER_PATTERN.test(token))) return NO_MATCH;

    const candFolded = foldSearchText(fullName);
    if (candFolded.includes(queryFolded)) return { isMatch: true, isExact: true, score: 100 };

    const candTokens = searchTokens(candFolded);
    if (candTokens.length === 0) return NO_MATCH;

    let totalEditDist = 0;
    const usedCandIndices = new Set();

    for (const qTok of queryTokens) {
        const maxAllowed = qTok.length >= 6 ? 2 : (qTok.length >= 3 ? 1 : 0);
        let bestDist = Infinity;
        let bestIdx = -1;

        for (let c = 0; c < candTokens.length; c++) {
            if (usedCandIndices.has(c)) continue;
            const cTok = candTokens[c];

            if (cTok === qTok || (qTok.length >= 3 && cTok.startsWith(qTok))) {
                bestDist = 0;
                bestIdx = c;
                break;
            }
            if (maxAllowed === 0) continue;
            const dist = fastLevenshtein(qTok, cTok, maxAllowed);
            if (dist <= maxAllowed && dist < bestDist) {
                bestDist = dist;
                bestIdx = c;
            }
        }

        if (bestIdx === -1) return NO_MATCH;
        usedCandIndices.add(bestIdx);
        totalEditDist += bestDist;
    }

    return { isMatch: true, isExact: false, score: Math.max(40, 85 - totalEditDist * 15) };
}

/**
 * Extracts the trailing 10 digits of a phone-like query so it can match stored numbers in any format.
 * Returns '' when the query contains letters or does not have 7-15 digits.
 * @param {unknown} query Raw search text.
 * @returns {string} Up to 10 trailing digits, or ''.
 */
export function extractPhoneSearchDigits(query) {
    const text = String(query ?? '');
    if (LETTER_PATTERN.test(text)) return '';
    const digits = text.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return '';
    return digits.slice(-10);
}

function compareDescending(left, right) {
    const a = String(left);
    const b = String(right);
    if (a === b) return 0;
    return a < b ? 1 : -1;
}

/**
 * Ranks candidate rows by fuzzy name similarity, best first: score, then most recently updated, then id.
 * @param {Array<{ id: string, first_name?: string|null, last_name?: string|null, updated_at?: string|null }>} rows Candidate rows.
 * @param {unknown} query Raw search text.
 * @returns {Array<{ id: string, score: number, updated_at: string }>} Matching rows in display order.
 */
export function rankSimilarNameMatches(rows, query) {
    if (!hasFuzzyNameQuery(query)) return [];
    const matches = [];
    for (const row of rows ?? []) {
        const match = evaluateFuzzyNameMatch(`${row.first_name ?? ''} ${row.last_name ?? ''}`, query);
        if (match.isMatch) matches.push({ id: row.id, score: match.score, updated_at: String(row.updated_at ?? '') });
    }
    return matches.sort((left, right) =>
        right.score - left.score
        || compareDescending(left.updated_at, right.updated_at)
        || compareDescending(left.id, right.id));
}
