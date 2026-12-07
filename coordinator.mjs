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
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Swarm, SwarmError } from './lib/swarm.mjs';
import { ensureCertificate } from './lib/certs.mjs';
import { Ledger } from './lib/ledger.mjs';
import { Catalogue, DEFAULT_CATALOGUE } from './lib/catalogue.mjs';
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
  const cfg = {
    model: 'Xenova/all-MiniLM-L6-v2',
    dtype: 'fp32', // one precision for every node, or results will not agree
    // The language models on offer; see lib/catalogue.mjs. Setting `llmModel`
    // instead offers just that one model, to browser nodes.
    catalogue: null,
    llmModel: null,
    llmDtype: 'q4f16',
    // A public swarm has no paid features: credits cannot be bought, there is
    // no fee, and every job is public, because the machines doing the work
    // belong to strangers who can read it. A private pool, where the operator
    // controls who joins, may charge a fee, grant credits and keep jobs unlisted.
    privatePool: false,
    fee: 0.1, // private pools only: the operator's cut on top of what a job pays the nodes
    // Where the source of this running version can be had. The licence asks
    // anyone running a modified coordinator for others to point this at theirs.
    sourceUrl: 'https://github.com/honestweights/honest-weights',
    apiKey: process.env.SWARM_API_KEY ?? '',
    pollMs: 20_000,
    maxBodyBytes: 32 * 1024 * 1024,
    dataDir: null, // where accounts and jobs are saved; null keeps everything in memory
    ...options,
  };
  const catalogue = new Catalogue(
    cfg.catalogue ??
      (cfg.llmModel
        ? [{ id: 'custom', name: cfg.llmModel, runtime: 'browser', size: 1, source: { repo: cfg.llmModel, dtype: cfg.llmDtype }, credits: { write: 6, check: 2 } }]
        : DEFAULT_CATALOGUE),
  );
  const store = cfg.dataDir ? new Store(cfg.dataDir) : null;
  const ledger = new Ledger({ store });
  const swarm = new Swarm({
    ...cfg,
    // Credits to each node whose result was confirmed.
    onAgreed: (worker, credits) => worker.accountId && ledger.earn(worker.accountId, credits),
    onRevoked: (worker, credits) => worker.accountId && ledger.revoke(worker.accountId, credits),
    // A trusted node replaced a wrong answer in a job that was already saved.
    onJobCorrected: (job) => saveFinished(job),
    onJobFinished: (job) => {
      // A failed job produced nothing its owner can use, so it costs nothing.
      if (job.status === 'failed' && job.owner) {
        ledger.refund(job.owner.id, job.cost, job.paidCost);
        ledger.keepFee(-job.fee);
      }
      saveFinished(job);
    },
  });

  function saveFinished(job) {
    if (!store) return;
    if (job.status === 'complete') {
      if (job.kind === 'generate') store.saveOutputs(job.id, swarm.jobOutputs(job));
      else store.saveResult(job.id, swarm.jobResult(job).data);
    }
    store.updateJob(swarm.jobRecord(job));
  }

  // What a job pays the nodes that do it: per text, one credit to each node
  // that embeds it, or for a language job the writer's credit plus each
  // checker's. The operator's fee goes on top.
  const feeBasisPoints = cfg.privatePool ? Math.round(cfg.fee * 10_000) : 0;
  function priceOf(kind, texts, model = null) {
    const { replication } = swarm.opts;
    const perText = kind === 'generate' ? model.credits.write + replication * model.credits.check : replication;
    const toNodes = texts * perText;
    // Whole-number arithmetic. In floating point 7400 * 1.1 is
    // 8140.000000000001, which used to round a credit too high.
    const fee = Math.ceil((toNodes * feeBasisPoints) / 10_000);
    return { cost: toNodes + fee, fee };
  }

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
  // A node is told what kind of work a task is, and for language work the
  // instruction to follow and, when checking, the drafts to score.
  const sendTask = (res, task) =>
    json(res, 200, {
      taskId: task.id,
      kind: task.kind,
      texts: task.texts,
      ...(task.kind === 'embed' ? {} : { model: task.model, instruction: task.instruction, maxNewTokens: task.maxNewTokens }),
      ...(task.kind === 'score' ? { candidates: task.candidates } : {}),
    });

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
  // What a node says it can run: 'embed', and the id of each catalogue model
  // it has loaded. A node that says nothing is taken to embed.
  function setKinds(worker, kinds) {
    const listed = (Array.isArray(kinds) ? kinds : []).filter(Boolean);
    const known = listed.filter((kind) => kind === 'embed' || catalogue.has(kind));
    worker.kinds = new Set(listed.length ? known : ['embed']);
  }

  // How many online nodes hold a model, and how many of those are trusted.
  function capable(model) {
    let nodes = 0;
    let trusted = 0;
    for (const worker of swarm.workers.values()) {
      if (!worker.kinds.has(model.id) || !swarm.isOnline(worker)) continue;
      nodes += 1;
      if (worker.trusted) trusted += 1;
    }
    return { nodes, trusted };
  }

  // The catalogue as pages and donor apps see it, with live prices and node counts.
  const describeModels = () =>
    catalogue.bySize.map((model) => ({
      id: model.id,
      name: model.name,
      runtime: model.runtime,
      size: model.size,
      source: model.source,
      downloadGb: model.downloadGb,
      memoryGb: model.memoryGb,
      promptTemplate: model.promptTemplate,
      credits: model.credits,
      tested: model.tested === true,
      price: priceOf('generate', 100, model).cost / 100,
      ...capable(model),
    }));
  // The one model a browser tab is offered, in the shape the pages expect.
  const browserModel = () => {
    const model = catalogue.browser;
    return model ? { id: model.id, model: model.source.repo, dtype: model.source.dtype } : null;
  };
  const requireAccount = (req) => ledger.auth(req.headers['x-account-key']);

  // An unlisted job can only be read by its owner or the operator.
  function requireReader(req, job) {
    if (!job.unlisted) return;
    const account = req.headers['x-account-key'] ? requireAccount(req) : null;
    if (account && account.id === job.owner?.id) return;
    try {
      requireOperator(req);
    } catch {
      throw new SwarmError(404, 'no such job');
    }
  }

  function outputsOf(job) {
    if (!job.archived) return swarm.jobOutputs(job);
    if (job.status !== 'complete') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
    return store.readOutputs(job.id);
  }

  // Finished jobs from an earlier run are read from disk; current ones from memory.
  function resultOf(job) {
    if (!job.archived) return swarm.jobResult(job);
    if (job.status !== 'complete') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
    return { dim: job.dim, count: job.texts, data: store.readResult(job.id) };
  }
  const textsOf = (job) => (job.archived ? store.readTexts(job.id) : swarm.jobTexts(job));

  // One JSON object per line: {"text": ..., "embedding": [...]}, or for a
  // language job {"text": ..., "output": ...}.
  async function sendJsonl(res, job) {
    const texts = textsOf(job);
    if (job.kind === 'generate') {
      const outputs = outputsOf(job);
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'content-disposition': `attachment; filename="${job.id}.jsonl"`,
      });
      res.end(texts.map((text, i) => `${JSON.stringify({ text, output: outputs[i] })}\n`).join(''));
      return;
    }
    const { dim, data } = resultOf(job);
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
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;
    const method = req.method;
    let match;

    if (method === 'GET' && pathname === '/source') {
      res.writeHead(302, { location: cfg.sourceUrl, 'cache-control': 'no-store' });
      return res.end();
    }

    if (method === 'GET' && pathname === '/api/config') {
      return json(res, 200, {
        model: cfg.model,
        dtype: cfg.dtype,
        llm: browserModel(),
        source: cfg.sourceUrl,
        models: describeModels(),
        // The model a job gets if it asks for the best one right now.
        best: catalogue.best(capable, swarm.opts.replication).id,
        privatePool: cfg.privatePool,
        fee: feeBasisPoints / 10_000,
        creditsPerText: priceOf('embed', 1).cost,
        // Exact price for 100 texts, so pages can show a rate without rounding surprises.
        price: { embed: priceOf('embed', 100).cost / 100 },
        ...swarm.snapshot().config,
      });
    }

    if (method === 'GET' && pathname === '/api/state') {
      const snapshot = swarm.snapshot();
      return json(res, 200, {
        model: cfg.model,
        dtype: cfg.dtype,
        llm: browserModel(),
        models: describeModels(),
        donors: ledger.top(10),
        treasury: ledger.treasury,
        ...snapshot,
        jobs: snapshot.jobs.filter((job) => !job.unlisted),
      });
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

    // An account's own jobs, including unlisted ones.
    if (method === 'GET' && pathname === '/api/accounts/me/jobs') {
      const account = requireAccount(req);
      const mine = [...swarm.jobs.values()].filter((job) => job.owner?.id === account.id).reverse();
      return json(res, 200, mine.slice(0, 50).map((job) => swarm.describeJob(job)));
    }

    // Hand credits to an account. Operator only. This is where selling credits
    // plugs in: a payment provider's webhook would make this same call.
    if (method === 'POST' && pathname === '/api/accounts/grant') {
      if (!cfg.privatePool) throw new SwarmError(403, 'credits cannot be bought or granted on a public swarm; only a private pool can do that');
      requireOperator(req);
      const body = await readJson(req);
      const account = ledger.grant(String(body.account ?? ''), Number(body.credits), body.note);
      ledger.flush();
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
      setKinds(worker, body.kinds);
      return json(res, 201, { nodeId: worker.id, token: worker.token, label: worker.label });
    }

    if (method === 'POST' && pathname === '/api/nodes/poll') {
      const worker = requireWorker(req);
      req.resume();
      // A node says on every poll what it can do right now, since its
      // language model may finish loading after it joined.
      setKinds(worker, String(req.headers['x-node-kinds'] ?? '').split(','));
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
      let payload = null;
      if ((req.headers['content-type'] ?? '').includes('json')) {
        // Language work comes back as JSON; a parse failure is a malformed result.
        try {
          payload = JSON.parse(body.toString('utf8'));
        } catch {
          payload = null;
        }
      } else if (body.length % 4 === 0) {
        // Embeddings come back as little-endian float32; copy into an aligned buffer.
        payload = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
      }
      const outcome = swarm.submitResult(worker, match[1], payload, req.headers['x-compute-ms']);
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
      const kind = body.kind ?? 'embed';
      const details = {
        name: body.name,
        description: body.description,
        kind,
        instruction: body.instruction,
        maxNewTokens: body.maxNewTokens,
      };
      // A language job runs on one model: the one asked for, or the largest
      // that has enough nodes online to write and check it right now.
      let model = null;
      if (kind === 'generate') {
        const wanted = body.model ?? 'best';
        model = wanted === 'best' ? catalogue.best(capable, swarm.opts.replication) : catalogue.get(wanted);
        if (!model) throw new SwarmError(400, `no such model: ${wanted}`);
        Object.assign(details, {
          model: model.id,
          credits: model.credits,
          marginTolerance: model.marginTolerance,
          marginBan: model.marginBan,
          scoreTolerance: model.scoreTolerance,
          rivalAgreement: model.rivalAgreement,
        });
      }
      // Unlisted jobs are the paid tier: only purchased credits buy them.
      if (body.unlisted === true && !cfg.privatePool) {
        throw new SwarmError(400, 'unlisted jobs only exist in a private pool: on a public swarm the machines that run a job can read it');
      }
      const unlisted = Boolean(account) && body.unlisted === true;
      if (account) {
        if (!unlisted && body.public !== true) {
          throw new SwarmError(400, 'jobs are public: send "public": true to confirm the texts and results may be published');
        }
        const { cost, fee } = priceOf(kind, Array.isArray(body.texts) ? body.texts.length : 0, model);
        ledger.check(account, cost, { paidOnly: unlisted }); // throws with the amounts
        Object.assign(details, { owner: { id: account.id, name: account.name }, cost, fee, unlisted });
      }
      const job = swarm.createJob(body.texts, details);
      if (account) {
        job.paidCost = ledger.spend(account, job.cost, { paidOnly: unlisted });
        ledger.keepFee(job.fee);
      }
      store?.saveJob(swarm.jobRecord(job), body.texts);
      ledger.flush();
      wake();
      return json(res, 201, swarm.describeJob(job));
    }

    // Reading jobs and their results is open to everyone, unless a job is unlisted.
    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)(\/\w+)?$/))) {
      const job = swarm.getJob(match[1]);
      requireReader(req, job);
      const part = match[2] ?? '';
      if (part === '') return json(res, 200, swarm.describeJob(job));
      if (part === '/texts') return json(res, 200, textsOf(job));
      if (part === '/download') return sendJsonl(res, job);
      if (part !== '/result') throw new SwarmError(404, 'not found');
      if (job.kind === 'generate') return json(res, 200, outputsOf(job));
      const { dim, count, data } = resultOf(job);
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
    if (pathname === '/' && DONATE_FLAGS.some((flag) => url.searchParams.has(flag))) {
      res.writeHead(302, { location: `/donate${url.search}`, 'cache-control': 'no-store' });
      return res.end();
    }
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
    catalogue,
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
