// What the coordinator says and does, with no web server attached. The Node
// coordinator (coordinator.mjs) and the Cloudflare Worker (worker/) both pass
// requests and WebSocket messages through this one implementation, so the two
// cannot drift apart.
//
// A request is a plain object:
//   { method, url (a URL), header(name), body() -> Promise<Uint8Array>,
//     address (the client's IP), local (true only for the operator's own
//     machine), signal (optional AbortSignal) }
// and the answer is { status, headers, body }, where body is a string, a
// Uint8Array, or an async iterable of strings to stream. A request this module
// does not handle (anything outside /api/) gets null.
//
// Nodes reach the coordinator in one of two ways. Over HTTP they long-poll
// /api/nodes/poll. Over a WebSocket they say hello once and are sent tasks as
// they appear, which costs a fraction of the requests. See socketMessage().

import { timingSafeEqual } from 'node:crypto';
import { Swarm, SwarmError, STOPPED } from './swarm.mjs';
import { Ledger, displayName } from './ledger.mjs';
import { createGitHubAuth } from './github-auth.mjs';
import { Catalogue, DEFAULT_CATALOGUE } from './catalogue.mjs';
import { ASK_MAX_LENGTH, createLive } from './live.mjs';
import { publicName } from './moderation.mjs';

export const DEFAULT_CONFIG = {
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
  apiKey: '',
  pollMs: 20_000,
  maxBodyBytes: 32 * 1024 * 1024,
  // Where nodes open a WebSocket, relative to the API's base, or null if this
  // server cannot take one. Pages and the native app use it when it is set.
  socketPath: 'api/nodes/socket',
  // A hosted coordinator is open to anyone, and every saved account is a row
  // written against a daily allowance. So one address may create only so many
  // accounts and nodes an hour, and the swarm holds only so many nodes at once.
  // The operator's own machine is never limited.
  // Questions from the front page are free, so they are rationed: so many an
  // hour from one address, and so many a day for the whole swarm.
  limits: { accountsPerHour: 10, nodesPerHour: 60, maxNodes: 2000, asksPerHour: 3, asksPerDay: 500, asksPerDayMax: 5000, paidAsksPerHour: 30 },
  // "Sign in with GitHub" (lib/github-auth.mjs), on when both are set. The
  // client id is public; the secret is kept as one.
  github: { clientId: '', clientSecret: '' },
  // Pages on other origins that may use sign-in and be sent back to after it.
  // The coordinator's own origin always may.
  returnOrigins: [],
};

const HOUR_MS = 60 * 60_000;
// A name that could not be checked (Anthropic unreachable, the day's checks
// used up) is tried again after this long.
const NAME_RETRY_MS = 10 * 60_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Send the browser on to another address.
const redirect = (location) => ({
  status: 302,
  headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  body: '',
});

const json = (status, body) => ({
  status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

const sameSecret = (given, expected) => {
  const a = encoder.encode(String(given ?? ''));
  const b = encoder.encode(String(expected ?? ''));
  return a.length === b.length && timingSafeEqual(a, b);
};

// A node is told what kind of work a task is, and for language work the
// instruction to follow and, when checking, the drafts to score.
export const taskMessage = (task) => ({
  taskId: task.id,
  kind: task.kind,
  texts: task.texts,
  ...(task.kind === 'embed' ? {} : { model: task.model, instruction: task.instruction, maxNewTokens: task.maxNewTokens }),
  ...(task.kind === 'score' ? { candidates: task.candidates } : {}),
  // Someone is watching this answer being written: send what is written so far.
  ...(task.kind === 'generate' && task.stream ? { stream: true } : {}),
});

// An embedding result sent over a WebSocket is one binary message: four bytes
// giving the length of a JSON header, the header ({ taskId, ms }), then the
// vectors as little-endian float32.
export function packResult(header, vectors) {
  const head = encoder.encode(JSON.stringify(header));
  const bytes = new Uint8Array(4 + head.length + vectors.byteLength);
  new DataView(bytes.buffer).setUint32(0, head.length);
  bytes.set(head, 4);
  bytes.set(new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength), 4 + head.length);
  return bytes;
}

export function unpackResult(bytes) {
  if (bytes.byteLength < 4) throw new SwarmError(400, 'binary message too short');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (4 + length > bytes.byteLength) throw new SwarmError(400, 'binary message header is cut short');
  let header;
  try {
    header = JSON.parse(decoder.decode(bytes.subarray(4, 4 + length)));
  } catch {
    throw new SwarmError(400, 'binary message header is not valid JSON');
  }
  return { header, data: bytes.subarray(4 + length) };
}

// Embeddings come back as little-endian float32; copy into an aligned buffer.
const vectorsOf = (bytes) => (bytes.byteLength % 4 === 0 ? new Float32Array(bytes.slice().buffer) : null);

// `store` saves accounts and jobs (lib/store.mjs on disk, worker/storage.mjs in
// SQLite), or is null to keep everything in memory.
// One home or one person's machine, as far as an address can tell: an IPv4
// address, or the first half (the /64 network) of an IPv6 address, since one
// connection is handed a whole /64 and can use any address in it.
export function addressKey(address) {
  const text = String(address ?? '').trim().toLowerCase();
  const mapped = text.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1];
  if (!text.includes(':')) return text;
  const [head, tail = ''] = text.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = text.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

export function createProtocol(options = {}, { store = null } = {}) {
  const cfg = { ...DEFAULT_CONFIG };
  for (const [key, value] of Object.entries(options)) if (value !== undefined) cfg[key] = value;
  const catalogue = new Catalogue(
    cfg.catalogue ??
      (cfg.llmModel
        ? [{ id: 'custom', name: cfg.llmModel, runtime: 'browser', size: 1, source: { repo: cfg.llmModel, dtype: cfg.llmDtype }, credits: { write: 6, check: 2 } }]
        : DEFAULT_CATALOGUE),
  );
  const ledger = new Ledger({ store });
  const auth = createGitHubAuth({
    ...cfg.github,
    ledger,
    returnOrigins: cfg.returnOrigins,
    fetch: cfg.githubFetch ?? ((...args) => globalThis.fetch(...args)),
  });
  let live = null; // made below, once the swarm it watches exists
  const swarm = new Swarm({
    ...cfg,
    // Credits to each node whose result was confirmed.
    onAgreed: (worker, credits) => worker.accountId && ledger.earn(worker.accountId, credits),
    onRevoked: (worker, credits) => worker.accountId && ledger.revoke(worker.accountId, credits),
    // A trusted node replaced a wrong answer in a job that was already saved.
    onJobCorrected: (job) => saveFinished(job),
    onDraft: (task, writer, result) => live.draft(task, writer, result),
    onRedraft: (task) => live.redraft(task),
    onJobFinished: (job) => {
      if (job.ask) return live.jobFinished(job); // a question is never saved
      // A failed job produced nothing its owner can use, so it costs nothing.
      // Once: a job is never given back twice, however it came to finish again.
      if (job.status === 'failed' && job.owner && !job.refunded) {
        job.refunded = true;
        ledger.refund(job.owner.id, job.cost, job.paidCost);
        ledger.keepFee(-job.fee);
        ledger.flush(); // saved with the job's failure, not seconds later
      }
      saveFinished(job);
      return undefined;
    },
  });
  // Totals the board shows, kept across restarts where the store can.
  Object.assign(swarm.stats, store?.loadStats?.() ?? {});
  let savedStats = JSON.stringify(swarm.stats);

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

  // Text shown in public on the front page may get a second look before it
  // appears: cfg.review(fields) resolves to true (show), false (don't) or null
  // (could not check). The Worker passes one when it has an Anthropic key
  // (worker/review.mjs); otherwise the word list alone decides.
  const review = typeof cfg.review === 'function' ? cfg.review : null;
  const nameChecks = new Map(); // account id and name -> no new check before this time

  // The name shown for an account: @username if signed in with GitHub, else the
  // name typed, if fit to show. With a reviewer, a typed name is shown only once
  // it has passed; until then, and if it fails, the fallback is shown instead.
  function nameFor(account, fallback) {
    const shown = publicName(displayName(account), null);
    if (shown === null) return fallback;
    if (!review || account.github || account.nameChecked === account.name) return shown;
    if (account.nameRefused !== account.name) checkName(account);
    return fallback;
  }

  function checkName(account) {
    const { id, name } = account;
    const key = `${id}\n${name}`;
    if ((nameChecks.get(key) ?? 0) > Date.now()) return;
    nameChecks.set(key, Infinity);
    Promise.resolve()
      .then(() => review({ name }))
      .catch(() => null)
      .then((verdict) => {
        // Could not check: try again later, not on every update of the page.
        if (verdict !== true && verdict !== false) return nameChecks.set(key, Date.now() + NAME_RETRY_MS);
        nameChecks.delete(key);
        const current = ledger.get(id);
        if (!current || current.name !== name) return;
        if (verdict) current.nameChecked = name;
        else current.nameRefused = name;
        ledger.dirty = true;
        ledger.flush();
        live.changed();
      });
  }

  live = createLive({
    swarm,
    ledger,
    catalogue,
    store,
    review,
    nameFor,
    limits: cfg.limits,
    capable,
    allow,
    // A question paid with credits costs what the machines answering it earn.
    price: (model) => priceOf('generate', 1, model).cost,
  });

  const waiters = new Set(); // long-polls parked until a task is available
  const sockets = new Map(); // worker id -> the WebSocket connection it said hello on

  // Offer open work to every parked node and every idle socket. Called
  // whenever work may have appeared.
  function wake() {
    for (const waiter of [...waiters]) {
      if (waiter.worker.banned) {
        waiter.finish(json(403, { error: STOPPED }));
        continue;
      }
      const task = swarm.nextTaskFor(waiter.worker);
      if (task) {
        live.sent(task, waiter.worker);
        waiter.finish(json(200, taskMessage(task)));
      }
    }
    // Whoever wrote an answer longest ago is asked first, then whoever was
    // given any work longest ago, so work is spread across the machines lent.
    // In the order they connected, the first to arrive would take nearly all
    // of it and a newcomer would sit idle.
    const turn = (conn) => workerOf(conn) ?? {};
    const order = (a, b) => (turn(a).wroteAt ?? 0) - (turn(b).wroteAt ?? 0) || (turn(a).servedAt ?? 0) - (turn(b).servedAt ?? 0);
    for (const conn of [...sockets.values()].sort(order)) offer(conn);
  }

  // Expire leases, free work held by nodes that went quiet, and hand it out.
  function tick() {
    swarm.sweep();
    live.tick();
    wake();
  }

  function flush() {
    ledger.flush();
    saveLimits();
    saveSockets();
    const stats = JSON.stringify(swarm.stats);
    if (stats !== savedStats && store?.saveStats) {
      store.saveStats(swarm.stats);
      savedStats = stats;
    }
  }

  async function readJson(req) {
    const body = await req.body();
    let parsed;
    try {
      parsed = JSON.parse(decoder.decode(body) || '{}');
    } catch {
      throw new SwarmError(400, 'body is not valid JSON');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SwarmError(400, 'body must be a JSON object');
    return parsed;
  }

  const bearer = (req) => (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');

  // How many accounts, nodes, sign-ins and questions each address made in the
  // last hour. Saved with everything else, so a coordinator that sleeps and
  // wakes (as a Durable Object does when idle) does not start counting again.
  const made = new Map(Object.entries(store?.loadValue?.('rate-limits') ?? {})); // `${what}:${address}` -> { since, count }
  let madeChanged = false;
  function allow(req, what, perHour) {
    if (req.local === true || !req.address) return;
    const now = Date.now();
    if (made.size > 10_000) for (const [key, entry] of made) if (now - entry.since > HOUR_MS) made.delete(key);
    const key = `${what}:${addressKey(req.address)}`;
    let entry = made.get(key);
    if (!entry || now - entry.since > HOUR_MS) made.set(key, (entry = { since: now, count: 0 }));
    if (entry.count >= perHour) throw new SwarmError(429, `too many new ${what} from this address; try again within the hour`);
    entry.count += 1;
    madeChanged = true;
  }
  function saveLimits() {
    if (!madeChanged || !store?.saveValue) return;
    madeChanged = false;
    const now = Date.now();
    for (const [key, entry] of made) if (now - entry.since > HOUR_MS) made.delete(key);
    store.saveValue('rate-limits', Object.fromEntries(made));
  }

  // What an account holds now, sent to its nodes with each outcome so pages
  // need not keep asking.
  function balanceOf(worker) {
    const account = worker.accountId ? ledger.get(worker.accountId) : null;
    return account ? { balance: ledger.balance(account) } : {};
  }

  // Queuing jobs for free is for the operator only: with an API key if one is
  // set, otherwise only from the coordinator's own machine, which the server
  // in front of this module decides (`local`).
  function requireOperator({ key, local }) {
    if (cfg.apiKey) {
      if (!sameSecret(key, cfg.apiKey)) throw new SwarmError(401, 'a valid API key is required');
      return;
    }
    if (!local) throw new SwarmError(403, 'jobs can only be submitted from the coordinator machine unless SWARM_API_KEY is set');
  }
  const operatorOf = (req) => requireOperator({ key: bearer(req), local: req.local === true });

  const requireWorker = (req) => swarm.authWorker(req.header('x-node-id'), bearer(req));
  // What a node says it can run: 'embed', and the id of each catalogue model
  // it has loaded. A node that says nothing is taken to embed.
  function setKinds(worker, kinds) {
    const listed = (Array.isArray(kinds) ? kinds : []).filter(Boolean).map(String);
    const known = listed.filter((kind) => kind === 'embed' || catalogue.has(kind));
    worker.kinds = new Set(listed.length ? known : ['embed']);
  }

  // How many online nodes hold a model, and how many of those are trusted.
  // The machines online that hold `model`: how many, how many of them are
  // trusted, how many are volunteers and how many of those have nothing to do.
  // `apart` is how many volunteers could check one another's work: under
  // strict pairing, machines at one address or on one account count once.
  function capable(model) {
    let nodes = 0;
    let trusted = 0;
    let volunteers = 0;
    let idleVolunteers = 0;
    const addresses = new Set();
    const accounts = new Set();
    let apart = 0;
    for (const worker of swarm.workers.values()) {
      if (!worker.kinds.has(model.id) || !swarm.isOnline(worker)) continue;
      nodes += 1;
      if (worker.trusted) {
        trusted += 1;
        continue;
      }
      volunteers += 1;
      if (worker.taskId === null) idleVolunteers += 1;
      if (!swarm.opts.strictPairing) {
        apart += 1;
      } else if (!addresses.has(worker.ip) && !(worker.accountId !== null && accounts.has(worker.accountId))) {
        apart += 1;
        addresses.add(worker.ip);
        if (worker.accountId !== null) accounts.add(worker.accountId);
      }
    }
    return { nodes, trusted, volunteers, idleVolunteers, apart };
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
    if (!model) return null;
    const { repo, revision, dtype } = model.source;
    return { id: model.id, model: repo, revision: revision ?? null, dtype, graphicsOnly: model.graphicsOnly === true };
  };
  const requireAccount = (req) => ledger.auth(req.header('x-account-key'));
  // Where GitHub sends the browser back to: this coordinator, as the page reached it.
  const callbackUrl = (req) => new URL('/api/auth/github/callback', req.url.origin).href;

  // An unlisted job can only be read by its owner or the operator.
  function requireReader(req, job) {
    if (!job.unlisted) return;
    const account = req.header('x-account-key') ? requireAccount(req) : null;
    if (account && job.owner && ledger.get(job.owner.id) === account) return;
    try {
      operatorOf(req);
    } catch {
      throw new SwarmError(404, 'no such job');
    }
  }

  function outputsOf(job) {
    if (!job.archived) return swarm.jobOutputs(job);
    if (job.status !== 'complete') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
    return store.readOutputs(job.id);
  }

  // Finished jobs from an earlier run are read from storage; current ones from memory.
  function resultOf(job) {
    if (!job.archived) return swarm.jobResult(job);
    if (job.status !== 'complete') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
    return { dim: job.dim, count: job.texts, data: store.readResult(job.id) };
  }
  const textsOf = (job) => (job.archived ? store.readTexts(job.id) : swarm.jobTexts(job));

  // One JSON object per line: {"text": ..., "embedding": [...]}, or for a
  // language job {"text": ..., "output": ...}.
  function jsonl(job) {
    const texts = textsOf(job);
    const headers = {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'content-disposition': `attachment; filename="${job.id}.jsonl"`,
    };
    if (job.kind === 'generate') {
      const outputs = outputsOf(job);
      return { status: 200, headers, body: texts.map((text, i) => `${JSON.stringify({ text, output: outputs[i] })}\n`).join('') };
    }
    const { dim, data } = resultOf(job);
    async function* lines() {
      for (let start = 0; start < texts.length; start += 200) {
        let chunk = '';
        for (let i = start; i < Math.min(start + 200, texts.length); i++) {
          const embedding = Array.from(data.subarray(i * dim, (i + 1) * dim), (x) => Math.round(x * 1e6) / 1e6);
          chunk += `${JSON.stringify({ text: texts[i], embedding })}\n`;
        }
        yield chunk;
      }
    }
    return { status: 200, headers, body: lines() };
  }

  // Parks a long-poll until work arrives, the poll times out, or the node goes away.
  function park(req, worker) {
    return new Promise((resolve) => {
      const waiter = { worker };
      // The node hung up. Nobody reads this answer, but the server in front
      // still gets one, so it never mistakes the poll for an unhandled path.
      const gone = () => waiter.finish({ status: 499, headers: {}, body: '' });
      waiter.finish = (response) => {
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        req.signal?.removeEventListener('abort', gone);
        worker.waiting = false;
        worker.lastSeen = swarm.now();
        resolve(response);
      };
      waiter.timer = setTimeout(() => waiter.finish({ status: 204, headers: {}, body: '' }), cfg.pollMs);
      req.signal?.addEventListener('abort', gone);
      worker.waiting = true;
      waiters.add(waiter);
    });
  }

  function createJob(body, account) {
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
    return job;
  }

  async function route(req) {
    const { pathname } = req.url;
    const method = req.method;
    let match;

    if (method === 'GET' && pathname === '/source') {
      return { status: 302, headers: { location: cfg.sourceUrl, 'cache-control': 'no-store' }, body: '' };
    }
    if (!pathname.startsWith('/api/')) return null;

    if (method === 'GET' && pathname === '/api/config') {
      return json(200, {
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
        socket: cfg.socketPath,
        // Questions from the front page, asked over the socket.
        ask: { maxLength: ASK_MAX_LENGTH, perHour: cfg.limits.asksPerHour },
        signIn: { github: auth.enabled },
        ...swarm.snapshot().config,
      });
    }

    if (method === 'GET' && pathname === '/api/state') {
      const snapshot = swarm.snapshot();
      return json(200, {
        model: cfg.model,
        dtype: cfg.dtype,
        llm: browserModel(),
        models: describeModels(),
        donors: ledger.top(10, (account) => nameFor(account, '')),
        treasury: ledger.treasury,
        ...snapshot,
        jobs: snapshot.jobs.filter((job) => !job.unlisted),
      });
    }

    // What the front page shows, for a page that cannot hold a socket open.
    if (method === 'GET' && pathname === '/api/live') {
      const { type, ...summary } = live.summary();
      return json(200, summary);
    }

    // The operator takes a question and answer off the public feed.
    if (method === 'POST' && (match = pathname.match(/^\/api\/feed\/([\w-]+)\/hide$/))) {
      operatorOf(req);
      return json(200, live.hide(match[1]));
    }

    // ---- accounts ----
    if (method === 'POST' && pathname === '/api/accounts') {
      allow(req, 'accounts', cfg.limits.accountsPerHour);
      const { account, key } = ledger.create(await readJson(req));
      return json(201, { key, ...ledger.describe(account) });
    }

    if (method === 'GET' && pathname === '/api/accounts/me') {
      return json(200, ledger.describe(requireAccount(req)));
    }

    // Change the name typed in, or with { "github": null } stop showing the
    // GitHub username.
    if (method === 'POST' && pathname === '/api/accounts/me') {
      const account = requireAccount(req);
      const body = await readJson(req);
      if ('name' in body) ledger.rename(account, body.name);
      if (body.github === null) ledger.unlinkGitHub(account);
      live.changed();
      return json(200, ledger.describe(account));
    }

    // ---- sign in with GitHub (lib/github-auth.mjs explains the steps) ----
    if (method === 'POST' && pathname === '/api/auth/github') {
      allow(req, 'sign-ins', cfg.limits.accountsPerHour);
      const body = await readJson(req);
      // The account this browser lends as, if it still exists, is the one linked.
      let account = null;
      try {
        if (req.header('x-account-key')) account = requireAccount(req);
      } catch {
        // A key this coordinator no longer knows: sign in to a new account.
      }
      const url = auth.start({ account, returnTo: body.return, nonce: body.nonce, callback: callbackUrl(req), ownOrigin: req.url.origin });
      return json(200, { url });
    }

    if (method === 'GET' && pathname === '/api/auth/github/callback') {
      const query = req.url.searchParams;
      let next;
      try {
        next = await auth.callback({ code: query.get('code'), state: query.get('state'), error: query.get('error'), callback: callbackUrl(req) });
      } catch (error) {
        if (!(error instanceof SwarmError)) throw error;
        return { status: error.status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }, body: `${error.message}\n` };
      }
      return redirect(next.location);
    }

    if (method === 'POST' && pathname === '/api/auth/claim') {
      const { account, key, mergedFrom } = auth.claim(await readJson(req));
      // Nodes still lending for an account that was merged away now earn for the one it went into.
      if (mergedFrom) {
        // The account they lent as still forwards to this one, but their own
        // records are brought up to date too, sockets' saved copies included.
        for (const worker of swarm.workers.values()) {
          if (worker.accountId !== mergedFrom) continue;
          worker.accountId = account.id;
          const conn = sockets.get(worker.id);
          if (conn) {
            conn.state.worker = remember(worker);
            conn.save();
          }
        }
      }
      ledger.flush();
      live.changed();
      return json(200, { key, ...ledger.describe(account) });
    }

    // An account's own jobs, including unlisted ones.
    if (method === 'GET' && pathname === '/api/accounts/me/jobs') {
      const account = requireAccount(req);
      const mine = [...swarm.jobs.values()].filter((job) => job.owner && ledger.get(job.owner.id) === account).reverse();
      return json(200, mine.slice(0, 50).map((job) => swarm.describeJob(job)));
    }

    // Hand credits to an account. Operator only. This is where selling credits
    // plugs in: a payment provider's webhook would make this same call.
    if (method === 'POST' && pathname === '/api/accounts/grant') {
      if (!cfg.privatePool) throw new SwarmError(403, 'credits cannot be bought or granted on a public swarm; only a private pool can do that');
      operatorOf(req);
      const body = await readJson(req);
      const account = ledger.grant(String(body.account ?? ''), Number(body.credits), body.note);
      ledger.flush();
      return json(200, ledger.describe(account));
    }

    // ---- nodes ----
    if (method === 'POST' && pathname === '/api/nodes') {
      const body = await readJson(req);
      // A node may name the account that should earn its credits.
      const account = body.account ? ledger.auth(body.account) : null;
      // Only the operator can run a trusted node: its answers are believed.
      if (body.trusted) operatorOf(req);
      else {
        allow(req, 'nodes', cfg.limits.nodesPerHour);
        if (req.local !== true && swarm.workers.size >= cfg.limits.maxNodes) {
          throw new SwarmError(503, 'the swarm is full right now; try again later');
        }
      }
      const worker = swarm.addWorker({
        label: body.label,
        device: body.device,
        accountId: account?.id ?? null,
        trusted: body.trusted === true,
        ip: req.address ? addressKey(req.address) : null,
      });
      setKinds(worker, body.kinds);
      if (account) {
        ledger.lending(account);
        ledger.flush(); // saved now: the coordinator may sleep before this machine's first task
      }
      return json(201, { nodeId: worker.id, token: worker.token, label: worker.label });
    }

    if (method === 'POST' && pathname === '/api/nodes/poll') {
      const worker = requireWorker(req);
      // A node says on every poll what it can do right now, since its
      // language model may finish loading after it joined.
      setKinds(worker, String(req.header('x-node-kinds') ?? '').split(','));
      const task = swarm.nextTaskFor(worker);
      if (task) {
        live.sent(task, worker);
        return json(200, taskMessage(task));
      }
      // Nothing to do yet: park the request until work arrives or it times out.
      return park(req, worker);
    }

    if (method === 'POST' && (match = pathname.match(/^\/api\/tasks\/([\w-]+)\/result$/))) {
      const worker = requireWorker(req);
      const body = await req.body();
      let payload = null;
      if ((req.header('content-type') ?? '').includes('json')) {
        // Language work comes back as JSON; a parse failure is a malformed result.
        try {
          payload = JSON.parse(decoder.decode(body));
        } catch {
          payload = null;
        }
      } else {
        payload = vectorsOf(body);
      }
      const outcome = swarm.submitResult(worker, match[1], payload, req.header('x-compute-ms'));
      wake();
      return json(200, { ...outcome, ...balanceOf(worker) });
    }

    // ---- jobs ----
    // Queuing a job: a donor pays with credits; the operator may queue for free,
    // which is how the first credits enter circulation.
    if (method === 'POST' && pathname === '/api/jobs') {
      const account = req.header('x-account-key') ? requireAccount(req) : null;
      if (!account) operatorOf(req);
      const job = createJob(await readJson(req), account);
      return json(201, swarm.describeJob(job));
    }

    // Reading jobs and their results is open to everyone, unless a job is unlisted.
    if (method === 'GET' && (match = pathname.match(/^\/api\/jobs\/([\w-]+)(\/\w+)?$/))) {
      const job = swarm.getJob(match[1]);
      requireReader(req, job);
      const part = match[2] ?? '';
      if (part === '') return json(200, swarm.describeJob(job));
      if (part === '/texts') return json(200, textsOf(job));
      if (part === '/download') return jsonl(job);
      if (part !== '/result') throw new SwarmError(404, 'not found');
      if (job.kind === 'generate') return json(200, outputsOf(job));
      const { dim, count, data } = resultOf(job);
      return {
        status: 200,
        headers: {
          'content-type': 'application/octet-stream',
          'x-embedding-dim': String(dim),
          'x-embedding-count': String(count),
          'cache-control': 'no-store',
        },
        body: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      };
    }

    throw new SwarmError(404, 'not found');
  }

  // Answers one request. Errors become JSON with the right status.
  async function handle(req) {
    try {
      return await route(req);
    } catch (error) {
      const status = error instanceof SwarmError ? error.status : 500;
      if (status === 500) console.error(error);
      return json(status, { error: status === 500 ? 'internal error' : error.message });
    }
  }

  // ---- WebSocket nodes -------------------------------------------------------
  //
  // A connection is an object the server in front provides:
  //   { send(message), close(code, reason), address, local,
  //     state (an object), save() (keeps `state` across a Durable Object's sleep) }
  //
  // A node first joins over HTTP (POST /api/nodes) as before, then opens the
  // socket and says:
  //   { type: 'hello', nodeId, token, kinds }   -> { type: 'ready', nodeId }
  //   { type: 'kinds', kinds }                  when its language model has loaded
  //   { type: 'ping' }                          every 30 s, to keep the line open -> { type: 'pong' }
  //   { type: 'result', taskId, ms, payload }   for language work, or a binary
  //                                             message (packResult) for embeddings
  //                                             -> { type: 'outcome', taskId, status, balance? }
  // and is sent { type: 'task', ...taskMessage } whenever it is idle and work
  // is open, one task at a time. Errors come as { type: 'error', status, error }.
  // The socket is closed with 4001 if the coordinator does not know the node
  // (join again over HTTP) and 4003 if the node is banned.

  const workerOf = (conn) => swarm.workers.get(conn.state.nodeId) ?? null;

  let served = 0; // counts tasks handed out, so wake() can tell who was served longest ago
  function offer(conn) {
    const worker = workerOf(conn);
    if (!worker) return;
    if (worker.banned) {
      sockets.delete(worker.id);
      conn.send({ type: 'error', status: 403, error: STOPPED });
      conn.close(4003, 'banned');
      return;
    }
    if (conn.state.busy) return; // one task at a time, as with polling
    const task = swarm.nextTaskFor(worker);
    if (!task) return;
    conn.state.busy = task.id;
    conn.save();
    worker.servedAt = served += 1;
    if (task.kind === 'generate') worker.wroteAt = served;
    live.sent(task, worker);
    conn.send({ type: 'task', ...taskMessage(task) });
  }

  // What a sleeping Durable Object needs to know this node again.
  const remember = (worker) => ({
    id: worker.id,
    token: worker.token,
    label: worker.label,
    device: worker.device,
    accountId: worker.accountId,
    trusted: worker.trusted,
    kinds: [...worker.kinds],
    ip: worker.ip,
    joinedAt: worker.joinedAt,
    checks: worker.checks,
    done: worker.done,
    agreed: worker.agreed,
    strikes: worker.strikes,
    softStrikes: worker.softStrikes,
    // Kept so that a node caught after the coordinator slept still loses
    // what it earned before, and a banned node stays banned.
    credited: worker.credited,
    banned: worker.banned,
  });

  // Each socket keeps a copy of its node's record (see restoreSocket). Credits
  // and bans change while other nodes' work is judged, not only when this
  // node sends something, so the copies are brought up to date with each save.
  function saveSockets() {
    for (const [workerId, conn] of sockets) {
      const worker = swarm.workers.get(workerId);
      if (!worker) continue;
      const record = remember(worker);
      if (JSON.stringify(record) === JSON.stringify(conn.state.worker)) continue;
      conn.state.worker = record;
      conn.save();
    }
  }

  function hello(conn, message) {
    let worker;
    try {
      worker = swarm.authWorker(message.nodeId, message.token);
    } catch (error) {
      conn.send({ type: 'error', status: error.status, error: error.message });
      conn.close(error.status === 403 ? 4003 : 4001, error.status === 403 ? 'banned' : 'unknown node');
      return;
    }
    // One socket per node: a second hello replaces the first.
    const previous = sockets.get(worker.id);
    if (previous && previous !== conn) previous.close(4000, 'replaced by a newer connection');
    setKinds(worker, message.kinds);
    swarm.releaseLease(worker); // anything it held over HTTP is not coming back
    worker.waiting = true; // online for as long as the socket is open
    // A newcomer takes its turn behind the machines already here. Counted as
    // never served, it would be offered every draft, and a crowd of new nodes
    // returning rubbish could keep a question from every honest lender.
    worker.wroteAt ??= served;
    worker.servedAt ??= served;
    sockets.set(worker.id, conn);
    conn.state = { nodeId: worker.id, busy: null, worker: remember(worker) };
    conn.save();
    conn.send({ type: 'ready', nodeId: worker.id });
    offer(conn);
    live.changed();
  }

  function result(conn, worker, taskId, payload, ms) {
    if (conn.state.busy === taskId) conn.state.busy = null;
    let outcome;
    try {
      outcome = swarm.submitResult(worker, String(taskId ?? ''), payload, ms);
    } catch (error) {
      if (!(error instanceof SwarmError)) throw error;
      outcome = { status: 'stale' }; // a task from before a restart
    }
    conn.state.worker = remember(worker);
    conn.save();
    conn.send({ type: 'outcome', taskId, ...outcome, ...balanceOf(worker) });
    wake();
  }

  // One message from a node's socket: a string, or bytes for embeddings.
  function socketMessage(conn, data) {
    try {
      if (typeof data !== 'string') {
        const worker = requireSocketWorker(conn);
        const { header, data: bytes } = unpackResult(data instanceof Uint8Array ? data : new Uint8Array(data));
        return result(conn, worker, header.taskId, vectorsOf(bytes), header.ms);
      }
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        throw new SwarmError(400, 'message is not valid JSON');
      }
      // Keepalive. On Cloudflare this exact message is answered without waking
      // the Durable Object (see worker/swarm-object.mjs); here it is answered too.
      if (message?.type === 'ping') return conn.send({ type: 'pong' });
      if (message?.type === 'hello') return hello(conn, message);
      // A page watching the swarm, and perhaps asking it a question.
      if (message?.type === 'watch') return live.watch(conn);
      if (message?.type === 'ask') {
        live.ask(conn, message);
        return wake();
      }
      const worker = requireSocketWorker(conn);
      if (message.type === 'partial') {
        swarm.heard(worker, String(message.taskId ?? ''));
        return live.partial(worker, message);
      }
      if (message.type === 'kinds') {
        setKinds(worker, message.kinds);
        conn.state.worker = remember(worker);
        conn.save();
        live.changed();
        return offer(conn);
      }
      if (message.type === 'result') return result(conn, worker, message.taskId, message.payload ?? null, message.ms);
      throw new SwarmError(400, `unknown message type: ${message.type}`);
    } catch (error) {
      const status = error instanceof SwarmError ? error.status : 500;
      if (status === 500) console.error(error);
      conn.send({ type: 'error', status, error: status === 500 ? 'internal error' : error.message });
      if (status === 401) conn.close(4001, 'unknown node');
      return undefined;
    }
  }

  function requireSocketWorker(conn) {
    const worker = workerOf(conn);
    if (!worker || sockets.get(worker.id) !== conn) throw new SwarmError(401, 'say hello first');
    worker.lastSeen = swarm.now();
    return worker;
  }

  // The socket closed: the node is gone, and its task goes back in the queue now
  // rather than when the lease runs out.
  function socketClosed(conn) {
    if (live.isViewer(conn)) return void live.closed(conn);
    const worker = workerOf(conn);
    if (!worker || sockets.get(worker.id) !== conn) return;
    sockets.delete(worker.id);
    worker.waiting = false;
    // A node on a socket can only be given work through it, so with the socket
    // gone it is offline now, not after the usual silence: the front page stops
    // listing it, and a question is not taken on its account. Saying hello
    // again brings it straight back.
    worker.lastSeen = swarm.now() - swarm.opts.workerTimeoutMs;
    swarm.dropped(worker);
    wake();
    live.changed();
  }

  // A Durable Object that slept and woke again has lost its memory but kept
  // its sockets. This puts each node back as it was. Tasks it held were lost
  // with the rest of memory (unfinished jobs start again from storage), so a
  // result for one is answered "stale".
  function restoreSocket(conn) {
    if (live.restore(conn)) return;
    const saved = conn.state?.worker;
    if (!saved || swarm.workers.has(saved.id)) return;
    const worker = swarm.addWorker({ ...saved });
    swarm.workers.delete(worker.id);
    Object.assign(worker, {
      id: saved.id,
      token: saved.token,
      joinedAt: saved.joinedAt ?? worker.joinedAt,
      checks: saved.checks ?? 0,
      done: saved.done ?? 0,
      agreed: saved.agreed ?? 0,
      strikes: saved.strikes ?? 0,
      softStrikes: saved.softStrikes ?? 0,
      credited: saved.credited ?? 0,
      banned: saved.banned === true,
      waiting: true,
    });
    swarm.workers.set(worker.id, worker);
    sockets.set(worker.id, conn);
    conn.state.busy = null;
    conn.save();
  }

  // Is anything waiting on the clock? Leases to expire, audits, parked polls.
  // A Durable Object only keeps its timer running while this is true, so it
  // can sleep when the swarm is idle.
  // Answers that only volunteers have vouched for are held in memory until a
  // trusted node re-checks them. While one is online to do so, the
  // coordinator stays awake, or the re-checks (and the credits a caught cheat
  // would lose) would be forgotten when it slept.
  const busy = () =>
    swarm.open.size > 0 ||
    waiters.size > 0 ||
    live.busy() ||
    [...swarm.workers.values()].some((worker) => worker.taskId !== null) ||
    (swarm.unchecked.size > 0 && swarm.trustedOnline());

  function close() {
    flush();
    for (const waiter of [...waiters]) waiter.finish({ status: 204, headers: {}, body: '' });
    for (const conn of [...sockets.values()]) conn.close(1001, 'coordinator shutting down');
    sockets.clear();
  }

  return {
    config: cfg,
    swarm,
    ledger,
    catalogue,
    handle,
    socketMessage,
    socketClosed,
    restoreSocket,
    wake,
    tick,
    flush,
    busy,
    close,
  };
}
