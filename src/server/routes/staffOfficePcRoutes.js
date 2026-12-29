import { requireStaff } from '../auth/staffAuth.js';
import { ApiError } from '../domain/errors.js';
import { readJsonBody } from '../http/requestBody.js';
import { readOfficeControls, sendOfficeCommand } from '../services/officeControl.js';
import { readOfficeReaders } from '../services/officeOcrReader.js';
import { isControlCommand } from '../../shared/officeControl.js';
import { createAuditEvent, createRepositories, requireMethod, requireSameOrigin } from './shared.js';
import { confirmStaffPassword } from './staffRoutes.js';

/** Who may start and stop services on the office PCs. Everyone else only sees their state. */
export const OFFICE_CONTROL_ROLES = Object.freeze(['admin']);
const CONTACT_LIMIT_MS = 120_000;
const BODY_KEYS = new Set(['pc', 'service', 'action', 'password', 'confirm_last']);

function readCommand(body) {
    const { pc, service, action, password, confirm_last: confirmLast = false } = body;
    if (Object.keys(body).some((key) => !BODY_KEYS.has(key)) || typeof pc !== 'string' || !/^okul-pc-runner-\d{1,3}$/.test(pc)
        || !isControlCommand(service, action) || typeof confirmLast !== 'boolean') {
        throw new ApiError(400, 'INVALID_OFFICE_COMMAND', 'İstek doğrulanamadı. Sayfayı yenileyip tekrar deneyin.');
    }
    return { pc, service, action, password, confirmLast };
}

/** Whether another PC is known to do the same work right now. "Unknown" counts as no, so the warning is shown. */
async function hasOtherOpenService(environment, { pc, service }, controls) {
    if (service === 'reader') {
        return (await readOfficeReaders(environment) || []).some(({ name, state }) => name !== pc && ['ready', 'reading'].includes(state));
    }
    const since = new Date(Date.now() - CONTACT_LIMIT_MS).toISOString();
    const { results } = await environment.DB.prepare("SELECT runner_id FROM scanner_heartbeats WHERE runner_id<>? AND health='ready' AND seen_at>?")
        .bind(pc, since).all();
    // A scanner that was closed a moment ago still has a fresh heartbeat.
    const isClosed = (id) => ['off', 'stopped', 'absent'].includes(controls?.find(({ name }) => name === id)?.report?.services.scanner?.state);
    return results.some(({ runner_id: id }) => !isClosed(id));
}

async function refuseUnsafeStop(environment, command, controls) {
    if (command.action !== 'stop') return;
    if (command.service === 'printer') {
        const job = await environment.DB.prepare(`SELECT id FROM print_jobs
            WHERE status IN ('leased','ready','submission_started') AND lease_until>? LIMIT 1`).bind(new Date().toISOString()).first();
        if (job) throw new ApiError(409, 'PRINTING', 'Şu an bir belge yazdırılıyor. Bitince tekrar deneyin.');
        return;
    }
    if (!command.confirmLast && !await hasOtherOpenService(environment, command, controls)) {
        throw new ApiError(409, 'LAST_SERVICE', command.service === 'scanner'
            ? 'Açık olan son belge tarama bu. Kapatırsanız yeni belgeler taranmadan bekler.'
            : 'Açık olan son belge okuma bu. Kapatırsanız belgeler okunamaz, bilgiler elle yazılır.');
    }
}

/**
 * Starts or stops one service on one office PC after asking for the staff password again.
 * The answer's status is what the PC saw; `unknown` when its answer never came.
 */
export async function handleStaffOfficePcCommand(request, environment, requestId) {
    requireMethod(request, 'POST');
    requireSameOrigin(request);
    const staff = await requireStaff(request, environment, OFFICE_CONTROL_ROLES);
    const command = readCommand(await readJsonBody(request, 4096));
    await confirmStaffPassword(request, environment, staff, command.password);
    const controls = await readOfficeControls(environment);
    await refuseUnsafeStop(environment, command, controls);

    const repositories = createRepositories(environment);
    const metadata = { officePc: command.pc, service: command.service, action: command.action };
    const record = (eventType, extra) => createAuditEvent(repositories, { eventType, actorType: 'staff', actorStaffId: staff.id, requestId,
        metadata: { ...metadata, ...extra } });
    // Written first: without a record nothing is sent.
    await record('office_pc.command_requested');
    const isConnected = controls?.some(({ name, connected }) => name === command.pc && connected);
    const status = isConnected ? await sendOfficeCommand(environment, command) : 'offline';
    try {
        await record('office_pc.command_finished', { result: status });
    } catch {
        // The command has already been carried out; its request is on record.
        console.error(JSON.stringify({ event: 'office_pc_audit_failed', status }));
    }
    return { status };
}
