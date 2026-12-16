import { searchTokens } from '../../../shared/searchFold.js';
import { buildNameSearchClause } from './search-fold-sql.js';

const CANDIDATE_LIMIT = 5;
const NOT_DELETED_ONLINE = `NOT EXISTS (
    SELECT 1 FROM application_deletions
    WHERE application_deletions.application_id = applications.id
)`;

function lastTenDigits(phone) {
    return String(phone ?? '').replace(/\D/gu, '').slice(-10);
}

/**
 * Gelen soruyu yazan kişiyi telefon veya ad-soyad ile aramak için salt okunur sorgular.
 * Online başvurular (taslaklar dahil) ve fiziksel kayıtlar taranır; silinmiş kayıtlar hariçtir.
 * @param {D1Database} database Cloudflare D1 bağlamı.
 * @returns {object} Telefon ve ad-soyad arama yöntemleri.
 */
export function createInquiryPersonLookupRepository(database) {
    return Object.freeze({
        /**
         * Telefonun son 10 hanesine uyan online başvuruları döndürür (taslak dahil).
         * @param {string} phone Soru formundaki telefon.
         * @returns {Promise<Array<{source: 'online', id: string, reference_number: string|null, status: string, updated_at: string, first_name: string|null, last_name: string|null}>>} En çok 5 aday.
         */
        async findByPhone(phone) {
            const digits = lastTenDigits(phone);
            if (digits.length < 10) return [];
            const result = await database.prepare(`
                SELECT applications.id, applications.reference_number, applications.status, applications.updated_at,
                       applications.first_name, applications.last_name
                FROM applications
                WHERE REPLACE(REPLACE(REPLACE(REPLACE(applications.student_phone, ' ', ''), '-', ''), '(', ''), ')', '') LIKE ?
                  AND ${NOT_DELETED_ONLINE}
                ORDER BY applications.updated_at DESC
                LIMIT ${CANDIDATE_LIMIT}
            `).bind(`%${digits}`).all();
            return (result.results ?? []).map((row) => ({ source: 'online', ...row }));
        },

        /**
         * Ad ve soyada uyan online ve fiziksel kayıtları döndürür. En az iki sözcük gerekir.
         * @param {string} firstName Soru formundaki ad.
         * @param {string} lastName Soru formundaki soyad.
         * @returns {Promise<Array<{source: 'online'|'physical', id: string, reference_number: string|null, status: string, updated_at: string}>>} En çok 5 aday.
         */
        async findByName(firstName, lastName) {
            const tokens = searchTokens(`${firstName ?? ''} ${lastName ?? ''}`);
            if (tokens.length < 2) return [];
            const onlineClause = buildNameSearchClause({ firstNameColumn: 'applications.first_name', lastNameColumn: 'applications.last_name', tokens });
            const physicalClause = buildNameSearchClause({ firstNameColumn: 'physical_intakes.first_name', lastNameColumn: 'physical_intakes.last_name', tokens });
            if (!onlineClause || !physicalClause) return [];
            const [online, physical] = await Promise.all([
                database.prepare(`
                    SELECT applications.id, applications.reference_number, applications.status, applications.updated_at
                    FROM applications
                    WHERE (${onlineClause.sql}) AND ${NOT_DELETED_ONLINE}
                    ORDER BY applications.updated_at DESC
                    LIMIT ${CANDIDATE_LIMIT}
                `).bind(...onlineClause.bindings).all(),
                database.prepare(`
                    SELECT physical_intakes.id, physical_intakes.status, physical_intakes.updated_at,
                           physical_intakes.linked_application_id
                    FROM physical_intakes
                    WHERE (${physicalClause.sql}) AND physical_intakes.deleted_at IS NULL
                    ORDER BY physical_intakes.updated_at DESC
                    LIMIT ${CANDIDATE_LIMIT}
                `).bind(...physicalClause.bindings).all()
            ]);
            return [
                ...(online.results ?? []).map((row) => ({ source: 'online', ...row })),
                // Online başvuruya bağlı fiziksel kayıt aynı kişidir; çift sayılmasın.
                ...(physical.results ?? [])
                    .filter((row) => !(row.linked_application_id && (online.results ?? []).some((app) => app.id === row.linked_application_id)))
                    .map((row) => ({ source: 'physical', id: row.id, reference_number: null, status: row.status, updated_at: row.updated_at }))
            ];
        },

        /**
         * Öğrenci numarası veya pasaporta uyan, online başvuruya bağlı olmayan fiziksel kayıtları döndürür.
         * @param {{studentNumbers?: string[], passportNumbers?: string[]}} identifiers Mesajdan ayıklanan adaylar.
         * @returns {Promise<Array<{source: 'physical', id: string, reference_number: null, status: string, updated_at: string}>>} En çok 5 aday.
         */
        async findPhysicalByIdentifiers({ studentNumbers = [], passportNumbers = [] } = {}) {
            const students = studentNumbers.filter(Boolean).slice(0, 3);
            const passports = passportNumbers.filter(Boolean).slice(0, 3).map((value) => value.toUpperCase());
            if (students.length === 0 && passports.length === 0) return [];
            const clauses = [];
            const bindings = [];
            if (students.length > 0) {
                clauses.push(`physical_intakes.student_number IN (${students.map(() => '?').join(',')})`);
                bindings.push(...students);
            }
            if (passports.length > 0) {
                clauses.push(`upper(trim(physical_intakes.passport_number)) IN (${passports.map(() => '?').join(',')})`);
                bindings.push(...passports);
            }
            const result = await database.prepare(`
                SELECT physical_intakes.id, physical_intakes.status, physical_intakes.updated_at
                FROM physical_intakes
                WHERE (${clauses.join(' OR ')}) AND physical_intakes.deleted_at IS NULL
                ORDER BY physical_intakes.updated_at DESC
                LIMIT ${CANDIDATE_LIMIT}
            `).bind(...bindings).all();
            return (result.results ?? []).map((row) => ({ source: 'physical', reference_number: null, ...row }));
        }
    });
}
