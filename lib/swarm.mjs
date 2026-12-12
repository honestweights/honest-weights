// Scheduling and verification for the swarm. No I/O here: the HTTP layer in
// coordinator.mjs calls into this, and tests can drive it directly.
//
// The trust model: every node is untrusted. A chunk of texts (a "task") is
// handed to `replication` different nodes. Their embeddings are compared by
// cosine similarity; a task is verified once `replication` results agree. A
// result that disagrees with the agreeing group earns its node a strike, and
// enough strikes ban the node.
//
// Agreement alone cannot stop two nodes that agree on a lie. For that the
// operator runs a trusted node. Its answers are taken as correct, so any task
// it computes becomes a known-answer check on whoever else computed it: either
// as that node's partner on a live task, or by re-computing a task two
// untrusted nodes already agreed on. Nodes cannot tell which of their tasks
// are being checked.
//
// Language-model jobs work differently, because two honest machines can write
// slightly different text. One node writes a draft (as token ids). Other nodes
// then score the draft: one cheap pass of the model gives, for every token,
// how likely it was and how far it sat below the model's top choice. Scores
// are numbers, so they are verified by agreement like embeddings are. If the
// agreed scores say every token was the model's top choice, the draft is
// accepted; if not, the writer is struck and someone else writes it.

import { randomBytes, timingSafeEqual } from 'node:crypto';

const newId = (bytes = 6) => randomBytes(bytes).toString('base64url');

export class SwarmError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function cosine(a, b) {
  if (a.length !== b.length) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!(na > 0) || !(nb > 0)) return -1;
  return dot / Math.sqrt(na * nb);
}

const DEFAULTS = {
  chunkSize: 16, // texts per task
  replication: 2, // agreeing results needed to verify a task
  threshold: 0.999, // minimum cosine similarity for two results to agree
  leaseMs: 60_000, // how long a node may hold a task before it is reassigned
  urgentLeaseMs: 45_000, // how long a node may hold a question someone is waiting on without a word from it
  workerTimeoutMs: 45_000, // silence after which a node counts as offline
  maxStrikes: 3, // strikes before a node is banned
  probation: 2, // unverified results a brand-new node may have outstanding
  maxReplicas: 5, // give up on a task after this many conflicting results
  uncheckedCap: 4, // while a trusted node is online: unchecked tasks a new node may pile up; doubles with each check it passes
  strictPairing: false, // never let two nodes from one account or address verify each other
  generateChunk: 4, // texts per language-model task
  generateCredit: 6, // credits per text to the node that wrote the output
  scoreCredit: 2, // credits per text to each node that checked it
  // Measured with a 4-billion-parameter model at half precision: an honest
  // draft scored up to 0.16 below the top choice, because writing and
  // re-reading round differently, while one swapped token scored 35.
  scoreTolerance: 0.25, // how far two nodes' token scores may differ and still agree
  marginTolerance: 0.5, // how far below the model's top choice a written token may be
  marginBan: 10, // beyond this a written token cannot be honest rounding, and the writer is punished
  rivalAgreement: 0.8, // share of tokens for which two checkers must name the same runner-up
  // A writer may pick a token the model rated nearly as likely as its top
  // choice and stay inside marginTolerance, so a cheat could steer an answer
  // one near-tie at a time. Honest machines differ only at real near-ties:
  // re-scored on another processor, 3 of 225 tokens (1.3%) were not the top
  // choice, at most 1 per text. So the number of off-top tokens is capped too.
  offTopMargin: 0.05, // a token this far below the top choice counts as "not the top choice"
  offTopShare: 0.08, // at most this share of a text's tokens may be off the top choice...
  offTopMin: 2, // ...or this many, whichever is larger
  // Slips that honest machines almost never make, but that are not proof of
  // cheating (a draft between the two margin limits, or too many off-top
  // tokens), earn a soft strike. Soft strikes fade with good work; enough of
  // them at once become a real strike.
  softStrikesPerStrike: 3,
  softStrikeFade: 0.25, // taken off for every draft accepted afterwards
  // A cheaper copy of the model (for example a more heavily compressed one)
  // usually picks the same top token, so it passes token by token, but its
  // average margin across many tokens is higher. A writer whose average stays
  // high is flagged so trusted nodes re-check its work first.
  meanMarginFlag: 0.1, // honest drafts re-scored elsewhere average about 0.01
  meanMarginMinTokens: 500, // only judge the average once it covers this many tokens
  pickFrom: 8, // a node is given a random task from among the oldest this many it may take
  volunteerFirstMs: 5_000, // how long a fresh question's draft is left to idle volunteers before a trusted node writes it
  maxNewTokens: 64, // default length limit for a written output
  maxTexts: 100_000, // per job
  maxTextLength: 8_000, // characters per text
};

// What a node is told once its results have failed the checks. One answer
// that contradicts a trusted machine is enough, so it does not say "repeated".
export const STOPPED = 'This machine\'s results did not match the swarm\'s checks, so it has been stopped from lending. Measuring it shows how it differs from the others.';

export class Swarm {
  constructor(options = {}) {
    this.opts = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (options[key] !== undefined) this.opts[key] = options[key];
    }
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    // Called with (worker, texts) each time a node's result is confirmed, and
    // with (job) when a job finishes. The coordinator uses these for credits
    // and for saving results.
    this.onAgreed = options.onAgreed ?? (() => {});
    this.onJobFinished = options.onJobFinished ?? (() => {});
    // Called with (worker, credits) when a node is caught and its credits are
    // taken back, and with (job) when a finished job's output was corrected.
    this.onRevoked = options.onRevoked ?? (() => {});
    this.onJobCorrected = options.onJobCorrected ?? (() => {});
    // Called with (task, writer, result) when a node hands in a draft, and
    // with (task) when a draft was turned down and goes back to be rewritten.
    // The coordinator uses these to tell someone waiting on an answer.
    this.onDraft = options.onDraft ?? (() => {});
    this.onRedraft = options.onRedraft ?? (() => {});
    this.workers = new Map();
    this.jobs = new Map();
    this.tasks = new Map();
    this.open = new Set(); // ids of tasks that still need results, oldest first
    this.unchecked = new Set(); // ids of verified tasks no trusted node has confirmed yet
    this.stats = { textsVerified: 0, tasksVerified: 0, disputes: 0, strikes: 0, failedTasks: 0, checksPassed: 0, checksFailed: 0, corrected: 0 };
    this.recent = []; // [timestamp, texts] for verified tasks, for throughput
  }

  // ---- nodes ---------------------------------------------------------------

  addWorker({ label, device, accountId = null, trusted = false, ip = null, kinds = ['embed'] } = {}) {
    const clean = (value, fallback) => {
      const text = String(value ?? '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 48);
      return text || fallback;
    };
    const worker = {
      id: newId(4),
      token: newId(24),
      label: clean(label, 'anonymous node'),
      device: clean(device, 'unknown'),
      accountId, // who earns the credits; null for an anonymous node
      trusted, // an operator's node: its answers are taken as correct
      kinds: new Set(kinds), // the work it can do: 'embed', plus the id of each language model it has loaded
      ip,
      checks: 0, // times this node's work matched a trusted node's
      credited: 0, // credits earned this session, taken back if it is caught
      uncheckedTasks: 0, // verified tasks of its that no trusted node has confirmed
      joinedAt: this.now(),
      lastSeen: this.now(),
      waiting: false,
      taskId: null,
      unresolved: 0, // results sent for tasks that are not settled yet
      done: 0,
      agreed: 0,
      strikes: 0,
      softStrikes: 0, // fading strikes for slips honest machines almost never make
      marginSum: 0, // over every token of its accepted drafts, for the running average
      marginTokens: 0,
      flagged: null, // why trusted nodes should re-check this node's work first
      banned: false,
    };
    this.workers.set(worker.id, worker);
    return worker;
  }

  authWorker(id, token) {
    const worker = this.workers.get(id);
    const given = Buffer.from(String(token ?? ''));
    const expected = Buffer.from(worker?.token ?? '');
    if (!worker || given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new SwarmError(401, 'unknown node or bad token');
    }
    if (worker.banned) throw new SwarmError(403, STOPPED);
    worker.lastSeen = this.now();
    return worker;
  }

  isOnline(worker) {
    if (worker.banned) return false;
    return worker.waiting || worker.taskId !== null || this.now() - worker.lastSeen < this.opts.workerTimeoutMs;
  }

  strike(worker, reason) {
    worker.strikes += 1;
    worker.lastStrike = reason;
    this.stats.strikes += 1;
    if (worker.strikes >= this.opts.maxStrikes && !worker.banned) {
      worker.banned = true;
      this.releaseLease(worker);
    }
  }

  // A slip that is suspicious but not proof. See softStrikesPerStrike.
  softStrike(worker, reason) {
    worker.softStrikes += 1;
    worker.lastSoftStrike = reason;
    if (worker.softStrikes >= this.opts.softStrikesPerStrike) {
      worker.softStrikes = 0;
      this.strike(worker, `repeatedly ${reason}`);
    }
  }

  releaseLease(worker) {
    if (worker.taskId === null) return;
    const task = this.tasks.get(worker.taskId);
    task?.leases.delete(worker.id);
    if (task?.audit?.workerId === worker.id) task.audit = null;
    worker.taskId = null;
  }

  trustedOnline() {
    for (const worker of this.workers.values()) if (worker.trusted && this.isOnline(worker)) return true;
    return false;
  }

  pay(worker, texts) {
    worker.credited += texts;
    this.onAgreed(worker, texts);
  }

  // A node whose answer contradicts a trusted one is removed at once, loses
  // the credits it earned this session, and has the rest of its unchecked
  // work moved to the front of the queue for re-checking.
  failCheck(worker) {
    this.stats.checksFailed += 1;
    this.stats.strikes += 1;
    worker.strikes += 1;
    worker.lastStrike = 'failed a known-answer check';
    if (!worker.banned) {
      worker.banned = true;
      this.releaseLease(worker);
    }
    if (worker.credited > 0) {
      this.onRevoked(worker, worker.credited);
      worker.credited = 0;
    }
    for (const taskId of this.unchecked) {
      const task = this.tasks.get(taskId);
      if (task.verifiedBy.includes(worker.id)) task.suspect = true;
    }
  }

  passCheck(worker) {
    worker.checks += 1;
    this.stats.checksPassed += 1;
  }

  // ---- jobs ----------------------------------------------------------------

  // `owner` is { id, name } for a donor's job, or null for one the operator queued.
  // `kind` is 'embed', or 'generate' to have a language model follow
  // `instruction` for each text.
  // A language job also names its `model`, what that model pays (`credits`)
  // and how strictly its scores are judged.
  createJob(texts, options = {}) {
    const { name, description, owner = null, cost = 0, id, createdAt, kind = 'embed', instruction = '' } = options;
    const language = {
      model: options.model ?? 'generate',
      credits: options.credits ?? { write: this.opts.generateCredit, check: this.opts.scoreCredit },
      marginTolerance: options.marginTolerance ?? this.opts.marginTolerance,
      marginBan: options.marginBan ?? this.opts.marginBan,
      scoreTolerance: options.scoreTolerance ?? this.opts.scoreTolerance,
      rivalAgreement: options.rivalAgreement ?? this.opts.rivalAgreement,
    };
    const { fee = 0, paidCost = 0, unlisted = false } = options;
    const { maxTexts } = this.opts;
    const generating = kind === 'generate';
    if (kind !== 'embed' && !generating) throw new SwarmError(400, '`kind` must be "embed" or "generate"');
    const chunkSize = generating ? this.opts.generateChunk : this.opts.chunkSize;
    const maxTextLength = generating ? Math.min(2000, this.opts.maxTextLength) : this.opts.maxTextLength;
    const maxNewTokens = Math.round(Number(options.maxNewTokens ?? this.opts.maxNewTokens));
    if (generating) {
      if (typeof instruction !== 'string' || !instruction.trim()) throw new SwarmError(400, 'a "generate" job needs an `instruction`');
      if (instruction.length > 2000) throw new SwarmError(413, 'the instruction may be at most 2000 characters');
      if (!(maxNewTokens >= 1 && maxNewTokens <= 256)) throw new SwarmError(400, '`maxNewTokens` must be between 1 and 256');
    }
    if (!Array.isArray(texts) || texts.length === 0) throw new SwarmError(400, '`texts` must be a non-empty array of strings');
    if (texts.length > maxTexts) throw new SwarmError(413, `a job may hold at most ${maxTexts} texts`);
    for (const text of texts) {
      if (typeof text !== 'string' || text.length === 0) throw new SwarmError(400, 'every text must be a non-empty string');
      if (text.length > maxTextLength) throw new SwarmError(413, `a text may be at most ${maxTextLength} characters`);
    }
    const job = {
      id: id ?? newId(6),
      name: String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) || 'untitled job',
      description: String(description ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 300),
      kind,
      instruction: generating ? instruction.trim() : '',
      maxNewTokens: generating ? maxNewTokens : null,
      ...(generating ? language : {}),
      owner,
      cost,
      fee, // the part of `cost` the operator keeps
      paidCost, // the part of `cost` paid with purchased credits
      unlisted: unlisted === true, // hidden from the public board; only its owner can read it
      createdAt: createdAt ?? this.now(),
      completedAt: null,
      texts: texts.length,
      tasks: 0,
      checked: 0, // tasks a trusted node has confirmed
      corrected: 0, // tasks whose verified answer a trusted node had to replace
      dim: null,
      taskIds: [],
      verified: 0,
      failed: 0,
      status: 'running',
    };
    for (let start = 0; start < texts.length; start += chunkSize) {
      const task = {
        id: newId(6),
        jobId: job.id,
        kind,
        instruction: generating ? instruction.trim() : '',
        maxNewTokens: generating ? maxNewTokens : null,
        ...(generating ? language : {}),
        texts: texts.slice(start, start + chunkSize),
        need: generating ? 1 : this.opts.replication, // a draft is written once, then scored by others
        tried: new Set(), // nodes whose draft of this task was already used
        attempts: 0,
        results: [],
        leases: new Map(), // worker id -> expiry timestamp
        status: 'pending',
        accepted: null,
        dim: null,
        createdAt: this.now(),
      };
      this.tasks.set(task.id, task);
      this.open.add(task.id);
      job.taskIds.push(task.id);
    }
    job.tasks = job.taskIds.length;
    this.jobs.set(job.id, job);
    return job;
  }

  getJob(id) {
    const job = this.jobs.get(id);
    if (!job) throw new SwarmError(404, 'no such job');
    return job;
  }

  describeJob(job) {
    return {
      id: job.id,
      name: job.name,
      description: job.description,
      kind: job.kind ?? 'embed',
      model: job.model ?? null,
      instruction: job.instruction ?? '',
      unlisted: job.unlisted === true,
      owner: job.owner ? job.owner.name || 'anonymous donor' : 'operator',
      cost: job.cost,
      status: job.status,
      texts: job.texts,
      tasks: job.tasks,
      verified: job.verified,
      checked: job.checked ?? 0,
      corrected: job.corrected ?? 0,
      failed: job.failed,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
    };
  }

  // Everything about a job worth saving to disk, apart from its texts.
  jobRecord(job) {
    const { taskIds, archived, ...record } = job;
    return record;
  }

  // Put back a finished job that was saved by an earlier run. Its texts and
  // embeddings stay on disk; only the details are kept in memory.
  restoreArchived(record) {
    this.jobs.set(record.id, { ...record, taskIds: [], archived: true });
  }

  jobTexts(job) {
    return job.taskIds.flatMap((taskId) => this.tasks.get(taskId).texts);
  }

  assertFinished(job) {
    if (job.status === 'running') throw new SwarmError(409, 'job is still running');
    if (job.status === 'failed') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
  }

  // The written outputs of a finished language job, in input order.
  jobOutputs(job) {
    this.assertFinished(job);
    return job.taskIds.flatMap((taskId) => this.tasks.get(taskId).accepted.texts);
  }

  // All embeddings of a finished job as one Float32Array, in input order.
  jobResult(job) {
    this.assertFinished(job);
    const dim = this.tasks.get(job.taskIds[0]).dim;
    const out = new Float32Array(job.texts * dim);
    let offset = 0;
    for (const taskId of job.taskIds) {
      const task = this.tasks.get(taskId);
      out.set(task.accepted, offset);
      offset += task.accepted.length;
    }
    return { dim, count: job.texts, data: out };
  }

  // ---- scheduling ----------------------------------------------------------

  // The nodes that hold a lease on a task or have a result in for it, and for
  // a scoring task the node that wrote the draft.
  participants(task) {
    const ids = [...task.leases.keys(), ...task.results.map((result) => result.workerId)];
    if (task.generatorId) ids.push(task.generatorId);
    return ids.map((id) => this.workers.get(id)).filter(Boolean);
  }

  // What a node must be able to run to take a task: 'embed', or the task's model.
  needs(task) {
    return task.kind === 'embed' ? 'embed' : task.model;
  }

  canJoin(worker, task) {
    if (!worker.kinds.has(this.needs(task))) return false;
    if (task.leases.has(worker.id)) return false;
    if (task.results.some((result) => result.workerId === worker.id)) return false;
    if (task.results.length + task.leases.size >= task.need) return false;
    if (task.kind === 'generate' && task.tried.has(worker.id)) return false;
    // A question's draft that one lent machine has already failed to deliver
    // goes to a trusted node if one is free, which settles it for certain,
    // and not to a second lent machine that may let it down as well.
    if (task.urgent && task.kind === 'generate' && task.tried.size > 0 && !worker.trusted && this.trustedIdleFor(task)) return false;
    if (task.kind === 'score' && task.generatorId === worker.id) return false; // nobody marks their own work
    const others = this.participants(task);
    if (worker.trusted) return !others.some((other) => other.trusted); // one trusted answer per task is enough
    if (!this.opts.strictPairing) return true;
    // Under strict pairing, one person with two tabs cannot vouch for themselves.
    return others.every(
      (other) => other.trusted || (other.ip !== worker.ip && (worker.accountId === null || other.accountId !== worker.accountId)),
    );
  }

  lease(worker, task) {
    const patience = task.kind === 'embed' ? 1 : 3; // language tasks take longer
    // Someone is waiting on a question, so a lent machine that has gone quiet
    // while writing its answer is given up on sooner, while there is still
    // time for another to write it. It earns more time with every piece of
    // text it sends: see heard(). Checking sends nothing until it is done, and
    // a trusted node is the last resort, so both keep the usual hold.
    const quick = task.urgent && task.kind === 'generate' && !worker.trusted;
    const hold = quick ? this.opts.urgentLeaseMs : this.opts.leaseMs * patience;
    task.leases.set(worker.id, this.now() + hold);
    worker.taskId = task.id;
    return task;
  }

  // The node writing a question's answer has sent what it has so far, so it
  // is alive and at work: it keeps the task a while longer.
  heard(worker, taskId) {
    const task = this.tasks.get(taskId);
    if (!task?.urgent || task.kind !== 'generate' || worker.trusted || !task.leases.has(worker.id)) return;
    task.leases.set(worker.id, this.now() + this.opts.urgentLeaseMs);
  }

  // Is a trusted node that holds the task's model online with nothing to do?
  trustedIdleFor(task) {
    const kind = this.needs(task);
    for (const worker of this.workers.values()) {
      if (worker.trusted && worker.taskId === null && worker.kinds.has(kind) && this.isOnline(worker)) return true;
    }
    return false;
  }

  // The node has gone: its line closed. What it held is free for another
  // node, and a trusted answer that was only waiting on it stands.
  dropped(worker) {
    const task = worker.taskId !== null ? this.tasks.get(worker.taskId) : null;
    this.releaseLease(worker);
    if (task && this.open.has(task.id) && task.leases.size === 0 && task.results.some((result) => result.trusted)) this.evaluate(task);
  }

  // Give `worker` the oldest task it has not touched that still needs a result.
  nextTaskFor(worker) {
    if (worker.banned) return null;
    const now = this.now();
    if (worker.taskId !== null) {
      // The node asked again while holding a lease (a retry after a dropped
      // response): hand the same task back instead of leaking the lease.
      const held = this.tasks.get(worker.taskId);
      if (held?.audit?.workerId === worker.id) {
        held.audit.expiry = now + this.opts.leaseMs;
        return held;
      }
      if (held && held.leases.has(worker.id)) return this.lease(worker, held);
      worker.taskId = null;
    }
    if (worker.trusted) return this.nextForTrusted(worker);
    // A node may only run ahead of verification as far as it has earned. This
    // stops a fast cheat from taking the whole queue before its first strike.
    // At the limit it may still finish a task that needs just one more result:
    // that result is compared at once, so it settles work rather than running
    // ahead. Without this, nodes that each wrote a draft and checked another's
    // can all reach the limit with every check waiting on one of them.
    const atLimit = worker.unresolved >= this.opts.probation + worker.agreed;
    // Two nodes that agree on a lie verify each other at once, so the limit
    // above never touches them. While a trusted node is around to check work,
    // a node may only pile up a little unchecked work, and earns more room
    // with every check it passes.
    if (worker.uncheckedTasks >= this.opts.uncheckedCap * 2 ** Math.min(worker.checks, 20) && this.trustedOnline()) return null;
    // Take a random task from among the oldest few this node may join. A ring
    // of fake accounts polling together then cannot count on being paired
    // with each other. Finishing work others have started comes first (a node
    // on probation can only hold a little unfinished work), then fresh tasks,
    // and only then a task someone on the same account is already working on.
    // Addresses are not compared here: many honest people share one, and
    // strict pairing exists for operators who want that.
    //
    // Checking comes before writing: a draft stays unresolved until it has
    // been scored, so nodes that all took new drafts while drafts waited to be
    // checked could each reach their probation limit and stall the queue.
    // A question someone is waiting on goes ahead of everything else.
    const checksFirst = [...this.open]
      .map((id) => this.tasks.get(id))
      .sort(
        (x, y) =>
          (y.urgent === true) - (x.urgent === true) ||
          (y.priority ?? 0) - (x.priority ?? 0) ||
          (x.kind === 'generate') - (y.kind === 'generate'),
      );
    const options = [];
    for (const task of checksFirst) {
      if (!this.canJoin(worker, task)) continue;
      if (atLimit && !(task.results.length >= 1 && task.results.length + task.leases.size === task.need - 1)) continue;
      options.push(task);
      if (options.length >= this.opts.pickFrom) break;
    }
    if (!options.length) return null;
    if (options.some((task) => task.urgent)) options.splice(0, options.length, ...options.filter((task) => task.urgent));
    // A question a lender paid for with credits goes ahead of free ones.
    const top = Math.max(...options.map((task) => task.priority ?? 0));
    if (top > 0) options.splice(0, options.length, ...options.filter((task) => (task.priority ?? 0) === top));
    const sameAccount = (task) =>
      worker.accountId !== null && this.participants(task).some((other) => !other.trusted && other.accountId === worker.accountId);
    const started = options.filter((task) => this.participants(task).length > 0 && !sameAccount(task));
    const checks = options.filter((task) => task.kind !== 'generate' && this.participants(task).length === 0);
    const fresh = options.filter((task) => this.participants(task).length === 0);
    const pool = started.length ? started : checks.length ? checks : fresh.length ? fresh : options;
    return this.lease(worker, pool[Math.floor(this.random() * pool.length)]);
  }

  // A trusted node goes where it tells us the most: first to live tasks that
  // the least-proven nodes are working on, then to re-computing tasks that
  // two untrusted nodes already agreed on.
  nextForTrusted(worker) {
    let best = null;
    let bestScore = Infinity;
    for (const taskId of this.open) {
      const task = this.tasks.get(taskId);
      if (!this.canJoin(worker, task)) continue;
      if (this.leaveToVolunteers(task)) continue;
      const others = this.participants(task);
      let score = others.some((other) => other.flagged) ? -1 : others.length ? Math.min(...others.map((other) => other.checks)) : Infinity;
      if (task.urgent) score = -1e12 * (1 + (task.priority ?? 0)) + (Number.isFinite(score) ? score : 1e9);
      if (best === null || score < bestScore) {
        best = task;
        bestScore = score;
      }
    }
    if (best) return this.lease(worker, best);

    for (const taskId of this.unchecked) {
      const task = this.tasks.get(taskId);
      if (task.audit) continue; // another trusted node is on it
      if (!worker.kinds.has(this.needs(task))) continue;
      const verifiers = task.verifiedBy.map((id) => this.workers.get(id)).filter(Boolean);
      // Suspects first, then the least-proven nodes. The random part keeps
      // nodes from predicting which of their tasks will be re-checked.
      const proven = verifiers.length ? Math.min(...verifiers.map((verifier) => verifier.checks)) : 1e6;
      const flagged = verifiers.some((verifier) => verifier.flagged) || this.workers.get(task.generatorId)?.flagged;
      const score = (task.suspect ? -1e9 : 0) + (flagged ? -1e8 : 0) + proven + this.random();
      if (score < bestScore) {
        best = task;
        bestScore = score;
      }
    }
    if (!best) return null;
    best.audit = { workerId: worker.id, expiry: this.now() + this.opts.leaseMs * 3 };
    worker.taskId = best.id;
    return best;
  }

  // A question is better written by a volunteer and checked by a trusted node
  // than written by the trusted node, whose draft nobody else checks. So for
  // its first few seconds a fresh question's draft is left to any volunteer
  // that holds the model and is idle. After that the trusted node may write it,
  // so a question never waits on a volunteer that will not take it.
  leaveToVolunteers(task) {
    if (!task.urgent || task.kind !== 'generate' || task.tried.size > 0) return false;
    if (this.now() - (task.createdAt ?? 0) > this.opts.volunteerFirstMs) return false;
    for (const other of this.workers.values()) {
      if (other.trusted || other.banned || other.taskId !== null || !other.waiting) continue;
      if (other.kinds.has(task.model)) return true;
    }
    return false;
  }

  // Stop a job that will not be needed: its open tasks leave the queue and any
  // node still working on one is told "stale" when it answers.
  cancelJob(job) {
    if (job.status !== 'running') return;
    const tasks = job.taskIds.map((id) => this.tasks.get(id)).filter(Boolean);
    for (const task of tasks) if (task.scoreTaskId) tasks.push(this.tasks.get(task.scoreTaskId));
    for (const task of tasks) {
      if (!task || task.status === 'verified' || task.status === 'failed') continue;
      this.open.delete(task.id);
      for (const workerId of task.leases.keys()) {
        const worker = this.workers.get(workerId);
        if (worker && worker.taskId === task.id) worker.taskId = null;
      }
      task.leases.clear();
      task.status = 'failed';
    }
    job.status = 'failed';
    job.completedAt = this.now();
  }

  // Checks what a node sent for `task` and returns it in the shape the rest of
  // the code compares, or null if it is malformed.
  readResult(task, payload) {
    const count = task.texts.length;
    if (task.kind === 'embed') {
      if (!(payload instanceof Float32Array)) return null;
      const dim = payload.length / count;
      let valid = payload.length > 0 && Number.isInteger(dim) && dim >= 8 && dim <= 8192;
      for (let i = 0; valid && i < payload.length; i++) valid = Number.isFinite(payload[i]);
      return valid ? { dim, data: payload } : null;
    }
    if (payload === null || typeof payload !== 'object' || payload instanceof Float32Array) return null;
    const { texts } = payload;
    if (!Array.isArray(texts) || texts.length !== count || !texts.every((text) => typeof text === 'string' && text.length <= 20_000)) return null;
    if (task.kind === 'generate') {
      const isTokens = (ids) =>
        Array.isArray(ids) && ids.length >= 1 && ids.length <= task.maxNewTokens + 1 && ids.every((id) => Number.isInteger(id) && id >= 0 && id < 2 ** 31);
      const { outputs } = payload;
      if (!Array.isArray(outputs) || outputs.length !== count || !outputs.every(isTokens)) return null;
      return { outputs, texts };
    }
    // A scoring task: one number per token of each candidate, twice over.
    const perToken = (lists) =>
      Array.isArray(lists) &&
      lists.length === count &&
      lists.every((list, i) => Array.isArray(list) && list.length === task.candidates[i].length && list.every(Number.isFinite));
    if (!perToken(payload.scores) || !perToken(payload.margins) || !perToken(payload.rivals)) return null;
    return {
      scores: Float32Array.from(payload.scores.flat()),
      margins: Float32Array.from(payload.margins.flat()),
      rivals: Int32Array.from(payload.rivals.flat()),
      texts,
    };
  }

  // `payload` is a Float32Array of vectors for an embedding task, or an object
  // for a language task: { outputs, texts } from the node that wrote a draft,
  // or { scores, margins, texts } from a node that checked one.
  submitResult(worker, taskId, payload, ms = 0) {
    const task = this.tasks.get(taskId);
    if (!task) throw new SwarmError(404, 'no such task');
    const auditing = task.audit?.workerId === worker.id;
    // A slow machine's draft of a question, arriving after it was given up
    // on, is used if the task is still open and nobody else has taken it.
    const late = !auditing && task.lapsed?.has(worker.id) && this.open.has(task.id) && task.leases.size === 0;
    if (late) task.lapsed.delete(worker.id);
    if (!auditing && !late && !task.leases.has(worker.id)) return { status: 'stale' }; // lease expired or task already settled
    if (auditing) task.audit = null;
    else task.leases.delete(worker.id);
    worker.taskId = null;

    const result = this.readResult(task, payload);
    if (!result) {
      this.strike(worker, 'malformed result');
      return { status: 'rejected' };
    }
    Object.assign(result, { workerId: worker.id, trusted: worker.trusted, ms: Number(ms) || 0 });
    worker.done += 1;
    if (auditing) {
      this.finishAudit(task, worker, result);
      return { status: 'verified' }; // a node cannot tell a re-check from live work
    }
    if (task.kind === 'generate') {
      this.takeDraft(task, worker, result);
      return { status: 'pending' };
    }
    task.results.push(result);
    worker.unresolved += 1;
    this.evaluate(task);
    return { status: task.status };
  }

  // Do two results for the same task say the same thing?
  agree(a, b, task) {
    if (task.kind === 'score') {
      if (a.scores.length !== b.scores.length) return false;
      if (a.texts.some((text, i) => text !== b.texts[i])) return false;
      const limit = task.scoreTolerance;
      let sameRival = 0;
      for (let i = 0; i < a.scores.length; i++) {
        if (Math.abs(a.scores[i] - b.scores[i]) > limit || Math.abs(a.margins[i] - b.margins[i]) > limit) return false;
        if (a.rivals[i] === b.rivals[i]) sameRival += 1;
      }
      // Scores alone are easy to fake: the model is sure of most tokens, so
      // "everything scored perfectly" is usually close. The runner-up token
      // cannot be guessed, so two checkers that mostly name the same one
      // have both run the model.
      return sameRival >= task.rivalAgreement * a.scores.length;
    }
    if (a.dim !== b.dim) return false;
    for (let i = 0; i < task.texts.length; i++) {
      const from = i * a.dim;
      const to = from + a.dim;
      if (cosine(a.data.subarray(from, to), b.data.subarray(from, to)) < this.opts.threshold) return false;
    }
    return true;
  }

  // The verified answer of a task, in the shape agree() compares.
  acceptedOf(task) {
    return task.kind === 'score' ? task.accepted : { dim: task.dim, data: task.accepted };
  }

  setAccepted(task, result) {
    if (task.kind === 'score') {
      task.accepted = { scores: result.scores, margins: result.margins, rivals: result.rivals, texts: result.texts };
    } else {
      task.accepted = result.data;
      task.dim = result.dim;
    }
  }

  // Credits a node earns per text for a confirmed result on this task.
  creditPer(task) {
    if (task.kind === 'score') return task.credits.check;
    if (task.kind === 'generate') return task.credits.write;
    return 1;
  }

  evaluate(task) {
    const results = task.results;
    const anchor = results.findIndex((result) => result.trusted);
    if (anchor !== -1) return this.evaluateAgainst(task, anchor);

    let best = [];
    for (let i = 0; i < results.length; i++) {
      const group = [i];
      for (let j = 0; j < results.length; j++) {
        if (j !== i && this.agree(results[i], results[j], task)) group.push(j);
      }
      if (group.length > best.length) best = group;
    }
    if (best.length >= this.opts.replication) return this.verify(task, best);

    if (results.length >= task.need) {
      if (task.status !== 'disputed') this.stats.disputes += 1;
      if (results.length >= this.opts.maxReplicas) {
        task.status = 'failed';
        this.settle(task);
        if (task.kind === 'score') return this.redraft(this.tasks.get(task.parent)); // nobody could agree on the scores: start over
        this.failTask(task);
      } else {
        task.status = 'disputed';
        task.need = results.length + 1; // ask one more node to break the tie
      }
    }
    return undefined;
  }

  failTask(task) {
    this.stats.failedTasks += 1;
    const job = this.jobs.get(task.jobId);
    job.failed += 1;
    this.finishJobIfDone(job);
  }

  // One result came from a trusted node, so the answer is known: every other
  // result either matches it or is wrong.
  evaluateAgainst(task, anchor) {
    const results = task.results;
    const group = [anchor];
    results.forEach((result, index) => {
      if (index === anchor) return;
      if (result.pass === undefined) {
        result.pass = this.agree(results[anchor], result, task);
        const worker = this.workers.get(result.workerId);
        if (worker && result.pass) this.passCheck(worker);
        else if (worker) this.failCheck(worker);
      }
      if (result.pass) group.push(index);
    });
    // The trusted answer stands once a partner has matched it, once enough
    // nodes were asked, or when nobody else is working on the task.
    if (group.length >= this.opts.replication || results.length >= this.opts.maxReplicas || task.leases.size === 0) {
      return this.verify(task, group);
    }
    if (results.length >= task.need) task.need = results.length + 1;
    return undefined;
  }

  // `group` lists the results that agree; the first one becomes the answer.
  verify(task, group) {
    const results = task.results;
    const count = task.texts.length;
    this.setAccepted(task, results[group[0]]);
    task.status = 'verified';
    task.verifiedBy = group.map((index) => results[index].workerId);
    const confirmed = group.some((index) => results[index].trusted);
    results.forEach((result, index) => {
      const worker = this.workers.get(result.workerId);
      if (!worker) return;
      if (group.includes(index)) {
        worker.agreed += 1;
        this.pay(worker, count * this.creditPer(task));
      } else if (result.pass !== false) {
        this.strike(worker, 'disagreed with the verified result'); // a failed check was already punished
      }
    });
    this.settle(task);
    const job = this.jobs.get(task.jobId);
    if (confirmed) job.checked += 1;
    else this.trackUnchecked(task);
    if (task.kind === 'score') return this.judgeDraft(task, confirmed);
    this.countVerified(task);
    return undefined;
  }

  // A task of a job is done: count it and finish the job if it was the last.
  countVerified(task) {
    const count = task.texts.length;
    this.stats.tasksVerified += 1;
    this.stats.textsVerified += count;
    this.recent.push([this.now(), count]);
    const job = this.jobs.get(task.jobId);
    job.verified += 1;
    this.finishJobIfDone(job);
  }

  // ---- language tasks ------------------------------------------------------

  // A node wrote a draft. Nothing is believed yet: unless the writer is
  // trusted, the draft goes to other nodes to be scored against the model.
  takeDraft(task, writer, result) {
    this.open.delete(task.id);
    task.generatorId = writer.id;
    task.tried.add(writer.id);
    writer.unresolved += 1;
    if (writer.trusted) {
      this.jobs.get(task.jobId).checked += 1;
      this.onDraft(task, writer, result);
      return this.acceptDraft(task, result.texts);
    }
    task.status = 'scoring';
    const check = {
      id: newId(6),
      jobId: task.jobId,
      kind: 'score',
      parent: task.id,
      generatorId: writer.id,
      model: task.model,
      credits: task.credits,
      marginTolerance: task.marginTolerance,
      marginBan: task.marginBan,
      scoreTolerance: task.scoreTolerance,
      rivalAgreement: task.rivalAgreement,
      instruction: task.instruction,
      maxNewTokens: task.maxNewTokens,
      urgent: task.urgent === true,
      priority: task.priority ?? 0,
      texts: task.texts,
      candidates: result.outputs,
      need: this.opts.replication,
      tried: new Set(),
      attempts: 0,
      results: [],
      leases: new Map(),
      status: 'pending',
      accepted: null,
    };
    task.scoreTaskId = check.id;
    this.tasks.set(check.id, check);
    this.open.add(check.id);
    this.onDraft(task, writer, result);
    return undefined;
  }

  writerDone(task) {
    const writer = this.workers.get(task.generatorId);
    if (writer) writer.unresolved -= 1;
    return writer;
  }

  acceptDraft(task, texts) {
    const writer = this.writerDone(task);
    task.accepted = { texts };
    task.status = 'verified';
    if (writer) {
      writer.agreed += 1;
      this.pay(writer, task.texts.length * this.creditPer(task));
    }
    this.countVerified(task);
  }

  // Put a language task back in the queue for someone else to write.
  redraft(task) {
    task.attempts += 1;
    task.generatorId = null;
    task.scoreTaskId = null;
    task.accepted = null;
    if (task.attempts >= this.opts.maxReplicas) {
      task.status = 'failed';
      return this.failTask(task);
    }
    task.status = 'pending';
    this.open.add(task.id);
    this.onRedraft(task);
    return undefined;
  }

  // How far the draft's worst token sat below the model's top choice.
  worstMargin(scored) {
    let worst = 0;
    for (const margin of scored.margins) worst = Math.max(worst, margin);
    return worst;
  }

  // Was every token the model's own top choice, within tolerance?
  faithful(scored, task) {
    return this.worstMargin(scored) <= task.marginTolerance;
  }

  // Far enough off that it cannot be two honest machines rounding differently.
  // Between the two limits a draft is simply written again, with no blame:
  // different processors have been measured nearly 2 apart on an honest
  // draft, while a single swapped token scores about 40.
  dishonest(scored, task) {
    return this.worstMargin(scored) > task.marginBan;
  }

  // How many tokens of each text sat off the model's top choice.
  offTopCounts(scored, candidates) {
    const counts = [];
    let at = 0;
    for (const tokens of candidates) {
      let off = 0;
      for (let k = 0; k < tokens.length; k++) if (scored.margins[at + k] > this.opts.offTopMargin) off += 1;
      counts.push(off);
      at += tokens.length;
    }
    return counts;
  }

  // Did the writer pick near-ties far more often than honest rounding does?
  steered(scored, scoreTask) {
    const counts = this.offTopCounts(scored, scoreTask.candidates);
    return counts.some((off, i) => off > Math.max(this.opts.offTopMin, Math.ceil(this.opts.offTopShare * scoreTask.candidates[i].length)));
  }

  // Add an accepted draft to its writer's running average margin, and flag
  // the writer if that average stays well above what honest machines show.
  recordMargins(writer, scored) {
    if (!writer) return;
    for (const margin of scored.margins) writer.marginSum += Math.max(0, margin);
    writer.marginTokens += scored.margins.length;
    const mean = writer.marginSum / writer.marginTokens;
    if (writer.marginTokens >= this.opts.meanMarginMinTokens && mean > this.opts.meanMarginFlag) {
      writer.flagged = `average margin ${mean.toFixed(3)} over ${writer.marginTokens} tokens`;
    } else if (writer.flagged?.startsWith('average margin')) {
      writer.flagged = null;
    }
  }

  // The scores for a draft have been verified. Decide what they mean for it.
  judgeDraft(scoreTask, confirmed) {
    const task = this.tasks.get(scoreTask.parent);
    if (!task || task.scoreTaskId !== scoreTask.id) return; // the draft was already replaced
    const scored = scoreTask.accepted;
    const steered = this.steered(scored, scoreTask);
    if (this.faithful(scored, task) && !steered) {
      const writer = this.workers.get(task.generatorId);
      this.recordMargins(writer, scored);
      if (writer) writer.softStrikes = Math.max(0, writer.softStrikes - this.opts.softStrikeFade);
      this.acceptDraft(task, scored.texts);
      return;
    }
    // The draft is not what the model writes here, so someone else writes it.
    // The writer is only blamed outright if it is far beyond what rounding
    // explains: with a trusted node's word for it that is proof, with two
    // volunteers' word it earns a strike. Smaller slips earn a soft strike,
    // which fades with good work, so an honest machine's rare slip costs
    // nothing but a lazy or steering writer cannot keep trying for free.
    const writer = this.writerDone(task);
    if (writer && this.dishonest(scored, task)) {
      if (confirmed) this.failCheck(writer);
      else this.strike(writer, 'wrote text the model would not write');
    } else if (writer) {
      this.softStrike(writer, steered ? 'picked near-ties far more often than honest machines do' : 'wrote a draft outside the honest limit');
    }
    this.redraft(task);
  }

  // A trusted node found that the verified scores of a draft were wrong.
  // Look at the draft again in the light of the right scores.
  rejudgeDraft(scoreTask) {
    const task = this.tasks.get(scoreTask.parent);
    if (!task || task.scoreTaskId !== scoreTask.id) return; // since rewritten by someone else
    const job = this.jobs.get(task.jobId);
    if (task.status !== 'verified') return;
    if (this.faithful(scoreTask.accepted, task)) {
      // The draft was fine; only the reported text or scores were off.
      task.accepted = { texts: scoreTask.accepted.texts };
      if (job.status === 'complete') this.onJobCorrected(job);
      return;
    }
    // The draft was waved through by nodes that lied about its scores, so the
    // task is written again. Its writer goes too if the draft was far off.
    const writer = this.workers.get(task.generatorId);
    if (writer && this.dishonest(scoreTask.accepted, task)) this.failCheck(writer);
    // A job that already failed is over, and its owner was given back what it
    // cost: writing the task again would only finish it a second time.
    if (job.status === 'failed') return;
    job.verified -= 1;
    this.stats.tasksVerified -= 1;
    this.stats.textsVerified -= task.texts.length;
    if (job.status === 'complete') {
      job.status = 'running';
      job.completedAt = null;
    }
    this.redraft(task);
  }

  // ---- re-checking ---------------------------------------------------------

  // Remember a task that only untrusted nodes vouched for, so a trusted node
  // can re-check it later.
  trackUnchecked(task) {
    this.unchecked.add(task.id);
    for (const id of task.verifiedBy) {
      const worker = this.workers.get(id);
      if (worker) worker.uncheckedTasks += 1;
    }
    if (this.unchecked.size > 2000) this.untrack(this.tasks.get(this.unchecked.values().next().value));
  }

  untrack(task) {
    if (!this.unchecked.delete(task.id)) return;
    for (const id of task.verifiedBy) {
      const worker = this.workers.get(id);
      if (worker) worker.uncheckedTasks -= 1;
    }
  }

  // A trusted node re-computed a task that untrusted nodes had agreed on.
  finishAudit(task, auditor, result) {
    const count = task.texts.length;
    const verifiers = task.verifiedBy.map((id) => this.workers.get(id)).filter(Boolean);
    const matches = this.agree(result, this.acceptedOf(task), task);
    this.untrack(task);
    auditor.agreed += 1;
    this.pay(auditor, count * this.creditPer(task));
    const job = this.jobs.get(task.jobId);
    job.checked += 1;
    if (matches) {
      for (const verifier of verifiers) this.passCheck(verifier);
      return;
    }
    // They agreed on a wrong answer: remove them and publish the right one.
    for (const verifier of verifiers) this.failCheck(verifier);
    this.setAccepted(task, result);
    task.verifiedBy = [auditor.id];
    this.stats.corrected += 1;
    job.corrected += 1;
    if (task.kind === 'score') this.rejudgeDraft(task);
    else if (job.status === 'complete') this.onJobCorrected(job);
  }

  // A settled task needs no more work: close it and drop the raw results.
  settle(task) {
    this.open.delete(task.id);
    for (const workerId of task.leases.keys()) {
      const worker = this.workers.get(workerId);
      if (worker && worker.taskId === task.id) worker.taskId = null;
    }
    task.leases.clear();
    for (const { workerId } of task.results) {
      const worker = this.workers.get(workerId);
      if (worker) worker.unresolved -= 1;
    }
    task.results = task.results.map(({ workerId, ms }) => ({ workerId, ms }));
  }

  finishJobIfDone(job) {
    if (job.verified + job.failed < job.taskIds.length) return;
    job.status = job.failed > 0 ? 'failed' : 'complete';
    job.completedAt = this.now();
    job.dim = this.tasks.get(job.taskIds[0]).dim ?? null;
    this.onJobFinished(job);
  }

  // Expire leases and forget long-gone nodes. Returns true if work was freed.
  sweep() {
    const now = this.now();
    let freed = false;
    const abandoned = [];
    for (const taskId of this.open) {
      const task = this.tasks.get(taskId);
      for (const [workerId, expiry] of task.leases) {
        if (expiry > now) continue;
        task.leases.delete(workerId);
        const worker = this.workers.get(workerId);
        if (worker && worker.taskId === task.id) worker.taskId = null;
        // A lent machine that went quiet holding a question's draft is not
        // asked to write that one again, and a trusted node may now write it.
        // If its draft arrives after all, before anyone else has taken the
        // task, it is still used: see submitResult().
        if (task.urgent && task.kind === 'generate' && worker && !worker.trusted) {
          task.tried.add(workerId);
          (task.lapsed ??= new Set()).add(workerId);
        }
        freed = true;
        abandoned.push(task);
      }
    }
    // A trusted answer should not wait forever on a partner that vanished.
    for (const task of abandoned) {
      if (task.status !== 'verified' && task.results.some((result) => result.trusted)) this.evaluate(task);
    }
    for (const taskId of this.unchecked) {
      const task = this.tasks.get(taskId);
      if (!task.audit || task.audit.expiry > now) continue;
      const worker = this.workers.get(task.audit.workerId);
      if (worker && worker.taskId === task.id) worker.taskId = null;
      task.audit = null;
    }
    for (const worker of this.workers.values()) {
      const idleFor = now - worker.lastSeen;
      if (!worker.waiting && worker.taskId === null && idleFor > 10 * 60_000) this.workers.delete(worker.id);
    }
    while (this.recent.length && now - this.recent[0][0] > 60_000) this.recent.shift();
    return freed;
  }

  // ---- reporting -----------------------------------------------------------

  snapshot() {
    const now = this.now();
    const windowMs = 15_000;
    let recentTexts = 0;
    for (const [at, texts] of this.recent) if (now - at <= windowMs) recentTexts += texts;
    const workers = [...this.workers.values()].map((worker) => {
      const online = this.isOnline(worker);
      let state = 'offline';
      if (worker.banned) state = 'banned';
      else if (worker.taskId !== null) state = 'computing';
      else if (online) state = 'idle';
      return {
        id: worker.id,
        label: worker.label,
        device: worker.device,
        trusted: worker.trusted,
        kinds: [...worker.kinds],
        state,
        checks: worker.checks,
        done: worker.done,
        agreed: worker.agreed,
        strikes: worker.strikes,
        lastStrike: worker.lastStrike ?? null,
        softStrikes: worker.softStrikes,
        flagged: worker.flagged,
        joinedAt: worker.joinedAt,
      };
    });
    return {
      now,
      config: {
        chunkSize: this.opts.chunkSize,
        replication: this.opts.replication,
        threshold: this.opts.threshold,
        maxStrikes: this.opts.maxStrikes,
        strictPairing: this.opts.strictPairing,
      },
      totals: {
        nodesOnline: workers.filter((w) => w.state === 'idle' || w.state === 'computing').length,
        textsVerified: this.stats.textsVerified,
        tasksVerified: this.stats.tasksVerified,
        openTasks: this.open.size,
        disputes: this.stats.disputes,
        strikes: this.stats.strikes,
        failedTasks: this.stats.failedTasks,
        trustedOnline: this.trustedOnline(),
        checksPassed: this.stats.checksPassed,
        checksFailed: this.stats.checksFailed,
        corrected: this.stats.corrected,
        unchecked: this.unchecked.size,
        textsPerSecond: recentTexts / (windowMs / 1000),
      },
      workers,
      jobs: [...this.jobs.values()].map((job) => this.describeJob(job)).reverse().slice(0, 50),
    };
  }
}
