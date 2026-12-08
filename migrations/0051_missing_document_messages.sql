-- Eksik evrak WhatsApp mesajı süreçlerini ve gönderim geçmişini tutar.
-- Telefon numarası bu tablolarda saklanmaz; yalnızca kayıt türü/kimliği, evrak listesi, son tarih ve zaman damgaları tutulur.
CREATE TABLE missing_document_cases (
    id TEXT PRIMARY KEY,
    record_kind TEXT NOT NULL CHECK (record_kind IN ('online', 'physical')),
    record_id TEXT NOT NULL CHECK (length(trim(record_id)) BETWEEN 1 AND 64),
    opened_at TEXT NOT NULL,
    opened_by_staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    closed_at TEXT,
    closed_by_staff_id TEXT REFERENCES staff_users(id) ON DELETE RESTRICT,
    close_reason TEXT CHECK (
        close_reason IS NULL
        OR close_reason IN ('received', 'migration_reported_delivered', 'record_closed')
    ),
    deadline TEXT CHECK (
        deadline IS NULL
        OR (
            length(deadline) = 10
            AND substr(deadline, 5, 1) = '-'
            AND substr(deadline, 8, 1) = '-'
            AND replace(deadline, '-', '') NOT GLOB '*[^0-9]*'
        )
    ),
    documents_json TEXT NOT NULL CHECK (
        json_valid(documents_json)
        AND json_type(documents_json) = 'array'
    ),
    last_message_at TEXT NOT NULL,
    CHECK (
        (closed_at IS NULL AND close_reason IS NULL)
        OR (closed_at IS NOT NULL AND close_reason IS NOT NULL)
    )
);

CREATE UNIQUE INDEX idx_missing_document_cases_one_open
    ON missing_document_cases(record_kind, record_id)
    WHERE closed_at IS NULL;

CREATE INDEX idx_missing_document_cases_open_reminder
    ON missing_document_cases(record_kind, opened_at, last_message_at, record_id)
    WHERE closed_at IS NULL;

CREATE INDEX idx_missing_document_cases_record
    ON missing_document_cases(record_kind, record_id, opened_at DESC);

CREATE TABLE missing_document_messages (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES missing_document_cases(id) ON DELETE CASCADE,
    record_kind TEXT NOT NULL CHECK (record_kind IN ('online', 'physical')),
    record_id TEXT NOT NULL CHECK (length(trim(record_id)) BETWEEN 1 AND 64),
    staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    language TEXT NOT NULL CHECK (language IN ('tr', 'en', 'ru', 'tk', 'ar')),
    documents_json TEXT NOT NULL CHECK (
        json_valid(documents_json)
        AND json_type(documents_json) = 'array'
    ),
    other_text TEXT NOT NULL DEFAULT '' CHECK (length(other_text) <= 500),
    deadline TEXT CHECK (
        deadline IS NULL
        OR (
            length(deadline) = 10
            AND substr(deadline, 5, 1) = '-'
            AND substr(deadline, 8, 1) = '-'
            AND replace(deadline, '-', '') NOT GLOB '*[^0-9]*'
        )
    ),
    created_at TEXT NOT NULL
);

CREATE INDEX idx_missing_document_messages_record_created
    ON missing_document_messages(record_kind, record_id, created_at DESC);

CREATE INDEX idx_missing_document_messages_case_created
    ON missing_document_messages(case_id, created_at DESC);
