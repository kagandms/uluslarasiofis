import { canPrintTebligat } from '../../shared/tebligatPage.js';
import { requireStaff } from '../auth/staffAuth.js';
import { ApiError } from '../domain/errors.js';
import { validateMissingDocumentRecordId, validateMissingDocumentRecordKind } from '../domain/missingDocumentsPolicy.js';
import { readJsonBody } from '../http/requestBody.js';
import {
    hasTebligatEventsTable,
    insertTebligatEvent,
    listTebligatEvents
} from '../repositories/d1/tebligatEventsRepository.js';
import { createRepositories, requireSameOrigin } from './shared.js';

const STAFF_ROLES = Object.freeze(['reviewer', 'admin']);
const EVENT_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

async function requireRecord(environment, recordKind, recordId) {
    const { missingDocuments } = createRepositories(environment);
    const record = recordKind === 'online'
        ? await missingDocuments.findOnlineRecord(recordId)
        : await missingDocuments.findPhysicalRecord(recordId);
    if (!record) throw new ApiError(404, 'RECORD_NOT_FOUND', 'Kayıt bulunamadı.');
    return record;
}

/**
 * `GET /api/staff/tebligat-events?recordKind=&recordId=` lists when the tebligat was printed and delivered.
 * `POST /api/staff/tebligat-events` stores one print or delivery; the staff account and the time come from the server.
 */
export async function handleStaffTebligatEvents(request, environment) {
    if (request.method !== 'GET' && request.method !== 'POST') {
        throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Bu işlem yöntemi desteklenmiyor.');
    }
    if (request.method === 'POST') requireSameOrigin(request);
    const staff = await requireStaff(request, environment, STAFF_ROLES);
    const isReady = await hasTebligatEventsTable(environment.DB);

    if (request.method === 'GET') {
        const { searchParams } = new URL(request.url);
        const recordKind = validateMissingDocumentRecordKind(searchParams.get('recordKind'));
        const recordId = validateMissingDocumentRecordId(searchParams.get('recordId'));
        if (!isReady) return { available: false, events: [] };
        await requireRecord(environment, recordKind, recordId);
        return { available: true, events: await listTebligatEvents(environment.DB, recordKind, recordId) };
    }

    const body = await readJsonBody(request);
    const recordKind = validateMissingDocumentRecordKind(body?.recordKind);
    const recordId = validateMissingDocumentRecordId(body?.recordId);
    if (!['printed', 'delivered'].includes(body?.type) || typeof body?.id !== 'string' || !EVENT_ID_PATTERN.test(body.id)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Tebligat işlemi geçersiz.');
    }
    if (!isReady) {
        throw new ApiError(503, 'TEBLIGAT_EVENTS_UNAVAILABLE', 'Tebligat kaydı şu anda kullanılamıyor.', true);
    }
    const record = await requireRecord(environment, recordKind, recordId);
    // A printed paper can be handed over after the record moves on, but a record that never had one cannot be "delivered".
    if (!canPrintTebligat(record.status)) {
        const events = body.type === 'delivered' ? await listTebligatEvents(environment.DB, recordKind, recordId) : [];
        if (events.length === 0) {
            throw new ApiError(409, 'TEBLIGAT_NOT_PRINTABLE', 'Bu kaydın durumu tebligat için uygun değil.');
        }
    }
    await insertTebligatEvent(environment.DB, {
        id: body.id, recordKind, recordId, type: body.type, staffId: staff.id, now: new Date().toISOString()
    });
    return { available: true, events: await listTebligatEvents(environment.DB, recordKind, recordId) };
}
