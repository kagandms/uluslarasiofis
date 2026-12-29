import { CONTROL_OUTCOMES, isControlCommand, readControlReport } from '../../src/shared/officeControl.js';

/** The control links live in their own object, so nothing here can touch a reading link or its queue. */
export const CONTROL_HUB = 'office-control';
export const CONTROL_LIMITS = {
    // The PC refuses a command older than this, measured with the relay's clock.
    commandMs: 30_000,
    // Stopping, looking again and starting take up to a minute on a slow PC.
    answerMs: 90_000,
    // The PC sends a keep-alive every 20 seconds; after three missed ones it counts as unreachable.
    staleMs: 65_000
};
const MAX_MESSAGE_CHARS = 4_000;

/**
 * Passes fixed commands from the portal to an office PC and keeps each PC's last report for the staff screen.
 * A command is sent at once over the open link or not at all; none is ever stored.
 */
export class OfficeControl {
    constructor(context, { now = Date.now, setTimer = (run, ms) => setTimeout(run, ms), clearTimer = (timer) => clearTimeout(timer), ...limits } = {}) {
        Object.assign(this, { context, now, setTimer, clearTimer });
        this.limits = { ...CONTROL_LIMITS, ...limits };
        this.pcs = new Map();
        this.waiting = new Map();
    }

    /** Sets the valid PCs and ends a link whose secret was removed or changed. */
    usePcs(pcs) {
        this.pcs = new Map(pcs);
        for (const { socket, state } of this.links()) if (this.pcs.get(state.name) !== state.key) this.drop(socket, 'signed out');
    }

    connect(socket, { name, key }) {
        const previous = this.links().filter(({ state }) => state.name === name);
        const now = this.now();
        this.pcs.set(name, key);
        this.context.acceptWebSocket(socket);
        socket.serializeAttachment({ name, key, heardAt: now });
        for (const { socket: older } of previous) this.drop(older, 'replaced');
        this.remember(name, now);
        // The PC measures the age of a command with this clock, so a wrong Windows clock does no harm.
        socket.send(JSON.stringify({ type: 'hello', now }));
    }

    links() {
        return this.context.getWebSockets().map((socket) => ({ socket, state: socket.deserializeAttachment() ?? {} }))
            .filter(({ socket, state }) => socket.readyState === 1 && !state.gone);
    }

    lastHeard(socket, state) {
        return Math.max(this.context.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0, state.heardAt ?? 0);
    }

    /** A PC that is carrying out a command sends no keep-alive, so its silence is not counted. */
    findLive(name) {
        return this.links().find(({ socket, state }) => state.name === name
            && (this.waiting.has(name) || this.now() - this.lastHeard(socket, state) < this.limits.staleMs));
    }

    /** @returns {Promise<{status: string}>} `done` only after the PC saw its process stop or run. */
    command(name, service, action) {
        if (!isControlCommand(service, action)) return Promise.resolve({ status: 'failed' });
        if (this.waiting.has(name)) return Promise.resolve({ status: 'busy' });
        const live = this.pcs.has(name) ? this.findLive(name) : null;
        if (!live) return Promise.resolve({ status: 'offline' });
        const id = crypto.randomUUID();
        try {
            live.socket.send(JSON.stringify({ type: 'command', id, service, action, issued_at: this.now(), expires_at: this.now() + this.limits.commandMs }));
        } catch {
            this.drop(live.socket, 'send failed');
            return Promise.resolve({ status: 'offline' });
        }
        return new Promise((resolve) => {
            const timer = this.setTimer(() => this.settle(name, 'unknown'), this.limits.answerMs);
            this.waiting.set(name, { id, socket: live.socket, resolve, timer });
        });
    }

    settle(name, status) {
        const waiting = this.waiting.get(name);
        if (!waiting) return;
        this.waiting.delete(name);
        this.clearTimer(waiting.timer);
        waiting.resolve({ status });
    }

    receive(socket, message) {
        const state = socket.deserializeAttachment();
        if (typeof message !== 'string' || message.length > MAX_MESSAGE_CHARS || !state?.name || state.gone) return;
        let value = null;
        try { value = JSON.parse(message); } catch { return; }
        const now = this.now();
        socket.serializeAttachment({ ...state, heardAt: now });
        const report = readControlReport(value?.report);
        // The report comes with the answer, so the staff screen shows the new state at once.
        if (report) this.context.storage.kv.put(`report:${state.name}`, { report, at: now });
        this.remember(state.name, now);
        if (value?.type === 'result' && value.id === this.waiting.get(state.name)?.id && CONTROL_OUTCOMES.includes(value.outcome)) {
            this.settle(state.name, value.outcome);
        }
    }

    disconnect(socket) { this.drop(socket, 'closed', 1000); }

    drop(socket, reason, code = 1012) {
        const state = socket.deserializeAttachment() ?? {};
        if (state.gone) return;
        socket.serializeAttachment({ ...state, gone: true });
        if (state.name) this.remember(state.name, this.lastHeard(socket, state));
        try { socket.close(code, reason); } catch { /* Already closed. */ }
        // The command may or may not have been carried out before the link broke.
        if (this.waiting.get(state.name)?.socket === socket) this.settle(state.name, 'unknown');
    }

    remember(name, time) {
        const { kv } = this.context.storage;
        kv.put(`seen:${name}`, Math.max(time, kv.get(`seen:${name}`) ?? 0));
    }

    /** @returns {Array<object>} PCs whose control program connected at least once, with their last report. */
    status() {
        const { kv } = this.context.storage;
        return [...this.pcs.keys()].flatMap((name) => {
            const stored = kv.get(`seen:${name}`);
            if (!stored) return [];
            const live = this.findLive(name);
            const { report = null, at = null } = kv.get(`report:${name}`) ?? {};
            return [{ name, connected: Boolean(live), report, reported_at: at === null ? null : new Date(at).toISOString(),
                last_seen_at: new Date(Math.max(stored, live ? this.lastHeard(live.socket, live.state) : 0)).toISOString() }];
        });
    }
}
