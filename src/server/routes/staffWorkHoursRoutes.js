import { ApiError } from '../domain/errors.js';
import {
    isCalendarDate, isWorkMinutes, readMonthEdit, readNewPerson, readPersonDetails, readSignatoryNames,
    requireWeekday, todayInIstanbul
} from '../domain/staffTimesheet.js';
import { requireStaff } from '../auth/staffAuth.js';
import { createStaffTimesheetRepository } from '../repositories/d1/staffTimesheetRepository.js';
import { requireRosterPin } from '../security/rosterPin.js';
import { requireMethod, requireSameOrigin } from './shared.js';
import { jsonResponse } from '../http/apiResponse.js';
import { readJsonBody } from '../http/requestBody.js';

const BASE_PATH = '/api/staff/work-hours';

function personNotFound() {
    return new ApiError(404, 'NOT_FOUND', 'Kişi bulunamadı.');
}

async function readMonth({ request, repository, requestId }) {
    const today = todayInIstanbul();
    const selectedDate = new URL(request.url).searchParams.get('date') || today;
    if (!isCalendarDate(selectedDate)) throw new ApiError(400, 'VALIDATION_ERROR', 'Tarih seçimini kontrol edin.');
    const month = selectedDate.slice(0, 7);
    const [allPeople, records, signatories] = await Promise.all([
        repository.listPeople(), repository.listMonthRecords(month), repository.readSignatories()
    ]);
    const keysWithRecords = new Set(records.map((record) => record.staff_key));
    const people = [
        ...allPeople.filter((person) => person.active),
        ...allPeople.filter((person) => !person.active && keysWithRecords.has(person.key))
    ];
    return jsonResponse({ people, signatories, records, month, selectedDate, today }, 200, requestId);
}

async function saveToday({ body, repository, requestId }) {
    const person = typeof body.person === 'string' ? await repository.findPerson(body.person) : null;
    if (!person?.active || !isWorkMinutes(body.minutes)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Kişi ve çalışma süresini kontrol edin.');
    }
    const workDate = todayInIstanbul();
    requireWeekday(workDate);
    await repository.saveRecordedDay({
        staffKey: person.key, workDate, minutes: body.minutes, now: new Date().toISOString()
    });
    return jsonResponse({ person: person.key, workDate, minutes: body.minutes }, 200, requestId);
}

async function saveMonth({ body, environment, staff, repository, requestId }) {
    const today = todayInIstanbul();
    const { month, days, hasPastDay } = readMonthEdit(body, today);
    const person = typeof body.person === 'string' ? await repository.findPerson(body.person) : null;
    if (!person) throw new ApiError(400, 'VALIDATION_ERROR', 'Kişi seçimini kontrol edin.');
    // A removed person's history can still be corrected and leftover plans cleared, but no new hours start.
    if (!person.active && days.some(({ date, minutes }) => date >= today && minutes !== null)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Listeden çıkarılmış bir kişiye bugün veya sonrası için saat girilemez.');
    }
    if (hasPastDay) await requireRosterPin(environment, staff, body.pin);
    const changed = await repository.saveMonthDays({
        staffKey: person.key, days, changedBy: staff.id, now: new Date().toISOString()
    });
    return jsonResponse({ person: person.key, month, changed }, 200, requestId);
}

async function addPerson({ body, environment, staff, repository, requestId }) {
    const person = readNewPerson(body);
    await requireRosterPin(environment, staff, body.pin);
    if (!await repository.addPerson(person, new Date().toISOString())) {
        throw new ApiError(409, 'PERSON_ALREADY_ACTIVE', 'Bu adla kayıtlı bir kişi zaten var. Farklı bir ad yazın.');
    }
    return jsonResponse({ person: await repository.findPerson(person.key) }, 201, requestId);
}

async function removePerson({ body, environment, staff, repository, requestId }) {
    await requireRosterPin(environment, staff, body.pin);
    if (typeof body.person !== 'string' || !await repository.deactivatePerson(body.person, new Date().toISOString())) {
        throw personNotFound();
    }
    return jsonResponse({ person: body.person, active: false }, 200, requestId);
}

async function savePersonInfo({ body, repository, requestId }) {
    const details = readPersonDetails(body);
    if (typeof body.person !== 'string' || !await repository.updatePersonInfo(body.person, details, new Date().toISOString())) {
        throw personNotFound();
    }
    return jsonResponse({ person: await repository.findPerson(body.person) }, 200, requestId);
}

async function saveSignatories({ body, repository, requestId }) {
    const signatories = readSignatoryNames(body);
    await repository.saveSignatories(signatories, new Date().toISOString());
    return jsonResponse({ signatories }, 200, requestId);
}

const MUTATIONS = Object.freeze({
    [`${BASE_PATH}/month`]: { method: 'PUT', handle: saveMonth },
    [`${BASE_PATH}/people`]: { method: 'POST', handle: addPerson },
    [`${BASE_PATH}/people/remove`]: { method: 'POST', handle: removePerson },
    [`${BASE_PATH}/people/info`]: { method: 'PUT', handle: savePersonInfo },
    [`${BASE_PATH}/signatories`]: { method: 'PUT', handle: saveSignatories }
});

/**
 * Handles `/api/staff/work-hours` and its sub-paths for authenticated staff.
 * @param {Request} request Incoming HTTP request.
 * @param {object} environment Worker bindings.
 * @param {string} requestId Correlation ID.
 * @returns {Promise<Response>} JSON response.
 */
export async function handleStaffWorkHours(request, environment, requestId) {
    const staff = await requireStaff(request, environment);
    const { pathname } = new URL(request.url);
    const context = { request, environment, staff, requestId, repository: createStaffTimesheetRepository(environment.DB) };
    if (pathname === BASE_PATH && request.method === 'GET') return readMonth(context);

    const mutation = pathname === BASE_PATH && request.method === 'POST'
        ? { method: 'POST', handle: saveToday }
        : MUTATIONS[pathname];
    if (!mutation) throw new ApiError(404, 'NOT_FOUND', 'İstenen kayıt bulunamadı.');
    requireMethod(request, mutation.method);
    requireSameOrigin(request);
    return mutation.handle({ ...context, body: await readJsonBody(request) });
}
