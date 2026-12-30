-- e-İkamet form ön doldurma kaynağını ve öğrencinin değiştirdiği alanları (form → öğrenci) başvuru başına tek satırda tutar.
CREATE TABLE residence_form_prefill_logs (
    application_id TEXT PRIMARY KEY NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('pdf', 'photo', 'unreadable', 'manual')),
    filled_fields_json TEXT NOT NULL CHECK (json_valid(filled_fields_json) AND length(filled_fields_json) <= 1000),
    empty_fields_json TEXT NOT NULL CHECK (json_valid(empty_fields_json) AND length(empty_fields_json) <= 1000),
    changed_fields_json TEXT NOT NULL CHECK (json_valid(changed_fields_json) AND length(changed_fields_json) <= 4000),
    submitted INTEGER NOT NULL DEFAULT 0 CHECK (submitted IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_residence_form_prefill_logs_source_submitted
    ON residence_form_prefill_logs(source, submitted, created_at DESC);
