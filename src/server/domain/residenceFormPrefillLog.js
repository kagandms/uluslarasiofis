/** Pure validation, sanitization, and size bounding for e-İkamet residence form prefill logs. */

export const PREFILL_LOG_SOURCES = Object.freeze(['pdf', 'photo', 'unreadable', 'manual']);

export const PREFILL_LOG_FIELD_NAMES = Object.freeze([
    'application_type',
    'student_number',
    'first_name',
    'last_name',
    'passport_number',
    'nationality',
    'date_of_birth',
    'student_email',
    'student_phone',
    'fingerprint_code'
]);

export const MAX_FIELDS_JSON_LENGTH = 1000;
export const MAX_CHANGED_FIELDS_JSON_LENGTH = 4000;
const MAX_CHANGED_VALUE_LENGTH = 160;
const COMPACT_VALUE_LIMITS = Object.freeze([80, 40, 20, 10, 4]);

const SOURCE_SET = new Set(PREFILL_LOG_SOURCES);
const ALLOWED_FIELD_SET = new Set(PREFILL_LOG_FIELD_NAMES);

function truncateCodePoints(text, maxLength) {
    if (maxLength <= 0) return '';
    const chars = Array.from(text);
    return chars.length <= maxLength ? text : chars.slice(0, maxLength).join('');
}

function normalizeTextValue(value, maxLength = MAX_CHANGED_VALUE_LENGTH) {
    if (value === null || value === undefined) return '';
    const cleaned = String(value).replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
    return truncateCodePoints(cleaned, maxLength);
}

function sanitizeFieldList(rawList, excludedSet) {
    if (!Array.isArray(rawList)) return [];
    const seen = new Set();
    const list = [];
    for (const item of rawList) {
        if (typeof item !== 'string' || !ALLOWED_FIELD_SET.has(item)) continue;
        if (excludedSet.has(item) || seen.has(item)) continue;
        seen.add(item);
        list.push(item);
    }
    return list;
}

function serializeBoundedFieldList(fields, maxLength = MAX_FIELDS_JSON_LENGTH) {
    const bounded = [...fields];
    while (bounded.length > 0 && JSON.stringify(bounded).length > maxLength) {
        bounded.pop();
    }
    return { fields: bounded, json: JSON.stringify(bounded) };
}

function serializeBoundedChangedFields(changedFields, maxLength = MAX_CHANGED_FIELDS_JSON_LENGTH) {
    let json = JSON.stringify(changedFields);
    if (json.length <= maxLength) {
        return { changedFields, json };
    }
    for (const limit of COMPACT_VALUE_LIMITS) {
        const compacted = {};
        for (const [name, entry] of Object.entries(changedFields)) {
            compacted[name] = {
                from: truncateCodePoints(entry.from, limit),
                to: truncateCodePoints(entry.to, limit)
            };
        }
        json = JSON.stringify(compacted);
        if (json.length <= maxLength) {
            return { changedFields: compacted, json };
        }
    }
    const minimal = {};
    const fallbackCap = COMPACT_VALUE_LIMITS[COMPACT_VALUE_LIMITS.length - 1];
    for (const [name, entry] of Object.entries(changedFields)) {
        const candidate = {
            ...minimal,
            [name]: {
                from: truncateCodePoints(entry.from, fallbackCap),
                to: truncateCodePoints(entry.to, fallbackCap)
            }
        };
        if (JSON.stringify(candidate).length > maxLength) break;
        minimal[name] = candidate[name];
    }
    return { changedFields: minimal, json: JSON.stringify(minimal) };
}

/**
 * Returns a clean manual-source prefill log payload.
 * @returns {{ source: 'manual', filled_fields: string[], empty_fields: string[], changed_fields: Record<string, { from: string, to: string }> }}
 */
export function createManualPrefillLog() {
    return {
        source: 'manual',
        filled_fields: [],
        empty_fields: [],
        changed_fields: {}
    };
}

/**
 * Validates and sanitizes a client-supplied residence form prefill log payload,
 * guaranteeing allowlisted keys and SQLite CHECK-compatible JSON lengths.
 * @param {unknown} raw Untrusted prefill log payload.
 * @param {{ maxFieldsJsonLength?: number, maxChangedFieldsJsonLength?: number }} [limits] Optional size overrides for tests.
 * @returns {{
 *   source: 'pdf'|'photo'|'unreadable'|'manual',
 *   filledFields: string[],
 *   emptyFields: string[],
 *   changedFields: Record<string, { from: string, to: string }>,
 *   filledFieldsJson: string,
 *   emptyFieldsJson: string,
 *   changedFieldsJson: string
 * } | null} Sanitized record or null when invalid.
 */
export function sanitizePrefillLog(raw, {
    maxFieldsJsonLength = MAX_FIELDS_JSON_LENGTH,
    maxChangedFieldsJsonLength = MAX_CHANGED_FIELDS_JSON_LENGTH
} = {}) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.source !== 'string' || !SOURCE_SET.has(raw.source)) return null;

    if (raw.source === 'manual') {
        return {
            source: 'manual',
            filledFields: [],
            emptyFields: [],
            changedFields: {},
            filledFieldsJson: '[]',
            emptyFieldsJson: '[]',
            changedFieldsJson: '{}'
        };
    }

    const rawChanged = raw.changed_fields && typeof raw.changed_fields === 'object' && !Array.isArray(raw.changed_fields)
        ? raw.changed_fields
        : {};
    const changedFields = {};
    for (const name of PREFILL_LOG_FIELD_NAMES) {
        if (!Object.hasOwn(rawChanged, name)) continue;
        const entry = rawChanged[name];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
        const from = normalizeTextValue(entry.from);
        const to = normalizeTextValue(entry.to);
        if (!from || from === to) continue;
        changedFields[name] = { from, to };
    }

    const changedSet = new Set(Object.keys(changedFields));
    const filledList = sanitizeFieldList(raw.filled_fields, changedSet);
    const filledAndChangedSet = new Set([...changedSet, ...filledList]);
    const emptyList = sanitizeFieldList(raw.empty_fields, filledAndChangedSet);

    const boundedFilled = serializeBoundedFieldList(filledList, maxFieldsJsonLength);
    const boundedEmpty = serializeBoundedFieldList(emptyList, maxFieldsJsonLength);
    const boundedChanged = serializeBoundedChangedFields(changedFields, maxChangedFieldsJsonLength);

    return {
        source: raw.source,
        filledFields: boundedFilled.fields,
        emptyFields: boundedEmpty.fields,
        changedFields: boundedChanged.changedFields,
        filledFieldsJson: boundedFilled.json,
        emptyFieldsJson: boundedEmpty.json,
        changedFieldsJson: boundedChanged.json
    };
}
