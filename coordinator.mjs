#!/usr/bin/env node
// The coordinator: serves the donate page, hands tasks to nodes over a
// WebSocket or plain HTTP long-polling, and exposes a small job API. What it
// says and does is in lib/protocol.mjs, shared with the Cloudflare Worker in
// worker/; this file is the Node web server around it. No dependencies.
//
// Everything the swarm computes is public: anyone can read a job's texts and
// download its embeddings. Donors earn credits for confirmed work and spend
// them to queue jobs of their own.

import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { SwarmError } from './lib/swarm.mjs';
import { ensureCertificate } from './lib/certs.mjs';
import { createProtocol } from './lib/protocol.mjs';
import { acceptWebSocket } from './lib/websocket.mjs';
import { Store } from './lib/store.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
};
const PAGES = { '/': '/index.html', '/donate': '/donate.html', '/dashboard': '/dashboard.html', '/submit': '/submit.html' };
// The lending page used to live at "/". Links that carry its switches, such
// as /?trusted=1, are sent on to where it lives now.
const DONATE_FLAGS = ['trusted', 'cheat', 'collude', 'cpu', 'llm', 'autostart'];

export function createCoordinator(options = {}) {
  const store = options.dataDir ? new Store(options.dataDir) : null;
  const protocol = createProtocol(
    {
      apiKey: process.env.SWARM_API_KEY ?? '',
      github: { clientId: process.env.GITHUB_CLIENT_ID ?? '', clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '' },
      dataDir: null,
      ...options,
    },
    { store },
  );
  const { swarm, ledger, catalogue, config: cfg } = protocol;

  const sweeper = setInterval(() => {
    protocol.tick();
    protocol.flush();
  }, 1000);
  sweeper.unref();

  // The operator's own machine: a direct connection from this computer. A
  // tunnel or reverse proxy on this machine makes every visitor look local,
  // so also require a localhost Host header and no proxy headers.
  function isLocal(req) {
    const address = req.socket.remoteAddress ?? '';
    const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '');
    const direct = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
    const proxied = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip'].some((name) => name in req.headers);
    return loopback && direct && !proxied;
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > cfg.maxBodyBytes) {
          reject(new SwarmError(413, 'request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
      });
      req.on('error', reject);
    });
  }

  // The request in the shape lib/protocol.mjs reads.
  function protocolRequest(req, res, url) {
    const hangUp = new AbortController();
    res.once('close', () => res.writableFinished || hangUp.abort());
    let body = null;
    return {
      method: req.method,
      url,
      header: (name) => {
        const value = req.headers[name.toLowerCase()];
        return Array.isArray(value) ? value.join(', ') : value;
      },
      body: () => (body ??= readBody(req)),
      address: req.socket.remoteAddress ?? null,
      local: isLocal(req),
      signal: hangUp.signal,
    };
  }

  async function send(res, answer) {
    if (res.destroyed) return;
    res.writeHead(answer.status, answer.headers);
    const { body } = answer;
    if (typeof body === 'string' || body instanceof Uint8Array) return res.end(body);
    for await (const chunk of body) {
      if (!res.write(chunk)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
      if (res.destroyed) return;
    }
    res.end();
  }

  // A person who follows a dead link gets a page, not a line of JSON.
  async function notFoundPage(res) {
    const content = await readFile(path.join(PUBLIC_DIR, '404.html')).catch(() => null);
    if (!content) throw new SwarmError(404, 'not found');
    res.writeHead(404, { 'content-type': CONTENT_TYPES['.html'], 'cache-control': 'no-cache' });
    res.end(content);
  }

  async function serveStatic(res, pathname) {
    const relative = PAGES[pathname] ?? pathname;
    const file = path.normalize(path.join(PUBLIC_DIR, relative));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return notFoundPage(res);
    // An address with no extension also finds the page of that name, as it
    // does on a static host: /measure serves measure.html.
    const candidates = path.extname(file) ? [file] : [file, `${file}.html`];
    let content;
    let served;
    for (const candidate of candidates) {
      content = await readFile(candidate).catch(() => null);
      served = candidate;
      if (content) break;
    }
    if (!content) return notFoundPage(res);
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[path.extname(served)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(content);
  }

  async function route(req, res) {
    // The address as the browser used it, so the coordinator knows its own
    // origin (sign-in returns only to it, or to pages it was told to trust).
    let url;
    try {
      url = new URL(req.url, `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host || 'localhost'}`);
    } catch {
      url = new URL(req.url, 'http://localhost'); // a Host header that is not a host
    }
    const answer = await protocol.handle(protocolRequest(req, res, url));
    if (answer) {
      await send(res, answer);
      req.resume(); // a body nobody read must still be drained
      return undefined;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new SwarmError(405, 'method not allowed');
    if (url.pathname === '/' && DONATE_FLAGS.some((flag) => url.searchParams.has(flag))) {
      res.writeHead(302, { location: `/donate${url.search}`, 'cache-control': 'no-store' });
      return res.end();
    }
    return serveStatic(res, url.pathname);
  }

  const handler = (req, res) => {
    route(req, res).catch((error) => {
      const status = error instanceof SwarmError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) return res.end();
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ error: status === 500 ? 'internal error' : error.message }));
    });
  };

  // Nodes that hold a WebSocket open instead of long-polling.
  const connections = new Set();
  function upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/api/nodes/socket') {
      socket.end('HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n');
      return;
    }
    const conn = { state: {}, save() {}, address: req.socket.remoteAddress ?? null, local: isLocal(req) };
    const ws = acceptWebSocket(req, socket, head, {
      maxBytes: cfg.maxBodyBytes,
      onMessage: (data) => protocol.socketMessage(conn, data),
      onClose: () => {
        connections.delete(ws);
        protocol.socketClosed(conn);
      },
    });
    if (!ws) return;
    connections.add(ws);
    conn.send = (message) => ws.send(JSON.stringify(message));
    conn.close = (code, reason) => ws.close(code, reason);
  }

  const server = http.createServer(handler);
  server.on('upgrade', upgrade);
  const servers = [server];

  return {
    server,
    swarm,
    config: cfg,
    // A second listener over TLS, sharing the same swarm.
    secureServer(tls) {
      const secure = https.createServer(tls, handler);
      secure.on('upgrade', upgrade);
      servers.push(secure);
      return secure;
    },
    ledger,
    catalogue,
    close() {
      clearInterval(sweeper);
      protocol.close();
      for (const ws of [...connections]) ws.close(1001, 'coordinator shutting down');
      return Promise.all(
        servers.map(
          (each) =>
            new Promise((resolve) => {
              each.close(resolve);
              each.closeAllConnections?.();
            }),
        ),
      );
    },
  };
}

// ---- command line ------------------------------------------------------------

function parseArgs(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    flags[key] = next === undefined || next.startsWith('--') ? true : argv[++i];
  }
  return flags;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    console.log(`Usage: node coordinator.mjs [options]

  --port <n>          port to listen on (default 8787)
  --host <addr>       address to bind (default 127.0.0.1; use 0.0.0.0 to let other machines join)
  --model <id>        Hugging Face embedding model for every node (default Xenova/all-MiniLM-L6-v2)
  --dtype <type>      model precision for every node (default fp32)
  --chunk <n>         texts per task (default 16)
  --replication <n>   agreeing results needed per task (default 2)
  --threshold <x>     cosine similarity two results must reach to agree (default 0.999)
  --https             also serve HTTPS, with a certificate made for this machine's local addresses
  --https-port <n>    port for HTTPS (default 8443)
  --data <dir>        where accounts and jobs are saved (default ./data)
  --no-save           keep everything in memory and lose it on exit
  --strict-pairing    never let two nodes from one account or address verify each other
  --catalogue <file>  JSON list of language models to offer instead of the built-in one (see lib/catalogue.mjs)
  --llm-model <id>    offer only this Hugging Face model, to browser nodes
  --llm-dtype <type>  its precision for every node (default q4f16)
  --private-pool      run as a private pool, for machines you control: allows a fee,
                      granting credits and unlisted jobs. A public swarm has none of these
  --fee <fraction>    private pools only: the operator's cut on top of what a job pays the nodes (default 0.1)
  --source-url <url>  where this version's source can be had, served at /source
                      (set it if you run a modified version: the licence requires it)
  --margin-tolerance <x>  how far below the model's top choice a written token may score (default 0.5)
  --score-tolerance <x>   how far two checkers' scores may differ and still agree (default 0.25)

Jobs and their results are public. Donors queue jobs with credits they earned.
The operator queues free jobs from this machine, or with SWARM_API_KEY if set.`);
    process.exit(0);
  }
  const number = (value) => (value === undefined ? undefined : Number(value));
  const port = number(flags.port) ?? 8787;
  const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
  const options = {
    chunkSize: number(flags.chunk),
    replication: number(flags.replication),
    threshold: number(flags.threshold),
  };
  if (typeof flags.model === 'string') options.model = flags.model;
  if (typeof flags.dtype === 'string') options.dtype = flags.dtype;
  if (flags['strict-pairing']) options.strictPairing = true;
  if (flags['private-pool']) options.privatePool = true;
  if (typeof flags['source-url'] === 'string') options.sourceUrl = flags['source-url'];
  if (typeof flags['llm-model'] === 'string') options.llmModel = flags['llm-model'];
  if (typeof flags.catalogue === 'string') options.catalogue = JSON.parse(readFileSync(path.resolve(flags.catalogue), 'utf8'));
  if (typeof flags['llm-dtype'] === 'string') options.llmDtype = flags['llm-dtype'];
  options.marginTolerance = number(flags['margin-tolerance']);
  options.scoreTolerance = number(flags['score-tolerance']);
  if (flags.fee !== undefined && Number.isFinite(Number(flags.fee))) options.fee = Math.max(0, Number(flags.fee));
  if (!flags['no-save']) options.dataDir = path.resolve(typeof flags.data === 'string' ? flags.data : path.join(ROOT_DIR, 'data'));
  const coordinator = createCoordinator(options);
  const { server, config } = coordinator;
  if (flags.https) {
    const httpsPort = number(flags['https-port']) ?? 8443;
    const tls = ensureCertificate(path.join(ROOT_DIR, '.certs'));
    coordinator.secureServer({ cert: tls.cert, key: tls.key }).listen(httpsPort, host, () => {
      const reachable = tls.names.filter((name) => name !== '::1' && name !== '127.0.0.1');
      console.log(`  HTTPS (${tls.issuer} certificate) on port ${httpsPort}:`);
      for (const name of reachable) console.log(`    https://${name}:${httpsPort}/`);
      if (tls.issuer === 'mkcert') {
        console.log(`  other devices will show a certificate warning unless they trust ${tls.rootCA}`);
      } else {
        console.log('  the certificate is self-signed, so every browser will show a warning first');
      }
    });
  }
  server.listen(port, host, () => {
    console.log(`gpu-swarm coordinator on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
    console.log(`  embedding model ${config.model} (${config.dtype})`);
    console.log(`  language models ${coordinator.catalogue.bySize.map((model) => model.id).join(', ')}`);
    console.log(
      config.privatePool
        ? `  private pool: ${Math.round(config.fee * 100)}% fee on paid jobs, credits can be granted, jobs may be unlisted`
        : '  public swarm: no fee, credits cannot be bought, every job is public',
    );
    console.log(`  donate page  /            dashboard  /dashboard`);
    console.log(`  free operator jobs: ${config.apiKey ? 'with SWARM_API_KEY' : 'from this machine only'}`);
    console.log(`  saving to ${config.dataDir ?? 'nowhere (memory only)'}`);
  });
}
