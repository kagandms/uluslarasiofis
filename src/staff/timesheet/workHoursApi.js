const BASE_PATH = '/api/staff/work-hours';

async function request(path, { method = 'GET', body, fallback }) {
    const options = { credentials: 'same-origin' };
    if (body) {
        Object.assign(options, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    }
    let response;
    try {
        response = await fetch(`${BASE_PATH}${path}`, options);
    } catch {
        throw new Error('Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.');
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) {
        throw Object.assign(new Error(payload?.error?.message || fallback), { code: payload?.error?.code });
    }
    return payload;
}

export const fetchWorkHours = (date) => request(`?date=${encodeURIComponent(date)}`, { fallback: 'Kayıtlar yüklenemedi.' });

export const saveTodayHours = (person, minutes) => request('', {
    method: 'POST', body: { person, minutes }, fallback: 'Kayıt yapılamadı.'
});

/** @param {{ person: string, month: string, days: Array<{ date: string, minutes: number | null }>, pin?: string }} edit */
export const saveMonth = (edit) => request('/month', { method: 'PUT', body: edit, fallback: 'Ay kaydedilemedi.' });

export const addPerson = (person) => request('/people', { method: 'POST', body: person, fallback: 'Kişi eklenemedi.' });

export const removePerson = (person, pin) => request('/people/remove', {
    method: 'POST', body: { pin, person }, fallback: 'Kişi çıkarılamadı.'
});

export const savePersonInfo = (person, info) => request('/people/info', {
    method: 'PUT', body: { person, ...info }, fallback: 'Form bilgileri kaydedilemedi.'
});

export const saveSignatories = (signatories) => request('/signatories', {
    method: 'PUT', body: signatories, fallback: 'İmza adları kaydedilemedi.'
});
