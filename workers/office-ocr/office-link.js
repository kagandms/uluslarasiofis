// Staff pages wait 60 seconds; a dense form takes about 9 on the office PC, so five can queue.
export const READ_TIMEOUT_MS = 50_000;
// The PC sends a keep-alive every 20 seconds; after three missed ones it is treated as switched off.
export const STALE_LINK_MS = 65_000;
export const MAX_WAITING_PAGES = 5;
const MAX_PAGE_BYTES = 15_000_000;
const MAX_ANSWER_CHARS = 1_000_000;

/** @param {Request} request PC request. @param {unknown} secret Configured secret. @returns {Promise<boolean>} Constant-time match. */
export async function isLinkAuthorized(request, secret) {
    if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(secret)) return false;
    const provided = (request.headers.get('Authorization') || '').replace(/^Bearer /, '').slice(0, 256);
    const [expected, actual] = await Promise.all([secret, provided].map(async (value) =>
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))));
    return expected.reduce((difference, byte, index) => difference | (byte ^ actual[index]), 0) === 0;
}

/** Sends pages to the connected office PC and matches its answers. Every failure is a status, never an exception. */
export class OfficeLink {
    constructor(context, { now = Date.now, timeoutMs = READ_TIMEOUT_MS } = {}) {
        this.context = context;
        this.now = now;
        this.timeoutMs = timeoutMs;
        this.waiting = new Map();
    }

    /** The newest connection replaces older ones, so a half-dead link cannot keep the PC out. */
    connect(socket) {
        for (const previous of this.context.getWebSockets()) {
            this.disconnect(previous);
            previous.close(1012, 'replaced');
        }
        this.context.acceptWebSocket(socket);
        socket.serializeAttachment({ connectedAt: this.now() });
    }

    findSocket() {
        return this.context.getWebSockets().find((socket) => {
            const lastSeen = this.context.getWebSocketAutoResponseTimestamp(socket)?.getTime()
                ?? socket.deserializeAttachment()?.connectedAt ?? 0;
            return socket.readyState === 1 && this.now() - lastSeen < STALE_LINK_MS;
        });
    }

    /** @param {Uint8Array} page One JPEG/PNG/PDF page. @returns {Promise<{status: string, lines?: Array}>} */
    read(page) {
        if (!(page instanceof Uint8Array) || page.length === 0 || page.length > MAX_PAGE_BYTES) return Promise.resolve({ status: 'failed' });
        const socket = this.findSocket();
        if (!socket) return Promise.resolve({ status: 'offline' });
        if (this.waiting.size >= MAX_WAITING_PAGES) return Promise.resolve({ status: 'busy' });
        const id = crypto.randomUUID();
        const frame = new Uint8Array(id.length + page.length);
        frame.set(new TextEncoder().encode(id));
        frame.set(page, id.length);
        return new Promise((resolve) => {
            // A timed-out page keeps its place until the PC answers, so a slow PC is not sent an ever longer queue.
            const timer = setTimeout(() => resolve({ status: 'timeout' }), this.timeoutMs);
            this.waiting.set(id, { socket, resolve, timer });
            try { socket.send(frame); } catch { this.settle(id, { status: 'offline' }); }
        });
    }

    receive(socket, message) {
        if (typeof message !== 'string' || message.length > MAX_ANSWER_CHARS) return;
        let answer;
        try { answer = JSON.parse(message); } catch { return; }
        if (this.waiting.get(answer?.id)?.socket !== socket) return;
        this.settle(answer.id, answer.ok === true && Array.isArray(answer.lines)
            ? { status: 'ok', lines: answer.lines } : { status: 'failed' });
    }

    disconnect(socket) {
        for (const [id, entry] of this.waiting) if (entry.socket === socket) this.settle(id, { status: 'offline' });
    }

    settle(id, result) {
        const entry = this.waiting.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.waiting.delete(id);
        entry.resolve(result);
    }
}
