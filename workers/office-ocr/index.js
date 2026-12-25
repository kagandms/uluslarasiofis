import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
import { isLinkAuthorized, OfficeLink } from './office-link.js';

function getHub(environment) {
    return environment.HUB.get(environment.HUB.idFromName('office-pc'));
}

/** Holds the office PC's one connection. Pages and answers live in memory only; nothing is stored. */
export class OfficeOcrHub extends DurableObject {
    constructor(context, environment) {
        super(context, environment);
        this.link = new OfficeLink(context);
        // The runtime answers keep-alives itself, so an idle connection costs no active time.
        context.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }

    fetch() {
        const [client, server] = Object.values(new WebSocketPair());
        this.link.connect(server);
        return new Response(null, { status: 101, webSocket: client });
    }

    read(page) { return this.link.read(page); }
    webSocketMessage(socket, message) { this.link.receive(socket, message); }
    webSocketClose(socket) { this.link.disconnect(socket); }
    webSocketError(socket) { this.link.disconnect(socket); }
}

/** Reachable only through the portal's service binding; it has no public address. */
export class PortalEntrypoint extends WorkerEntrypoint {
    read(page) { return getHub(this.env).read(page); }
}

/** Public side: accepts only the office PC's authenticated WebSocket. */
export default {
    async fetch(request, environment) {
        if (new URL(request.url).pathname !== '/link') return new Response('Not found', { status: 404 });
        if (!await isLinkAuthorized(request, environment.OFFICE_OCR_SECRET)) return new Response('Unauthorized', { status: 401 });
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Upgrade required', { status: 426 });
        return getHub(environment).fetch(request);
    }
};
