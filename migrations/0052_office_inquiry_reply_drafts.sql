-- Gelen sorulara arka planda hazırlanan personel yanıt taslaklarını saklar.
-- Taslak yalnızca personel ekranında görünür; otomatik gönderim yoktur.
-- Telefon numarası veya kimlik bilgisi bu sütunlarda ayrıca tutulmaz.
ALTER TABLE office_inquiries ADD COLUMN reply_draft_kind TEXT CHECK (reply_draft_kind IS NULL OR reply_draft_kind IN ('ready', 'partial', 'manual'));
ALTER TABLE office_inquiries ADD COLUMN reply_draft_reason TEXT CHECK (reply_draft_reason IS NULL OR length(trim(reply_draft_reason)) BETWEEN 1 AND 64);
ALTER TABLE office_inquiries ADD COLUMN reply_draft_text TEXT CHECK (reply_draft_text IS NULL OR length(trim(reply_draft_text)) BETWEEN 1 AND 4000);
ALTER TABLE office_inquiries ADD COLUMN reply_draft_application_id TEXT REFERENCES applications(id) ON DELETE SET NULL;
ALTER TABLE office_inquiries ADD COLUMN reply_draft_phone_match TEXT CHECK (reply_draft_phone_match IS NULL OR reply_draft_phone_match IN ('match', 'mismatch', 'unknown'));
ALTER TABLE office_inquiries ADD COLUMN reply_draft_match_source TEXT CHECK (reply_draft_match_source IS NULL OR reply_draft_match_source IN ('reference', 'student_number', 'passport', 'phone', 'name'));
ALTER TABLE office_inquiries ADD COLUMN reply_draft_generated_at TEXT;

-- Taslağı henüz hazırlanmamış yeni soruları personel listesinin hızlı bulması için.
CREATE INDEX idx_office_inquiries_draft_pending ON office_inquiries(created_at) WHERE reply_draft_generated_at IS NULL;
