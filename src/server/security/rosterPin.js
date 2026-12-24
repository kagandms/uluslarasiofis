import { constantTimeCompare } from '../auth/applicationAccessCode.js';
import { ApiError } from '../domain/errors.js';
import { createRateLimitRepository } from '../repositories/d1/rateLimitRepository.js';
import { ROSTER_PIN_RATE_LIMIT } from './application-rate-limits.js';
import { consumePublicRateLimit, hashRateLimitIdentity } from './requestRateLimit.js';

/**
 * Requires the staff roster PIN. Every attempt takes a rate-limit slot before the comparison, so parallel
 * guesses cannot pass the limit; a correct PIN gives its slot back and only wrong attempts count.
 * The PIN is never logged, stored, or returned.
 * @param {object} environment Worker bindings with DB and STAFF_ROSTER_PIN.
 * @param {{id: string}} staff Authenticated staff account.
 * @param {unknown} pin Submitted PIN.
 * @returns {Promise<void>} Resolves when the PIN is correct.
 * @throws {ApiError} When the PIN is not configured, missing, wrong, or blocked.
 */
export async function requireRosterPin(environment, staff, pin) {
    const configuredPin = typeof environment.STAFF_ROSTER_PIN === 'string' ? environment.STAFF_ROSTER_PIN.trim() : '';
    if (!configuredPin) {
        throw new ApiError(503, 'PIN_NOT_CONFIGURED', 'Puantaj şifresi henüz tanımlanmamış. Site yöneticisine haber verin.');
    }
    if (typeof pin !== 'string' || !pin) {
        throw new ApiError(403, 'PIN_REQUIRED', 'Bu işlem için şifre gerekli.');
    }

    const rateLimits = createRateLimitRepository(environment.DB);
    const isAllowed = await consumePublicRateLimit(rateLimits, {
        ...ROSTER_PIN_RATE_LIMIT, identity: staff.id, nowSeconds: Math.floor(Date.now() / 1000)
    });
    if (!isAllowed) {
        throw new ApiError(429, 'RATE_LIMITED', 'Çok fazla yanlış şifre denendi. 15 dakika sonra tekrar deneyin.', true);
    }
    // Comparing fixed-length digests also hides the PIN length.
    const [submittedHash, configuredHash] = await Promise.all([pin, configuredPin].map(hashRateLimitIdentity));
    if (!constantTimeCompare(submittedHash, configuredHash)) {
        throw new ApiError(403, 'PIN_INVALID', 'Şifre yanlış.');
    }
    await rateLimits.release({
        endpoint: ROSTER_PIN_RATE_LIMIT.endpoint, requestKeyHash: await hashRateLimitIdentity(staff.id)
    });
}
