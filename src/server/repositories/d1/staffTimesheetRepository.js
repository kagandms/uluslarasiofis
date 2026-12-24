/**
 * D1 persistence for staff timesheets: people, monthly hours, signatories, and the month edit audit.
 */

const PERSON_COLUMNS = 'staff_key, name, full_name, unit, department, class_year, active';

/**
 * Maps a `staff_timesheet_people` row to the API person shape.
 * @param {object} row Database row.
 * @returns {{key: string, name: string, fullName: string, unit: string, department: string, classYear: string, active: boolean}} Person.
 */
function toPerson(row) {
    return {
        key: row.staff_key,
        name: row.name,
        fullName: row.full_name,
        unit: row.unit,
        department: row.department,
        classYear: row.class_year,
        active: row.active === 1
    };
}

/**
 * Creates the D1-backed staff timesheet repository.
 * @param {D1Database} database Cloudflare D1 binding.
 * @returns {object} Frozen repository with async query methods.
 */
export function createStaffTimesheetRepository(database) {
    if (!database) throw new TypeError('A D1 database binding is required.');

    async function findPerson(staffKey) {
        const row = await database.prepare(`SELECT ${PERSON_COLUMNS} FROM staff_timesheet_people WHERE staff_key = ?`)
            .bind(staffKey).first();
        return row ? toPerson(row) : null;
    }

    return Object.freeze({
        findPerson,

        /** Lists every person, active or not, in display order. */
        async listPeople() {
            const result = await database.prepare(
                `SELECT ${PERSON_COLUMNS} FROM staff_timesheet_people ORDER BY sort_order, staff_key`
            ).all();
            return (result.results || []).map(toPerson);
        },

        /** Lists the hour records of one `YYYY-MM` month, newest day first. */
        async listMonthRecords(month) {
            const result = await database.prepare(`
                SELECT staff_key, work_date, minutes, source FROM staff_work_hours
                WHERE work_date LIKE ? ORDER BY work_date DESC, staff_key
            `).bind(`${month}-%`).all();
            return result.results || [];
        },

        /** Reads the two signatory names printed on the form. */
        async readSignatories() {
            const row = await database.prepare(
                'SELECT head_name, secretary_name FROM staff_timesheet_settings WHERE id = 1'
            ).first();
            return { headName: row?.head_name ?? '', secretaryName: row?.secretary_name ?? '' };
        },

        /** Saves both signatory names. */
        async saveSignatories({ headName, secretaryName }, now) {
            await database.prepare(`
                INSERT INTO staff_timesheet_settings (id, head_name, secretary_name, updated_at) VALUES (1, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET head_name = excluded.head_name,
                    secretary_name = excluded.secretary_name, updated_at = excluded.updated_at
            `).bind(headName, secretaryName, now).run();
        },

        /** Saves the actual hours of one day; an earlier planned value becomes a normal record. */
        async saveRecordedDay({ staffKey, workDate, minutes, now }) {
            await database.prepare(`
                INSERT INTO staff_work_hours (id, staff_key, work_date, minutes, created_at, updated_at, source)
                VALUES (?, ?, ?, ?, ?, ?, 'recorded')
                ON CONFLICT(staff_key, work_date) DO UPDATE SET
                    minutes = excluded.minutes, source = excluded.source, updated_at = excluded.updated_at
            `).bind(crypto.randomUUID(), staffKey, workDate, minutes, now, now).run();
        },

        /**
         * Applies month edits and their audit rows in one transaction. The audit reads the old values inside
         * that transaction, so concurrent edits cannot record a stale previous value.
         * @param {{staffKey: string, days: Array<{date: string, minutes: number|null, source: string}>, changedBy: string, now: string}} input Edit.
         * @returns {Promise<number>} Number of days that really changed.
         */
        async saveMonthDays({ staffKey, days, changedBy, now }) {
            if (days.length === 0) return 0;
            const payload = JSON.stringify(days.map((day) => ({
                auditId: crypto.randomUUID(), recordId: crypto.randomUUID(), ...day
            })));
            const [audit] = await database.batch([
                database.prepare(`
                    INSERT INTO staff_work_hour_changes
                        (id, staff_key, work_date, old_minutes, new_minutes, old_source, new_source, changed_by, changed_at)
                    SELECT day.value ->> '$.auditId', ?, day.value ->> '$.date', current.minutes, day.value ->> '$.minutes',
                        current.source, CASE WHEN day.value ->> '$.minutes' IS NULL THEN NULL ELSE day.value ->> '$.source' END, ?, ?
                    FROM json_each(?) AS day
                    LEFT JOIN staff_work_hours AS current
                        ON current.staff_key = ? AND current.work_date = day.value ->> '$.date'
                    WHERE CASE
                        WHEN day.value ->> '$.minutes' IS NULL THEN current.id IS NOT NULL
                        ELSE current.id IS NULL
                            OR current.minutes <> day.value ->> '$.minutes'
                            OR (current.source = 'planned' AND day.value ->> '$.source' <> 'planned')
                    END
                `).bind(staffKey, changedBy, now, payload, staffKey),
                database.prepare(`
                    INSERT INTO staff_work_hours (id, staff_key, work_date, minutes, created_at, updated_at, source)
                    SELECT day.value ->> '$.recordId', ?, day.value ->> '$.date', day.value ->> '$.minutes', ?, ?, day.value ->> '$.source'
                    FROM json_each(?) AS day
                    WHERE day.value ->> '$.minutes' IS NOT NULL
                    ON CONFLICT(staff_key, work_date) DO UPDATE SET
                        minutes = excluded.minutes, source = excluded.source, updated_at = excluded.updated_at
                    WHERE staff_work_hours.minutes <> excluded.minutes
                        OR (staff_work_hours.source = 'planned' AND excluded.source <> 'planned')
                `).bind(staffKey, now, now, payload),
                database.prepare(`
                    DELETE FROM staff_work_hours WHERE staff_key = ? AND work_date IN (
                        SELECT day.value ->> '$.date' FROM json_each(?) AS day WHERE day.value ->> '$.minutes' IS NULL
                    )
                `).bind(staffKey, payload)
            ]);
            return audit.meta.changes;
        },

        /** Adds a person or reactivates a removed one. Returns false when the key is already active. */
        async addPerson({ key, name, fullName, unit, department, classYear }, now) {
            const result = await database.prepare(`
                INSERT INTO staff_timesheet_people
                    (staff_key, name, full_name, unit, department, class_year, sort_order, active, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM staff_timesheet_people), 1, ?, ?)
                ON CONFLICT(staff_key) DO UPDATE SET
                    name = excluded.name, full_name = excluded.full_name, unit = excluded.unit,
                    department = excluded.department, class_year = excluded.class_year,
                    active = 1, removed_at = NULL, updated_at = excluded.updated_at
                WHERE staff_timesheet_people.active = 0
            `).bind(key, name, fullName, unit, department, classYear, now, now).run();
            return result.meta.changes > 0;
        },

        /** Deactivates a person; hour records stay. Returns false when nobody active has this key. */
        async deactivatePerson(staffKey, now) {
            const result = await database.prepare(`
                UPDATE staff_timesheet_people SET active = 0, removed_at = ?, updated_at = ?
                WHERE staff_key = ? AND active = 1
            `).bind(now, now, staffKey).run();
            return result.meta.changes > 0;
        },

        /** Updates the form details of a person. Returns false when the key is unknown. */
        async updatePersonInfo(staffKey, { fullName, unit, department, classYear }, now) {
            const result = await database.prepare(`
                UPDATE staff_timesheet_people
                SET full_name = ?, unit = ?, department = ?, class_year = ?, updated_at = ?
                WHERE staff_key = ?
            `).bind(fullName, unit, department, classYear, now, staffKey).run();
            return result.meta.changes > 0;
        }
    });
}
