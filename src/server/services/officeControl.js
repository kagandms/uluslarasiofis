import { CONTROL_RESULTS, readControlReport } from '../../shared/officeControl.js';

// The staff page waits for this answer, so a slow relay counts as unknown.
const STATUS_LIMIT_MS = 2_000;
// Slightly longer than the relay's own limit, so the relay normally answers first.
const COMMAND_LIMIT_MS = 95_000;
const MAX_PCS = 20;
const PC_NAME = /^[A-Za-z0-9_-]{1,64}$/;

async function race(call, limitMs) {
    let timer;
    const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), limitMs); });
    try {
        return await Promise.race([call(), limit]);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

const isTime = (value) => typeof value === 'string' && value.length <= 32 && Number.isFinite(Date.parse(value));

/**
 * Lists the office PCs the staff page can control. Null means unknown: no relay, an older relay, or no valid answer in time.
 * @returns {Promise<Array<{name: string, connected: boolean, last_seen_at: string, reported_at: string|null, report: object|null}>|null>}
 */
export async function readOfficeControls(environment, { limitMs = STATUS_LIMIT_MS } = {}) {
    if (!environment.OFFICE_OCR) return null;
    const entries = await race(() => environment.OFFICE_OCR.controls(), limitMs);
    if (!Array.isArray(entries) || entries.length > MAX_PCS
        || !entries.every((entry) => typeof entry?.name === 'string' && PC_NAME.test(entry.name) && isTime(entry.last_seen_at))) return null;
    const controls = entries.map((entry) => ({ name: entry.name, connected: entry.connected === true, last_seen_at: entry.last_seen_at,
        reported_at: isTime(entry.reported_at) ? entry.reported_at : null, report: readControlReport(entry.report) }));
    // The print agent logs no jobs, so its last work comes from the print queue.
    const printers = controls.filter(({ report }) => report?.services.printer);
    if (printers.length > 0 && environment.DB) {
        const job = await environment.DB.prepare("SELECT updated_at FROM print_jobs WHERE status='submitted' ORDER BY created_at DESC LIMIT 1").first();
        for (const { report } of printers) report.services.printer.last_at = isTime(job?.updated_at) ? job.updated_at : null;
    }
    return controls;
}

/** Sends one fixed command. Anything but a clear answer from the PC is `unknown`, never a success. @returns {Promise<string>} */
export async function sendOfficeCommand(environment, { pc, service, action }, { limitMs = COMMAND_LIMIT_MS } = {}) {
    const result = await race(() => environment.OFFICE_OCR.command(pc, service, action), limitMs);
    return CONTROL_RESULTS.includes(result?.status) ? result.status : 'unknown';
}
