/** Office PCs and the secret that identifies each. A third PC is one more line here plus its secret. */
export const OFFICE_PCS = { 'okul-pc-runner-1': 'OFFICE_OCR_SECRET', 'okul-pc-runner-2': 'OFFICE_OCR_SECRET_2' };

export const LIMITS = {
    // Staff pages wait 60 seconds and the portal gives up after 52.
    timeoutMs: 50_000,
    // An idle PC sends a keep-alive every 20 seconds; after three missed ones it is treated as switched off.
    staleMs: 65_000,
    // A reading PC sends no keep-alive and ends itself after 90 seconds, so a longer silence is a dead link.
    stuckMs: 100_000,
    // An unanswered page then also goes to another PC, which still has time to finish it.
    secondTryMs: 25_000,
    // Expected time for one page until the PC has shown its own speed, and the range its average may take.
    pageMs: 9_000, minPageMs: 2_000, maxPageMs: 45_000,
    // Pages are accepted only while the PCs can still finish them within this time.
    capacityMs: 45_000,
    // The object has 128 MB of memory.
    heldBytes: 60_000_000
};
const MAX_ATTEMPTS = 2;
const PLACES_LEFT_TO_OTHERS = 2;
const MAX_PAGE_BYTES = 15_000_000;
const MAX_ANSWER_CHARS = 1_000_000;
// The PC program cuts exactly 36 characters off each frame, so a caller's id has the same form as the relay's own.
const JOB_ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SOURCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

async function hashSecret(value) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** @returns {Promise<Map<string, string>>} PC name to secret hash. A slot that repeats an earlier slot's secret is ignored. */
export async function listOfficePcs(environment) {
    const pcs = new Map();
    for (const [name, variable] of Object.entries(OFFICE_PCS)) {
        const secret = environment[variable];
        if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(secret)) continue;
        const key = await hashSecret(secret);
        if (![...pcs.values()].includes(key)) pcs.set(name, key);
    }
    return pcs;
}

/** @returns {Promise<{name: string, key: string} | null>} The PC whose secret the request carries; compared in constant time. */
export async function identifyPc(request, environment) {
    const provided = await hashSecret((request.headers.get('Authorization') || '').replace(/^Bearer /, '').slice(0, 256));
    let found = null;
    for (const [name, key] of await listOfficePcs(environment)) {
        let difference = 0;
        for (let index = 0; index < key.length; index += 1) difference |= key.charCodeAt(index) ^ provided.charCodeAt(index);
        if (difference === 0) found = { name, key };
    }
    return found;
}

/**
 * Shares one queue of pages among the connected office PCs. Every failure is a status, never an exception.
 * Pages live in memory. What must survive hibernation (who the PC is, what it is reading) lives in its socket's attachment.
 * All methods are synchronous up to their result, so no two events can interleave inside the queue.
 */
export class OfficeLink {
    constructor(context, { now = Date.now, setTimer = (run, ms) => setTimeout(run, ms), clearTimer = (timer) => clearTimeout(timer), ...limits } = {}) {
        Object.assign(this, { context, now, setTimer, clearTimer });
        this.limits = { ...LIMITS, ...limits };
        this.pcs = new Map();
        this.jobs = new Map();
        this.timer = null;
    }

    /** Sets the valid PCs. A connection can outlive a new Worker version, so one whose secret was removed or changed ends here. */
    usePcs(pcs) {
        this.pcs = new Map(pcs);
        for (const { socket, state } of this.links()) {
            if (!state.name || this.pcs.get(state.name) !== state.key) this.drop(socket, 'signed out');
        }
    }

    /** The newest connection of a PC replaces its older one, so a half-dead link cannot keep the PC out. */
    connect(socket, { name, key }) {
        const previous = this.links().filter(({ state }) => state.name === name);
        const now = this.now();
        this.pcs.set(name, key);
        this.context.acceptWebSocket(socket);
        socket.serializeAttachment({ name, key, connectedAt: now, heardAt: now, job: null, sentAt: 0,
            averageMs: previous[0]?.state.averageMs ?? this.limits.pageMs });
        this.remember(name, now);
        // The new connection is already in place, so the interrupted page can go to it.
        for (const { socket: older } of previous) this.drop(older, 'replaced');
        this.review();
    }

    /** Usable connections. A socket that is closing may still be listed by the runtime. */
    links() {
        return this.context.getWebSockets().map((socket) => ({ socket, state: socket.deserializeAttachment() ?? {} }))
            .filter(({ socket, state }) => socket.readyState === 1 && !state.gone);
    }

    lastHeard(socket, state) {
        return Math.max(this.context.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0, state.heardAt ?? 0);
    }

    livePcs() {
        const now = this.now();
        return this.links().filter(({ socket, state }) => state.job
            ? now - state.sentAt < this.limits.stuckMs : now - this.lastHeard(socket, state) < this.limits.staleMs);
    }

    /**
     * Decides whether one more page fits now. Staff pages pass waiting student pages, so only pages ahead count.
     * @returns {{status: 'ok' | 'offline' | 'busy', live: Array, ahead: number}}
     */
    admit(rank, source) {
        const live = this.livePcs();
        if (live.length === 0) return { status: 'offline', live, ahead: 0 };
        const jobs = [...this.jobs.values()];
        const ahead = jobs.filter((job) => job.isQueued && job.readers.size === 0 && job.rank <= rank).length;
        const capacity = live.reduce((sum, { state }) => sum + Math.max(1, Math.floor(this.limits.capacityMs / state.averageMs)), 0);
        const isFull = live.filter(({ state }) => state.job).length + ahead >= capacity;
        // One address leaves two places free: a campus shares one address, yet a bulk upload cannot shut out the others.
        const isOverShare = rank > 0 && source !== undefined
            && jobs.filter((job) => job.source === source).length >= Math.max(1, capacity - PLACES_LEFT_TO_OTHERS);
        return { status: isFull || isOverShare ? 'busy' : 'ok', live, ahead };
    }

    /**
     * @param {Uint8Array} page One JPEG/PNG/PDF page.
     * @param {{priority?: 'staff' | 'other', id?: string, source?: string}} [options] Staff pages go first; staff is the
     * default. `id` is an unguessable UUID chosen by the caller, needed only to cancel. `source` is an opaque hash of the
     * sender and limits its share of the queue; it has no effect on staff pages.
     * @returns {Promise<{status: string, lines?: Array}>}
     */
    read(page, options) {
        if (!(page instanceof Uint8Array) || page.length === 0 || page.length > MAX_PAGE_BYTES) return Promise.resolve({ status: 'failed' });
        const { id = crypto.randomUUID(), source } = options ?? {};
        if (!JOB_ID_PATTERN.test(id) || (source !== undefined && !SOURCE_PATTERN.test(source))) return Promise.resolve({ status: 'failed' });
        this.review();
        const rank = options?.priority === 'other' ? 1 : 0;
        const { status } = this.admit(rank, source);
        if (status !== 'ok') return Promise.resolve({ status });
        // A PC may still read a page whose caller is gone; its late answer must not settle a new page with the same id.
        if (this.jobs.has(id) || this.links().some(({ state }) => state.job === id)) return Promise.resolve({ status: 'failed' });
        const heldBytes = [...this.jobs.values()].reduce((sum, job) => sum + (job.page?.length ?? 0), page.length);
        if (heldBytes > this.limits.heldBytes) return Promise.resolve({ status: 'busy' });
        return new Promise((resolve) => {
            this.jobs.set(id, { id, page, rank, source: rank > 0 ? source : undefined, resolve, deadline: this.now() + this.limits.timeoutMs,
                isQueued: true, isRetry: false, attempts: 0, sentAt: 0, readers: new Set() });
            this.review();
        });
    }

    /** Ends a page nobody waits for. A PC already reading it stays busy until its answer, which is then ignored. */
    cancel(id) {
        const job = this.jobs.get(id);
        if (!job) return;
        this.settle(job, { status: 'cancelled' });
        this.review();
    }

    /**
     * Expected time for one more page: until a PC starts it, and for the reading itself. Pages sent later are unknown.
     * @returns {{status: 'ok', pageMs: number, waitMs: number} | {status: 'offline' | 'busy'}}
     */
    estimate(options) {
        this.review();
        const { status, live, ahead } = this.admit(options?.priority === 'other' ? 1 : 0, options?.source);
        if (status !== 'ok') return { status };
        const now = this.now();
        const pcs = live.map(({ state }) => ({ pageMs: state.averageMs,
            freeInMs: state.job ? Math.max(0, state.sentAt + state.averageMs - now) : 0 }));
        const takeNext = () => pcs.reduce((best, pc) => (pc.freeInMs < best.freeInMs
            || (pc.freeInMs === best.freeInMs && pc.pageMs < best.pageMs) ? pc : best));
        for (let count = 0; count < ahead; count += 1) {
            const pc = takeNext();
            pc.freeInMs += pc.pageMs;
        }
        const { pageMs, freeInMs } = takeNext();
        return { status: 'ok', pageMs: Math.round(pageMs), waitMs: Math.round(freeInMs) };
    }

    receive(socket, message) {
        const state = socket.deserializeAttachment();
        if (typeof message !== 'string' || !state?.name || state.gone) return;
        const now = this.now();
        state.heardAt = now;
        let answer = null;
        // A PC reads one page at a time, so an oversized answer can only belong to its current page.
        if (message.length > MAX_ANSWER_CHARS) answer = { id: state.job };
        else try { answer = JSON.parse(message); } catch { /* Not an answer. */ }
        const id = state.job;
        const isAnswer = Boolean(id) && answer?.id === id;
        const isRead = isAnswer && answer.ok === true && Array.isArray(answer.lines);
        if (isRead) {
            const average = state.averageMs * 0.7 + (now - state.sentAt) * 0.3;
            state.averageMs = Math.min(this.limits.maxPageMs, Math.max(this.limits.minPageMs, average));
        }
        if (isAnswer) state.job = null;
        socket.serializeAttachment(state);
        if (!isAnswer) return;
        // Without a job the caller is gone (timed out, cancelled, answered by another PC, or lost in a restart): the PC is simply free again.
        const job = this.jobs.get(id);
        job?.readers.delete(state.name);
        if (job && isRead) this.settle(job, { status: 'ok', lines: answer.lines });
        else if (job && job.readers.size === 0) this.settle(job, { status: 'failed' });
        this.review();
    }

    disconnect(socket) {
        this.drop(socket, 'closed', 1000);
        this.review();
    }

    /** Ends one connection; its page goes back to the front once, unless another PC is reading it too. */
    drop(socket, reason, code = 1012) {
        const state = socket.deserializeAttachment() ?? {};
        if (state.gone) return;
        socket.serializeAttachment({ ...state, job: null, gone: true });
        if (state.name) this.remember(state.name, this.lastHeard(socket, state));
        try { socket.close(code, reason); } catch { /* Already closed. */ }
        const job = this.jobs.get(state.job);
        if (!job) return;
        job.readers.delete(state.name);
        if (job.readers.size > 0 || job.isQueued) return;
        if (job.attempts < MAX_ATTEMPTS) job.isQueued = job.isRetry = true;
        else this.settle(job, { status: 'offline' });
    }

    /** Applies every due rule: stuck PCs, expired pages, second tries, free PCs. Runs after each event and at the next due time. */
    review() {
        const now = this.now();
        for (const { socket, state } of this.links()) {
            if (state.job && now - state.sentAt >= this.limits.stuckMs) this.drop(socket, 'stuck');
        }
        for (const job of this.jobs.values()) if (now >= job.deadline) this.settle(job, { status: 'timeout' });
        const names = this.livePcs().map(({ state }) => state.name);
        for (const job of this.jobs.values()) {
            if (!job.isQueued && job.attempts < MAX_ATTEMPTS && now - job.sentAt >= this.limits.secondTryMs
                && names.some((name) => !job.readers.has(name))) job.isQueued = job.isRetry = true;
        }
        while (this.sendNext());
        if (this.jobs.size > 0 && this.livePcs().length === 0) for (const job of this.jobs.values()) this.settle(job, { status: 'offline' });
        this.schedule();
    }

    /** Gives the fastest free PC its next page. @returns {boolean} Whether a page was sent or a broken PC was dropped. */
    sendNext() {
        const queue = [...this.jobs.values()].filter((job) => job.isQueued)
            .sort((a, b) => a.rank - b.rank || Number(b.isRetry) - Number(a.isRetry));
        const free = this.livePcs().filter(({ state }) => !state.job).sort((a, b) => a.state.averageMs - b.state.averageMs);
        for (const { socket, state } of free) {
            const job = queue.find((candidate) => !candidate.readers.has(state.name));
            if (!job) continue;
            const now = this.now();
            socket.serializeAttachment({ ...state, job: job.id, sentAt: now });
            Object.assign(job, { isQueued: false, attempts: job.attempts + 1, sentAt: now });
            job.readers.add(state.name);
            const frame = new Uint8Array(job.id.length + job.page.length);
            frame.set(new TextEncoder().encode(job.id));
            frame.set(job.page, job.id.length);
            // The last attempt needs no kept copy.
            if (job.attempts === MAX_ATTEMPTS) job.page = null;
            try { socket.send(frame); } catch { this.drop(socket, 'send failed'); }
            return true;
        }
        return false;
    }

    /** One timer, only while pages wait: without one the object can hibernate. */
    schedule() {
        this.clearTimer(this.timer);
        this.timer = null;
        if (this.jobs.size === 0) return;
        const now = this.now();
        const due = this.links().filter(({ state }) => state.job).map(({ state }) => state.sentAt + this.limits.stuckMs);
        for (const job of this.jobs.values()) {
            due.push(job.deadline);
            const secondTryAt = job.sentAt + this.limits.secondTryMs;
            if (!job.isQueued && job.attempts < MAX_ATTEMPTS && secondTryAt > now) due.push(secondTryAt);
        }
        this.timer = this.setTimer(() => this.review(), Math.max(1, Math.min(...due) - now));
    }

    settle(job, result) {
        this.jobs.delete(job.id);
        job.resolve(result);
    }

    /** Stores only a PC's name and its last contact, for the staff screen. The synchronous API keeps the queue uninterrupted. */
    remember(name, time) {
        const { kv } = this.context.storage;
        kv.put(`seen:${name}`, Math.max(time, kv.get(`seen:${name}`) ?? 0));
    }

    /** @returns {Array<{name: string, state: 'ready' | 'reading' | 'offline', last_seen_at: string}>} PCs that connected at least once. */
    status() {
        this.review();
        const links = this.links();
        const live = this.livePcs();
        return [...this.pcs.keys()].flatMap((name) => {
            const stored = this.context.storage.kv.get(`seen:${name}`);
            if (!stored) return [];
            const seen = links.filter(({ state }) => state.name === name).map(({ socket, state }) => this.lastHeard(socket, state));
            const current = live.find(({ state }) => state.name === name);
            return [{ name, state: current ? (current.state.job ? 'reading' : 'ready') : 'offline',
                last_seen_at: new Date(Math.max(stored, ...seen)).toISOString() }];
        });
    }
}
