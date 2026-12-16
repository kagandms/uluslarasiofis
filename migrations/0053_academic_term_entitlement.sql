-- Academic term entitlement: one submitted application per student per academic term (online + physical).
-- Terms (Europe/Istanbul, UTC+3): spring = Jan 11 - Jun 30, fall = Jul 1 - Jan 10. 'migration_approved' is closed.
ALTER TABLE applications
    ADD COLUMN academic_term TEXT
    CHECK (academic_term IS NULL OR academic_term GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]-*');
ALTER TABLE physical_intakes
    ADD COLUMN academic_term TEXT
    CHECK (academic_term IS NULL OR academic_term GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9]-*');

UPDATE applications
SET academic_term = CASE
    WHEN CAST(strftime('%m', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) >= 7
        THEN strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) || '-'
            || (CAST(strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) + 1) || '-fall'
    WHEN CAST(strftime('%m', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) = 1
        AND CAST(strftime('%d', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) <= 10
        THEN (CAST(strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) - 1) || '-'
            || strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) || '-fall'
    ELSE (CAST(strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) AS INTEGER) - 1) || '-'
        || strftime('%Y', datetime(COALESCE(submitted_at, created_at), '+3 hours')) || '-spring'
END
WHERE academic_term IS NULL
  AND datetime(COALESCE(submitted_at, created_at), '+3 hours') IS NOT NULL;

UPDATE physical_intakes
SET academic_term = CASE
    WHEN CAST(strftime('%m', datetime(submitted_at, '+3 hours')) AS INTEGER) >= 7
        THEN strftime('%Y', datetime(submitted_at, '+3 hours')) || '-'
            || (CAST(strftime('%Y', datetime(submitted_at, '+3 hours')) AS INTEGER) + 1) || '-fall'
    WHEN CAST(strftime('%m', datetime(submitted_at, '+3 hours')) AS INTEGER) = 1
        AND CAST(strftime('%d', datetime(submitted_at, '+3 hours')) AS INTEGER) <= 10
        THEN (CAST(strftime('%Y', datetime(submitted_at, '+3 hours')) AS INTEGER) - 1) || '-'
            || strftime('%Y', datetime(submitted_at, '+3 hours')) || '-fall'
    ELSE (CAST(strftime('%Y', datetime(submitted_at, '+3 hours')) AS INTEGER) - 1) || '-'
        || strftime('%Y', datetime(submitted_at, '+3 hours')) || '-spring'
END
WHERE academic_term IS NULL
  AND datetime(submitted_at, '+3 hours') IS NOT NULL;

-- Online: an approved-by-migration application is closed and no longer blocks a new term.
DROP INDEX idx_applications_one_active_per_student;
CREATE UNIQUE INDEX idx_applications_one_active_per_student
    ON applications(student_id)
    WHERE status NOT IN ('migration_approved', 'completed', 'cancelled', 'rejected');
CREATE UNIQUE INDEX idx_applications_one_submission_per_student_term
    ON applications(student_id, academic_term)
    WHERE academic_term IS NOT NULL AND status NOT IN ('draft', 'cancelled', 'rejected');
CREATE INDEX idx_applications_academic_term_status
    ON applications(academic_term, status, updated_at DESC);

-- Physical: same closed semantics for migration_approved, plus one record per student per term.
DROP TRIGGER physical_passport_insert;
DROP TRIGGER physical_passport_update;
DROP INDEX physical_intakes_one_active;
CREATE UNIQUE INDEX physical_intakes_one_active ON physical_intakes(student_number)
 WHERE student_number<>'' AND deleted_at IS NULL AND status NOT IN ('migration_approved','rejected','completed')
 AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed';
CREATE UNIQUE INDEX physical_intakes_one_per_student_term ON physical_intakes(student_number, academic_term)
 WHERE student_number<>'' AND deleted_at IS NULL AND academic_term IS NOT NULL AND status NOT IN ('rejected','cancelled')
 AND processing_closed_at IS NULL;
CREATE INDEX idx_physical_intakes_academic_term ON physical_intakes(academic_term, updated_at DESC);

-- Passport conflict: another record with the same passport/type/route blocks when it is open (migration_approved
-- is not open) or when it consumes the same academic term.
CREATE TRIGGER physical_passport_insert BEFORE INSERT ON physical_intakes
 WHEN NEW.deleted_at IS NULL AND NEW.status NOT IN ('rejected','completed') AND NEW.processing_closed_at IS NULL
 AND coalesce(NEW.legacy_status,'')<>'completed' AND trim(NEW.passport_number)<>''
 AND EXISTS(SELECT 1 FROM physical_intakes WHERE deleted_at IS NULL
 AND upper(trim(passport_number))=upper(trim(NEW.passport_number)) AND application_type=NEW.application_type
 AND application_route=NEW.application_route
 AND ((status NOT IN ('migration_approved','rejected','completed') AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed')
  OR (NEW.academic_term IS NOT NULL AND academic_term=NEW.academic_term AND status NOT IN ('rejected','cancelled') AND processing_closed_at IS NULL)))
 BEGIN SELECT RAISE(ABORT,'physical_active_passport_conflict'); END;

CREATE TRIGGER physical_passport_update BEFORE UPDATE ON physical_intakes
 WHEN NEW.deleted_at IS NULL AND NEW.status NOT IN ('rejected','completed') AND NEW.processing_closed_at IS NULL
 AND coalesce(NEW.legacy_status,'')<>'completed' AND trim(NEW.passport_number)<>''
 AND (upper(trim(OLD.passport_number))<>upper(trim(NEW.passport_number)) OR OLD.application_type<>NEW.application_type
 OR OLD.application_route<>NEW.application_route OR OLD.academic_term IS NOT NEW.academic_term
 OR OLD.deleted_at IS NOT NULL OR OLD.status IN ('rejected','completed','migration_approved')
 OR OLD.processing_closed_at IS NOT NULL OR OLD.legacy_status='completed')
 AND EXISTS(SELECT 1 FROM physical_intakes WHERE id<>NEW.id AND deleted_at IS NULL
 AND upper(trim(passport_number))=upper(trim(NEW.passport_number)) AND application_type=NEW.application_type
 AND application_route=NEW.application_route
 AND ((status NOT IN ('migration_approved','rejected','completed') AND processing_closed_at IS NULL AND coalesce(legacy_status,'')<>'completed')
  OR (NEW.academic_term IS NOT NULL AND academic_term=NEW.academic_term AND status NOT IN ('rejected','cancelled') AND processing_closed_at IS NULL)))
 BEGIN SELECT RAISE(ABORT,'physical_active_passport_conflict'); END;
