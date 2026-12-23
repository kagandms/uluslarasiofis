-- Tebligat kâğıdının ne zaman yazdırıldığını ve öğrenciye ne zaman teslim edildiğini tutar.
-- Öğrenci bilgisi saklanmaz; yalnızca kayıt türü/kimliği, işlem, personel hesabı ve zaman tutulur.
CREATE TABLE tebligat_events (
    id TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36),
    record_kind TEXT NOT NULL CHECK (record_kind IN ('online', 'physical')),
    record_id TEXT NOT NULL CHECK (length(trim(record_id)) BETWEEN 1 AND 64),
    event_type TEXT NOT NULL CHECK (event_type IN ('printed', 'delivered')),
    staff_id TEXT NOT NULL REFERENCES staff_users(id) ON DELETE RESTRICT,
    created_at TEXT NOT NULL
);

CREATE INDEX idx_tebligat_events_record
    ON tebligat_events(record_kind, record_id, created_at DESC);

CREATE UNIQUE INDEX idx_tebligat_events_one_delivery
    ON tebligat_events(record_kind, record_id)
    WHERE event_type = 'delivered';
