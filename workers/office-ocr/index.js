import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { identifyPc, listOfficePcs, OfficeLink } from './office-link.js';

function getHub(environment) {
    return environment.HUB.get(environment.HUB.idFromName('office-pc'));
}

/** Holds the office PCs' connections. Pages and answers live in memory only; storage holds each PC's name and last contact. */
export class OfficeOcrHub extends DurableObject {
    constructor(context, environment) {
        super(context, environment);
        this.link = new OfficeLink(context);
        // The runtime answers keep-alives itself, so an idle connection costs no active time.
        context.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
        context.blockConcurrencyWhile(async () => this.link.usePcs(await listOfficePcs(environment)));
    }

    fetch(request) {
        const [client, server] = Object.values(new WebSocketPair());
        this.link.connect(server, { name: request.headers.get('X-Office-Pc'), key: request.headers.get('X-Office-Key') });
        return new Response(null, { status: 101, webSocket: client });
    }

    read(page, options) { return this.link.read(page, options); }
    cancel(id) { this.link.cancel(id); }
    estimate(options) { return this.link.estimate(options); }
    status() { return this.link.status(); }
    webSocketMessage(socket, message) { this.link.receive(socket, message); }
    webSocketClose(socket) { this.link.disconnect(socket); }
    webSocketError(socket) { this.link.disconnect(socket); }
}

/** Reachable only through the portal's service binding; it has no public address. */
export class PortalEntrypoint extends WorkerEntrypoint {
    read(page, options) { return getHub(this.env).read(page, options); }
    cancel(id) { return getHub(this.env).cancel(id); }
    estimate(options) { return getHub(this.env).estimate(options); }
    status() { return getHub(this.env).status(); }
}

/** Public side: accepts only an office PC's authenticated WebSocket. */
export default {
    async fetch(request, environment) {
        if (new URL(request.url).pathname !== '/link') return new Response('Not found', { status: 404 });
        const pc = await identifyPc(request, environment);
        if (!pc) return new Response('Unauthorized', { status: 401 });
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Upgrade required', { status: 426 });
        // The secret alone decides the name; whatever the client sent in these headers is overwritten.
        const headers = new Headers(request.headers);
        headers.set('X-Office-Pc', pc.name);
        headers.set('X-Office-Key', pc.key);
        headers.delete('Authorization');
        return getHub(environment).fetch(new Request(request, { headers }));
    }
};
