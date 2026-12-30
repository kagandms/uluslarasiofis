import { readCachedSchemaReadiness } from '../../config/schemaReadinessCache.js';
import { sanitizePrefillLog } from '../../domain/residenceFormPrefillLog.js';

/**
 * Checks (with per-binding positive caching) whether `residence_form_prefill_logs` exists in D1.
 * @param {D1Database|null|undefined} database Cloudflare D1 binding.
 * @returns {Promise<boolean>}
 */
export async function hasResidenceFormPrefillLogsTable(database) {
    if (!database || typeof database.prepare !== 'function') return false;
    return readCachedSchemaReadiness(database, 'residence-form-prefill-logs', async () => Boolean(await database.prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='residence_form_prefill_logs'"
    ).first()));
}

/**
 * Creates fail-open D1 persistence for per-application e-İkamet form prefill logs.
 * Preserves any recorded real form source (`pdf`, `photo`, `unreadable`) against a later `manual` downgrade.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {object} Fail-open upsert, submission marker, and lookup operations.
 */
export function createResidenceFormPrefillLogRepository(database) {
    async function upsertSanitized({ applicationId, sanitized, submitted = false, now = new Date().toISOString() }) {
        if (typeof applicationId !== 'string' || applicationId.trim().length === 0) return false;
        const submittedFlag = submitted ? 1 : 0;
        try {
            if (!await hasResidenceFormPrefillLogsTable(database)) return false;
            await database.prepare(`
                INSERT INTO residence_form_prefill_logs (
                    application_id,
                    source,
                    filled_fields_json,
                    empty_fields_json,
                    changed_fields_json,
                    submitted,
                    created_at,
                    updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(application_id) DO UPDATE SET
                    source = CASE
                        WHEN residence_form_prefill_logs.source <> 'manual' AND excluded.source = 'manual'
                        THEN residence_form_prefill_logs.source
                        ELSE excluded.source
                    END,
                    filled_fields_json = CASE
                        WHEN residence_form_prefill_logs.source <> 'manual' AND excluded.source = 'manual'
                        THEN residence_form_prefill_logs.filled_fields_json
                        ELSE excluded.filled_fields_json
                    END,
                    empty_fields_json = CASE
                        WHEN residence_form_prefill_logs.source <> 'manual' AND excluded.source = 'manual'
                        THEN residence_form_prefill_logs.empty_fields_json
                        ELSE excluded.empty_fields_json
                    END,
                    changed_fields_json = CASE
                        WHEN residence_form_prefill_logs.source <> 'manual' AND excluded.source = 'manual'
                        THEN residence_form_prefill_logs.changed_fields_json
                        ELSE excluded.changed_fields_json
                    END,
                    submitted = CASE
                        WHEN residence_form_prefill_logs.submitted = 1 OR excluded.submitted = 1
                        THEN 1
                        ELSE 0
                    END,
                    updated_at = excluded.updated_at
            `).bind(
                applicationId,
                sanitized.source,
                sanitized.filledFieldsJson,
                sanitized.emptyFieldsJson,
                sanitized.changedFieldsJson,
                submittedFlag,
                now,
                now
            ).run();
            return true;
        } catch {
            return false;
        }
    }

    return Object.freeze({
        async upsert({ applicationId, prefillLog, submitted = false, now = new Date().toISOString() }) {
            const sanitized = sanitizePrefillLog(prefillLog);
            if (!sanitized) return false;
            return upsertSanitized({ applicationId, sanitized, submitted, now });
        },

        async markSubmitted({ applicationId, prefillLog = null, now = new Date().toISOString() }) {
            if (typeof applicationId !== 'string' || applicationId.trim().length === 0) return false;
            const sanitized = prefillLog !== null && prefillLog !== undefined ? sanitizePrefillLog(prefillLog) : null;
            if (sanitized) {
                return upsertSanitized({ applicationId, sanitized, submitted: true, now });
            }
            try {
                if (!await hasResidenceFormPrefillLogsTable(database)) return false;
                await database.prepare(`
                    UPDATE residence_form_prefill_logs
                    SET submitted = 1, updated_at = ?
                    WHERE application_id = ?
                `).bind(now, applicationId).run();
                return true;
            } catch {
                return false;
            }
        },

        async findByApplicationId(applicationId) {
            if (typeof applicationId !== 'string' || applicationId.trim().length === 0) return null;
            try {
                if (!await hasResidenceFormPrefillLogsTable(database)) return null;
                return await database.prepare(`
                    SELECT application_id, source, filled_fields_json, empty_fields_json,
                           changed_fields_json, submitted, created_at, updated_at
                    FROM residence_form_prefill_logs
                    WHERE application_id = ?
                `).bind(applicationId).first();
            } catch {
                return null;
            }
        }
    });
}
