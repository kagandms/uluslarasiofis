-- Belge ön inceleme özetini (clean / warning / high_risk) başvuru kaydında tutar.
-- Tüm sütunlar isteğe bağlıdır; mevcut satırlar NULL kalır ve öğrenci uç noktaları bu alanları okumaz.
ALTER TABLE applications ADD COLUMN pre_review_level TEXT CHECK (pre_review_level IS NULL OR pre_review_level IN ('clean', 'warning', 'high_risk'));
ALTER TABLE applications ADD COLUMN pre_review_summary_json TEXT;
ALTER TABLE applications ADD COLUMN pre_review_updated_at TEXT;
CREATE INDEX IF NOT EXISTS idx_applications_pre_review_level ON applications (pre_review_level);
