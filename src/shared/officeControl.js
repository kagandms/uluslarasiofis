/** The fixed words the office PCs, the relay and the portal exchange. Anything outside these lists is refused on every side. */
export const CONTROL_SERVICES = Object.freeze(['scanner', 'reader', 'printer']);
export const CONTROL_ACTIONS = Object.freeze(['start', 'stop']);
export const CONTROL_STATES = Object.freeze(['running', 'starting', 'problem', 'stopped', 'off', 'absent']);
/** Why a service has a problem or is absent. The same codes stand in scripts/office_panel/office_status.py. */
export const CONTROL_REASONS = Object.freeze(['auth_rejected', 'dns_failed', 'connection_failed', 'timeout', 'tls_failed', 'rate_limited',
    'lease_expired', 'local_file_error', 'signature_update_failed', 'signature_stale', 'engine_unavailable', 'no_contact',
    'printer_not_ready', 'restarting', 'program_failed', 'not_installed', 'secret_missing', 'antivirus_missing', 'other']);
/** What a PC answers after it looked at its own processes. `pending`: its start loop runs but the program was not seen yet. */
export const CONTROL_OUTCOMES = Object.freeze(['done', 'pending', 'failed', 'absent']);
/** What the portal hears. `unknown`: the PC got the command but its answer never came. */
export const CONTROL_RESULTS = Object.freeze([...CONTROL_OUTCOMES, 'offline', 'busy', 'unknown']);
const UPDATES = ['none', 'available', 'unknown'];
const COPIES = ['same', 'different'];
const MAX_COUNT = 100_000;

const isTime = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));

function readServiceReport(service) {
    if (!service || !CONTROL_STATES.includes(service.state)) return null;
    return { state: service.state,
        reason: CONTROL_REASONS.includes(service.reason) ? service.reason : null,
        last_at: isTime(service.last_at) ? service.last_at : null,
        today: Number.isInteger(service.today) && service.today >= 0 && service.today <= MAX_COUNT ? service.today : null };
}

/**
 * Copies only the known fields of a PC's report, so nothing else can be stored or shown.
 * @returns {object|null} The report, or null when it is not one.
 */
export function readControlReport(value) {
    if (!value || typeof value !== 'object' || !value.services || typeof value.services !== 'object') return null;
    const services = {};
    for (const name of CONTROL_SERVICES) {
        const service = readServiceReport(value.services[name]);
        if (service) services[name] = service;
    }
    if (Object.keys(services).length === 0) return null;
    return { services,
        program: typeof value.program === 'string' && /^[0-9a-f]{7,12}$/.test(value.program) ? value.program : null,
        program_at: isTime(value.program_at) ? value.program_at : null,
        update: UPDATES.includes(value.update) ? value.update : 'unknown',
        print_program: COPIES.includes(value.print_program) ? value.print_program : null };
}

/** @returns {boolean} Whether this is one of the fixed service and action pairs. */
export function isControlCommand(service, action) {
    return CONTROL_SERVICES.includes(service) && CONTROL_ACTIONS.includes(action);
}
