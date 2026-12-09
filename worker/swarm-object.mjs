// The whole swarm in one Durable Object: one Swarm and one Ledger, the same
// code the Node coordinator runs (lib/protocol.mjs), with accounts and jobs
// saved in the object's SQLite database (storage.mjs).
//
// Nodes hold a WebSocket open through the Hibernation API. Messages over an
// open socket do not count as requests on the free plan, and while no work is
// open the object can sleep without dropping its sockets. When it wakes it
// has lost its memory, so each socket carries what is needed to know its node
// again (see restoreSocket in lib/protocol.mjs), and unfinished jobs start
// again from storage.

import { DurableObject } from 'cloudflare:workers';
import { createProtocol } from '../lib/protocol.mjs';
import { SwarmError } from '../lib/swarm.mjs';
import { SqlStore } from './storage.mjs';

// How often accounts are saved while work is running. Credits change with
// every confirmed task, and the free plan allows 100,000 rows written a day.
const FLUSH_EVERY_MS = 5_000;

// Nodes send this every 30 seconds so that routers and proxies keep the line
// open. Cloudflare answers it itself, without waking the object or counting it.
const PING = JSON.stringify({ type: 'ping' });
const PONG = JSON.stringify({ type: 'pong' });

// More open sockets than this and new ones are turned away. Each node needs
// one; the rest of the limits are in lib/protocol.mjs.
const MAX_SOCKETS = 2500;

export function configFrom(env) {
  return {
    apiKey: env.SWARM_API_KEY ?? '',
    sourceUrl: env.SOURCE_URL || undefined,
    strictPairing: env.STRICT_PAIRING === 'true',
    pollMs: 20_000,
    github: { clientId: env.GITHUB_CLIENT_ID ?? '', clientSecret: env.GITHUB_CLIENT_SECRET ?? '' },
    // The pages that call this coordinator are the ones sign-in may return to.
    returnOrigins: String(env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  };
}

// With the ANTHROPIC_API_KEY secret set, Claude takes a second look at text
// before the front page shows it (review.mjs). The SDK is loaded the first
// time it is needed, so without the key it is never loaded at all.
function reviewerFrom(env, store) {
  if (!env.ANTHROPIC_API_KEY) return null;
  let review = null;
  return async (fields) => {
    review ??= (await import('./review.mjs')).createReviewer({ apiKey: env.ANTHROPIC_API_KEY, store });
    return review(fields);
  };
}

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export class SwarmObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const store = new SqlStore(ctx.storage);
    this.protocol = createProtocol({ ...configFrom(env), review: reviewerFrom(env, store) }, { store });
    this.maxBodyBytes = this.protocol.config.maxBodyBytes;
    this.conns = new WeakMap();
    this.timer = null;
    this.flushedAt = Date.now();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    for (const ws of ctx.getWebSockets()) this.protocol.restoreSocket(this.connOf(ws));
    this.protocol.wake();
    this.schedule();
  }

  // The connection object lib/protocol.mjs expects, around one WebSocket.
  // Its state lives in the socket's attachment, which survives hibernation.
  connOf(ws) {
    let conn = this.conns.get(ws);
    if (conn) return conn;
    const attachment = ws.deserializeAttachment() ?? {};
    conn = {
      state: attachment.state ?? {},
      address: attachment.address ?? null,
      local: false,
      save: () => ws.serializeAttachment({ address: conn.address, state: conn.state }),
      send: (message) => {
        try {
          ws.send(JSON.stringify(message));
        } catch {
          // Already closed; the close handler tidies up.
        }
      },
      close: (code, reason) => {
        try {
          ws.close(code, reason);
        } catch {
          // Already closed.
        }
      },
    };
    this.conns.set(ws, conn);
    return conn;
  }

  // While anything waits on the clock (open tasks, leases, parked polls) a
  // one-second timer sweeps, as in the Node coordinator. With nothing open the
  // timer stops, which lets the object hibernate.
  schedule() {
    if (this.timer || !this.protocol.busy()) return;
    this.timer = setInterval(() => {
      this.protocol.tick();
      this.flushIfDue();
      if (!this.protocol.busy()) {
        clearInterval(this.timer);
        this.timer = null;
        this.flush();
      }
    }, 1000);
  }

  flush() {
    this.protocol.flush();
    this.flushedAt = Date.now();
  }

  flushIfDue() {
    if (Date.now() - this.flushedAt >= FLUSH_EVERY_MS) this.flush();
  }

  // After every request or message: save now if no timer will do it later.
  settle() {
    if (this.timer) this.flushIfDue();
    else this.flush();
    this.schedule();
  }

  async fetch(request) {
    const url = new URL(request.url);
    const address = request.headers.get('cf-connecting-ip');

    if (url.pathname === '/api/nodes/socket') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json(426, { error: 'this address takes a WebSocket' });
      // A browser says which page opened the socket. Only the swarm's own pages
      // may, so another site cannot ask questions on its visitors' allowance.
      // The native app is not a browser and sends no Origin.
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin && !this.protocol.config.returnOrigins.includes(origin)) {
        return json(403, { error: 'only the swarm’s own pages may connect here' });
      }
      if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return json(503, { error: 'the swarm is full right now; try again later' });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ address, state: {} });
      return new Response(null, { status: 101, webSocket: client });
    }

    const declared = Number(request.headers.get('content-length') ?? 0);
    if (declared > this.maxBodyBytes) return json(413, { error: 'request body too large' });
    let body = null;
    const answer = await this.protocol.handle({
      method: request.method,
      url,
      header: (name) => request.headers.get(name) ?? undefined,
      body: async () => {
        if (body) return body;
        body = new Uint8Array(await request.arrayBuffer());
        if (body.byteLength > this.maxBodyBytes) throw new SwarmError(413, 'request body too large');
        return body;
      },
      address,
      local: false, // there is no operator's machine here: free jobs need SWARM_API_KEY
      signal: request.signal,
    });
    this.settle();
    if (!answer) return json(404, { error: 'not found' });
    const { status, headers, body: content } = answer;
    if (status === 499) return new Response(null, { status: 204 });
    if (typeof content === 'string' || content instanceof Uint8Array || status === 204 || status === 302) {
      return new Response(status === 204 || status === 302 ? null : content, { status, headers });
    }
    // A stream of lines, such as a job's download.
    const iterator = content[Symbol.asyncIterator]();
    const stream = new ReadableStream({
      async pull(controller) {
        const { value, done } = await iterator.next();
        if (done) controller.close();
        else controller.enqueue(new TextEncoder().encode(value));
      },
    });
    return new Response(stream, { status, headers });
  }

  webSocketMessage(ws, message) {
    this.protocol.socketMessage(this.connOf(ws), message instanceof ArrayBuffer ? new Uint8Array(message) : message);
    this.settle();
  }

  webSocketClose(ws, code, reason) {
    this.protocol.socketClosed(this.connOf(ws));
    this.connOf(ws).close(code === 1005 || code === 1006 ? 1000 : code, reason);
    this.settle();
  }

  webSocketError(ws) {
    this.protocol.socketClosed(this.connOf(ws));
    this.settle();
  }
}
