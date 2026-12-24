-- Timesheet people move from code to the database, months become editable (planned / corrected hours),
-- and every month edit is audited. The previous Worker keeps working: its INSERT omits `source`.
CREATE TABLE staff_work_hours_replacement (
    id TEXT PRIMARY KEY,
    staff_key TEXT NOT NULL,
    work_date TEXT NOT NULL CHECK (length(work_date) = 10),
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 0 AND 1440 AND minutes % 30 = 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'recorded' CHECK (source IN ('recorded', 'planned', 'corrected')),
    UNIQUE (staff_key, work_date)
);

INSERT INTO staff_work_hours_replacement (id, staff_key, work_date, minutes, created_at, updated_at)
SELECT id, staff_key, work_date, minutes, created_at, updated_at FROM staff_work_hours;

DROP TABLE staff_work_hours;
ALTER TABLE staff_work_hours_replacement RENAME TO staff_work_hours;

CREATE INDEX idx_staff_work_hours_date ON staff_work_hours(work_date, staff_key);

CREATE TABLE staff_timesheet_people (
    staff_key TEXT PRIMARY KEY NOT NULL CHECK (
        length(staff_key) BETWEEN 1 AND 40 AND staff_key NOT GLOB '*[^a-z0-9_]*'
    ),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
    full_name TEXT NOT NULL DEFAULT '' CHECK (length(full_name) <= 120),
    unit TEXT NOT NULL DEFAULT 'Uluslararası Ofis' CHECK (length(unit) <= 120),
    department TEXT NOT NULL DEFAULT '' CHECK (length(department) <= 120),
    class_year TEXT NOT NULL DEFAULT '' CHECK (length(class_year) <= 120),
    sort_order INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    removed_at TEXT
);

INSERT INTO staff_timesheet_people (staff_key, name, sort_order, active, created_at, updated_at, removed_at)
VALUES
    ('kagan_samet', 'Kağan Samet', 1, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL),
    ('asaf', 'Asaf', 2, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL),
    ('eyup', 'Eyüp', 3, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL),
    ('oguz', 'Oğuz', 4, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('eray', 'Eray', 5, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL);

CREATE TABLE staff_timesheet_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    head_name TEXT NOT NULL DEFAULT '' CHECK (length(head_name) <= 120),
    secretary_name TEXT NOT NULL DEFAULT '' CHECK (length(secretary_name) <= 120),
    updated_at TEXT NOT NULL
);

INSERT INTO staff_timesheet_settings (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- NULL old values mean the day had no record; NULL new values mean the record was removed.
CREATE TABLE staff_work_hour_changes (
    id TEXT PRIMARY KEY NOT NULL,
    staff_key TEXT NOT NULL,
    work_date TEXT NOT NULL CHECK (length(work_date) = 10),
    old_minutes INTEGER,
    new_minutes INTEGER,
    old_source TEXT,
    new_source TEXT,
    changed_by TEXT NOT NULL,
    changed_at TEXT NOT NULL
);

CREATE INDEX idx_staff_work_hour_changes_day ON staff_work_hour_changes(staff_key, work_date, changed_at);
