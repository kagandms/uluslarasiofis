-- Ofis bilgisayarındaki yerel OCR'ın belge başına sonucu. Belgenin yazısı saklanmaz; yalnızca tür ve uyarı kodları tutulur.
CREATE TABLE document_ocr_facts (
    file_id TEXT PRIMARY KEY NOT NULL REFERENCES document_revision_files(id) ON DELETE CASCADE,
    engine TEXT NOT NULL CHECK (length(engine) BETWEEN 1 AND 64),
    has_text INTEGER NOT NULL CHECK (has_text IN (0, 1)),
    detected_kind TEXT CHECK (detected_kind IS NULL OR length(detected_kind) BETWEEN 1 AND 64),
    flag_codes_json TEXT NOT NULL CHECK (json_valid(flag_codes_json) AND length(flag_codes_json) <= 1000),
    created_at TEXT NOT NULL
);
