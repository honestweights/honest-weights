#!/usr/bin/env node
// The coordinator: serves the donate page, hands tasks to browser nodes over
// plain HTTP long-polling, and exposes a small job API. No dependencies.
//
// Everything the swarm computes is public: anyone can read a job's texts and
// download its embeddings. Donors earn credits for confirmed work and spend
// them to queue jobs of their own.

import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Swarm, SwarmError } from './lib/swarm.mjs';
import { ensureCertificate } from './lib/certs.mjs';
import { Ledger } from './lib/ledger.mjs';
import { Store } from './lib/store.mjs';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
const PAGES = { '/': '/index.html', '/dashboard': '/dashboard.html', '/submit': '/submit.html' };

export function createCoordinator(options = {}) {
  const cfg = {
    model: 'Xenova/all-MiniLM-L6-v2',
    dtype: 'fp32', // one precision for every node, or results will not agree
    apiKey: process.env.SWARM_API_KEY ?? '',
    pollMs: 20_000,
    maxBodyBytes: 32 * 1024 * 1024,
    dataDir: null, // where accounts and jobs are saved; null keeps everything in memory
    ...options,
  };
  const store = cfg.dataDir ? new Store(cfg.dataDir) : null;
  const ledger = new Ledger({ store });
  const swarm = new Swarm({
    ...cfg,
    // One credit per text, to each node whose result was confirmed.
    onAgreed: (worker, texts) => worker.accountId && ledger.earn(worker.accountId, texts),
    onRevoked: (worker, credits) => worker.accountId && ledger.revoke(worker.accountId, credits),
    // A trusted node replaced a wrong answer in a job that was already saved.
    onJobCorrected: (job) => {
      if (!store) return;
      store.saveResult(job.id, swarm.jobResult(job).data);
      store.updateJob(swarm.jobRecord(job));
    },
    onJobFinished: (job) => {
      // A failed job produced nothing its owner can use, so it costs nothing.
      if (job.status === 'failed' && job.owner) ledger.refund(job.owner.id, job.cost);
      if (!store) return;
      if (job.status === 'complete') store.saveResult(job.id, swarm.jobResult(job).data);
      store.updateJob(swarm.jobRecord(job));
    },
  });
  // A job costs its owner one credit for every text each node computes.
  const priceOf = (texts) => texts * swarm.opts.replication;

  // Bring back what an earlier run saved: finished jobs as they were, and
  // unfinished ones back in the queue from the start.
  for (const { record, texts } of store?.loadJobs() ?? []) {
    if (record.status === 'running') swarm.createJob(texts, record);
    else swarm.restoreArchived(record);
  }
  const waiters = new Set(); // long-polls parked until a task is available

  const json = (res, status, body) => {
    const text = JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(text);
  };
  const sendTask = (res, task) => json(res, 200, { taskId: task.id, texts: task.texts });

  // Offer open work to every parked node. Called whenever work may have appeared.
  function wake() {
    for (const waiter of [...waiters]) {
      if (waiter.worker.banned) {
        waiter.finish();
        json(waiter.res, 403, { error: 'node is banned after repeated bad results' });
        continue;
      }
      const task = swarm.nextTaskFor(waiter.worker);
      if (!task) continue;
      waiter.finish();
      sendTask(waiter.res, task);
    }
  }

  const sweeper = setInterval(() => {
    swarm.sweep();
    ledger.flush();
    wake();
  }, 1000);
  sweeper.unref();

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
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async function readJson(req) {
    const body = await readBody(req);
    try {
      return JSON.parse(body.toString('utf8') || '{}');
    } catch {
      throw new SwarmError(400, 'body is not valid JSON');
    }
  }

  const bearer = (req) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');

  // Queuing jobs for free is for the operator only: with an API key if one is
  // set, otherwise only from this machine.
  function requireOperator(req) {
    if (cfg.apiKey) {
      const given = Buffer.from(bearer(req));
      const expected = Buffer.from(cfg.apiKey);
      if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
        throw new SwarmError(401, 'a valid API key is required');
      }
      return;
    }
    const address = req.socket.remoteAddress ?? '';
    const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
    // A tunnel or reverse proxy on this machine makes every visitor look
    // local, so also require a localhost Host header and no proxy headers.
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '');
    const direct = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
    const proxied = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip'].some((name) => name in req.headers);
    if (!loopback || !direct || proxied) throw new SwarmError(403, 'jobs can only be submitted from the coordinator machine unless SWARM_API_KEY is set');
  }

  const requireWorker = (req) => swarm.authWorker(req.headers['x-node-id'], bearer(req));
  const requireAccount = (req) => ledger.auth(req.headers['x-account-key']);

  // Finished jobs from an earlier run are read from disk; current ones from memory.
  function resultOf(job) {
    if (!job.archived) return swarm.jobResult(job);
    if (job.status !== 'complete') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
    return { dim: job.dim, count: job.texts, data: store.readResult(job.id) };
  }
  const textsOf = (job) => (job.archived ? store.readTexts(job.id) : swarm.jobTexts(job));

  // One JSON object per line: {"text": ..., "embedding": [...]}.
  async function sendJsonl(res, job) {
    const { dim, data } = resultOf(job);
    const texts = textsOf(job);
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'content-disposition': `attachment; filename="${job.id}.jsonl"`,
    });
    for (let start = 0; start < texts.length; start += 200) {
      let chunk = '';
      for (let i = start; i < Math.min(start + 200, texts.length); i++) {
        const embedding = Array.from(data.subarray(i * dim, (i + 1) * dim), (x) => Math.round(x * 1e6) / 1e6);
        chunk += `${JSON.stringify({ text: texts[i], embedding })}\n`;
      }
      if (!res.write(chunk)) await Promise.race([once(res, 'drain'), once(res, 'close')]);
      if (res.destroyed) return;
    }
    res.end();
  }

  async function serveStatic(res, pathname) {
    const relative = PAGES[pathname] ?? pathname;
    const file = path.normalize(path.join(PUBLIC_DIR, relative));
    if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new SwarmError(404, 'not found');
    let content;
    try {
      content = await readFile(file);
    } catch {
      throw new SwarmError(404, 'not found');
    }
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(content);
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    const method = req.method;
    let match;

    if (method === 'GET' && pathname === '/api/config') {
      return json(res, 200, { model: cfg.model, dtype: cfg.dtype, creditsPerText: priceOf(1), ...swarm.snapshot().config });
    }

    if (method === 'GET' && pathname === '/api/state') {
      return json(res, 200, { model: cfg.model, dtype: cfg.dtype, donors: ledger.top(10), ...swarm.snapshot() });
    }

    // ---- accounts ----
    if (method === 'POST' && pathname === '/api/accounts') {
      const body = await readJson(req);
      const { account, key } = ledger.create(body);
      return json(res, 201, { key, ...ledger.describe(account) });
    }

    if (method === 'GET' && pathname === '/api/accounts/me') {
      return json(res, 200, ledger.describe(requireAccount(req)));
    }

    if (method === 'POST' && pathname === '/api/accounts/me') {
      const account = requireAccount(req);
      ledger.rename(account, (await readJson(req)).name);
      return json(res, 200, ledger.describe(account));
    }

    // ---- nodes ----
    if (method === 'POST' && pathname === '/api/nodes') {
      const body = await readJson(req);
      // A node may name the account that should earn its credits.
      const account = body.account ? ledger.auth(body.account) : null;
      // Only the operator can run a trusted node: its answers are believed.
      if (body.trusted) requireOperator(req);
      const worker = swarm.addWorker({
        label: body.label,
        device: body.device,
        accountId: account?.id ?? null,
        trusted: body.trusted === true,
        ip: req.socket.remoteAddress ?? null,
      });
      return json(res, 201, { nodeId: worker.id, token: worker.token, label: worker.label });
    }

    if (method === 'POST' && pathname === '/api/nodes/poll') {
      const worker = requireWorker(req);
      req.resume();
      const task = swarm.nextTaskFor(worker);
      if (task) return sendTask(res, task);
      // Nothing to do yet: park the request until work arrives or it times out.
      const waiter = { worker, res };
      waiter.finish = () => {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        res.off('close', waiter.finish);
        worker.waiting = false;
        worker.lastSeen = swarm.now();
      };
      waiter.timer = setTimeout(() => {
        waiter.finish();
        res.writeHead(204).end();
      }, cfg.pollMs);
      res.on('close', waiter.finish);
      worker.waiting = true;
      waiters.add(waiter);
      return undefined;
    }

    if (method === 'POST' && (match = pathname.match(/^\/api\/tasks\/([\w-]+)\/result$/))) {
      const worker = requireWorker(req);
      const body = await readBody(req);
      if (body.length % 4 !== 0) {
        swarm.strike(worker, 'malformed result');
        return json(res, 200, { status: 'rejected' });
      }
      // Copy into an aligned buffer; nodes send little-endian float32.
      const data = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
      const outcome = swarm.submitResult(worker, match[1], data, req.headers['x-compute-ms']);
      wake();
      return json(res, 200, outcome);
    }

    // ---- jobs ----
    // Queuing a job: a donor pays with credits; the operator may queue for free,
    // which is how the first credits enter circulation.
    if (method === 'POST' && pathname === '/api/jobs') {
      const account = req.headers['x-account-key'] ? requireAccount(req) : null;
      if (!account) requireOperator(req);
      const body = await readJson(req);
      const details = { name: body.name, description: body.description };
      if (account) {
        if (body.public !== true) {
          throw new SwarmError(400, 'jobs are public: send "public": true to confirm the texts and results may be published');
        }
        const cost = priceOf(Array.isArray(body.texts) ? body.texts.length : 0);
        if (ledger.balance(account) < cost) ledger.spend(account, cost); // throws with the amounts
        details.owner = { id: account.id, name: account.name };
        details.cost = cost;
      }
      const job = swarm.createJob(body.texts, details);
      if (account) ledger.spend(account, job.cost);
      store?.saveJob(swarm.jobRecord(job), body.texts);
      ledger.flush();
      wake();
      return json(res, 201, swarm.describeJob(job));
    }

    // Reading jobs and their results is open to everyone.
    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)$/))) {
      return json(res, 200, swarm.describeJob(swarm.getJob(match[1])));
    }

    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)\/texts$/))) {
      return json(res, 200, textsOf(swarm.getJob(match[1])));
    }

    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)\/download$/))) {
      return sendJsonl(res, swarm.getJob(match[1]));
    }

    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)\/result$/))) {
      const { dim, count, data } = resultOf(swarm.getJob(match[1]));
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'x-embedding-dim': String(dim),
        'x-embedding-count': String(count),
        'cache-control': 'no-store',
      });
      return res.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    }

    if (pathname.startsWith('/api/')) throw new SwarmError(404, 'not found');
    if (method !== 'GET' && method !== 'HEAD') throw new SwarmError(405, 'method not allowed');
    return serveStatic(res, pathname);
  }

  const handler = (req, res) => {
    route(req, res).catch((error) => {
      const status = error instanceof SwarmError ? error.status : 500;
      if (status === 500) console.error(error);
      if (res.headersSent) return res.end();
      return json(res, status, { error: status === 500 ? 'internal error' : error.message });
    });
  };
  const server = http.createServer(handler);
  const servers = [server];

  return {
    server,
    swarm,
    config: cfg,
    // A second listener over TLS, sharing the same swarm.
    secureServer(tls) {
      const secure = https.createServer(tls, handler);
      servers.push(secure);
      return secure;
    },
    ledger,
    close() {
      clearInterval(sweeper);
      ledger.flush();
      for (const waiter of [...waiters]) {
        waiter.finish();
        waiter.res.writeHead(204).end();
      }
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
    console.log(`  model ${config.model} (${config.dtype})`);
    console.log(`  donate page  /            dashboard  /dashboard`);
    console.log(`  free operator jobs: ${config.apiKey ? 'with SWARM_API_KEY' : 'from this machine only'}`);
    console.log(`  saving to ${config.dataDir ?? 'nowhere (memory only)'}`);
  });
}
