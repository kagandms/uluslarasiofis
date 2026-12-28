import { createOpaqueSessionToken } from '../auth/sessionToken.js';
import { RESIDENCE_FORM_READ_BROWSER_LIMIT } from '../security/application-rate-limits.js';
import { hashRateLimitIdentity } from '../security/requestRateLimit.js';

/** Long enough for two uploads on a slow phone and two readings, short enough to be useless later. */
export const GRANT_SECONDS = 180;

const GRANT_ENDPOINT = 'residence-form-read-grant';
/** Rows of this feature that are over for certain; each new grant removes them, so a public route cannot fill the table. */
const LEFTOVER_SECONDS = 2 * RESIDENCE_FORM_READ_BROWSER_LIMIT.windowSeconds;

// The row's counter must stay positive, so 1 means "granted" and every later event sets its own bit once.
const GRANTED = 1;
const PAGE_BITS = Object.freeze({ 1: 2, 2: 4 });
const ENDED = 8;

const readNow = () => Math.floor(Date.now() / 1000);
/** Id and token are hashed together, so a token works only with its own id and the database holds neither. */
const hashGrant = ({ id, token }) => hashRateLimitIdentity(`${id}:${token}`);

/**
 * Permission to have at most one page 1 and one page 2 read, kept as one row of `public_rate_limits`.
 * Only `create` inserts a row. The others update an existing row, so an unknown id or token never becomes a grant.
 * @param {D1Database} database Cloudflare D1 binding.
 */
export function createResidenceFormReadGrants(database) {
    return Object.freeze({
        /** @returns {Promise<{id: string, token: string}>} Public id for the address and secret token for the cookie. */
        async create() {
            const grant = { id: crypto.randomUUID(), token: createOpaqueSessionToken() };
            const now = readNow();
            await database.batch([
                database.prepare('DELETE FROM public_rate_limits WHERE endpoint IN (?, ?) AND window_started_at <= ?')
                    .bind(GRANT_ENDPOINT, RESIDENCE_FORM_READ_BROWSER_LIMIT.endpoint, now - LEFTOVER_SECONDS),
                database.prepare(`INSERT INTO public_rate_limits (endpoint, request_key_hash, window_started_at, request_count)
                    VALUES (?, ?, ?, ?)`).bind(GRANT_ENDPOINT, await hashGrant(grant), now, GRANTED)
            ]);
            return grant;
        },

        /**
         * Uses up one page number. Check and change are one statement, so of two parallel requests exactly one gets it.
         * @returns {Promise<'ok'|'used'|'ended'|'missing'>} `missing` also covers an expired or foreign grant.
         */
        async claimPage(grant, pageNumber) {
            const [key, bit] = [await hashGrant(grant), PAGE_BITS[pageNumber]];
            const oldestStart = readNow() - GRANT_SECONDS;
            const { meta } = await database.prepare(`UPDATE public_rate_limits SET request_count = request_count | ?
                WHERE endpoint = ? AND request_key_hash = ? AND window_started_at > ? AND (request_count & ?) = 0`)
                .bind(bit, GRANT_ENDPOINT, key, oldestStart, bit | ENDED).run();
            if (meta.changes === 1) return 'ok';
            const row = await database.prepare(`SELECT request_count FROM public_rate_limits
                WHERE endpoint = ? AND request_key_hash = ? AND window_started_at > ?`).bind(GRANT_ENDPOINT, key, oldestStart).first();
            if (!row) return 'missing';
            return (row.request_count & ENDED) === ENDED ? 'ended' : 'used';
        },

        /** @returns {Promise<boolean>} Whether the owner ended this grant. */
        async isEnded(grant) {
            const row = await database.prepare('SELECT request_count FROM public_rate_limits WHERE endpoint = ? AND request_key_hash = ?')
                .bind(GRANT_ENDPOINT, await hashGrant(grant)).first();
            return !row || (row.request_count & ENDED) === ENDED;
        },

        /** Ends the grant; repeating it changes nothing. @returns {Promise<boolean>} Whether this grant exists. */
        async end(grant) {
            const { meta } = await database.prepare(`UPDATE public_rate_limits SET request_count = request_count | ?
                WHERE endpoint = ? AND request_key_hash = ?`).bind(ENDED, GRANT_ENDPOINT, await hashGrant(grant)).run();
            return meta.changes === 1;
        }
    });
}

/**
 * The relay's job id for one page. Derived from the secret token, so the owner can cancel without anything being stored
 * and nobody else can guess it. Shaped like the UUIDs the relay uses.
 * @returns {Promise<string>}
 */
export async function deriveReadJobId({ id, token }, pageNumber) {
    const hash = await hashRateLimitIdentity(`residence-form-read:${id}:${token}:${pageNumber}`);
    return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}
