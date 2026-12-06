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
  workerTimeoutMs: 45_000, // silence after which a node counts as offline
  maxStrikes: 3, // strikes before a node is banned
  probation: 2, // unverified results a brand-new node may have outstanding
  maxReplicas: 5, // give up on a task after this many conflicting results
  uncheckedCap: 4, // while a trusted node is online: unchecked tasks a new node may pile up; doubles with each check it passes
  strictPairing: false, // never let two nodes from one account or address verify each other
  maxTexts: 100_000, // per job
  maxTextLength: 8_000, // characters per text
};

export class Swarm {
  constructor(options = {}) {
    this.opts = { ...DEFAULTS };
    for (const key of Object.keys(DEFAULTS)) {
      if (options[key] !== undefined) this.opts[key] = options[key];
    }
    this.now = options.now ?? Date.now;
    // Called with (worker, texts) each time a node's result is confirmed, and
    // with (job) when a job finishes. The coordinator uses these for credits
    // and for saving results.
    this.onAgreed = options.onAgreed ?? (() => {});
    this.onJobFinished = options.onJobFinished ?? (() => {});
    // Called with (worker, credits) when a node is caught and its credits are
    // taken back, and with (job) when a finished job's output was corrected.
    this.onRevoked = options.onRevoked ?? (() => {});
    this.onJobCorrected = options.onJobCorrected ?? (() => {});
    this.workers = new Map();
    this.jobs = new Map();
    this.tasks = new Map();
    this.open = new Set(); // ids of tasks that still need results, oldest first
    this.unchecked = new Set(); // ids of verified tasks no trusted node has confirmed yet
    this.stats = { textsVerified: 0, tasksVerified: 0, disputes: 0, strikes: 0, failedTasks: 0, checksPassed: 0, checksFailed: 0, corrected: 0 };
    this.recent = []; // [timestamp, texts] for verified tasks, for throughput
  }

  // ---- nodes ---------------------------------------------------------------

  addWorker({ label, device, accountId = null, trusted = false, ip = null } = {}) {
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
    if (worker.banned) throw new SwarmError(403, 'node is banned after repeated bad results');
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
  createJob(texts, { name, description, owner = null, cost = 0, id, createdAt } = {}) {
    const { chunkSize, maxTexts, maxTextLength } = this.opts;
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
      owner,
      cost,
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
        texts: texts.slice(start, start + chunkSize),
        need: this.opts.replication,
        results: [],
        leases: new Map(), // worker id -> expiry timestamp
        status: 'pending',
        accepted: null,
        dim: null,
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

  // All embeddings of a finished job as one Float32Array, in input order.
  jobResult(job) {
    if (job.status === 'running') throw new SwarmError(409, 'job is still running');
    if (job.status === 'failed') throw new SwarmError(409, 'job failed: some tasks never reached agreement');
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

  // The nodes that hold a lease on a task or have a result in for it.
  participants(task) {
    const ids = [...task.leases.keys(), ...task.results.map((result) => result.workerId)];
    return ids.map((id) => this.workers.get(id)).filter(Boolean);
  }

  canJoin(worker, task) {
    if (task.leases.has(worker.id)) return false;
    if (task.results.some((result) => result.workerId === worker.id)) return false;
    if (task.results.length + task.leases.size >= task.need) return false;
    const others = this.participants(task);
    if (worker.trusted) return !others.some((other) => other.trusted); // one trusted answer per task is enough
    if (!this.opts.strictPairing) return true;
    // Under strict pairing, one person with two tabs cannot vouch for themselves.
    return others.every(
      (other) => other.trusted || (other.ip !== worker.ip && (worker.accountId === null || other.accountId !== worker.accountId)),
    );
  }

  lease(worker, task) {
    task.leases.set(worker.id, this.now() + this.opts.leaseMs);
    worker.taskId = task.id;
    return task;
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
    if (worker.unresolved >= this.opts.probation + worker.agreed) return null;
    // Two nodes that agree on a lie verify each other at once, so the limit
    // above never touches them. While a trusted node is around to check work,
    // a node may only pile up a little unchecked work, and earns more room
    // with every check it passes.
    if (worker.uncheckedTasks >= this.opts.uncheckedCap * 2 ** Math.min(worker.checks, 20) && this.trustedOnline()) return null;
    for (const taskId of this.open) {
      const task = this.tasks.get(taskId);
      if (this.canJoin(worker, task)) return this.lease(worker, task);
    }
    return null;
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
      const others = this.participants(task);
      const score = others.length ? Math.min(...others.map((other) => other.checks)) : Infinity;
      if (best === null || score < bestScore) {
        best = task;
        bestScore = score;
      }
    }
    if (best) return this.lease(worker, best);

    for (const taskId of this.unchecked) {
      const task = this.tasks.get(taskId);
      if (task.audit) continue; // another trusted node is on it
      const verifiers = task.verifiedBy.map((id) => this.workers.get(id)).filter(Boolean);
      // Suspects first, then the least-proven nodes. The random part keeps
      // nodes from predicting which of their tasks will be re-checked.
      const proven = verifiers.length ? Math.min(...verifiers.map((verifier) => verifier.checks)) : 1e6;
      const score = (task.suspect ? -1e9 : 0) + proven + Math.random();
      if (score < bestScore) {
        best = task;
        bestScore = score;
      }
    }
    if (!best) return null;
    best.audit = { workerId: worker.id, expiry: this.now() + this.opts.leaseMs };
    worker.taskId = best.id;
    return best;
  }

  // `data` holds texts.length vectors back to back.
  submitResult(worker, taskId, data, ms = 0) {
    const task = this.tasks.get(taskId);
    if (!task) throw new SwarmError(404, 'no such task');
    const auditing = task.audit?.workerId === worker.id;
    if (!auditing && !task.leases.has(worker.id)) return { status: 'stale' }; // lease expired or task already settled
    if (auditing) task.audit = null;
    else task.leases.delete(worker.id);
    worker.taskId = null;

    const count = task.texts.length;
    const dim = data.length / count;
    let valid = data.length > 0 && Number.isInteger(dim) && dim >= 8 && dim <= 8192;
    for (let i = 0; valid && i < data.length; i++) valid = Number.isFinite(data[i]);
    if (!valid) {
      this.strike(worker, 'malformed result');
      return { status: 'rejected' };
    }

    const result = { workerId: worker.id, trusted: worker.trusted, dim, data, ms: Number(ms) || 0 };
    worker.done += 1;
    if (auditing) {
      this.finishAudit(task, worker, result);
      return { status: 'verified' }; // a node cannot tell a re-check from live work
    }
    task.results.push(result);
    worker.unresolved += 1;
    this.evaluate(task);
    return { status: task.status };
  }

  agree(a, b, count) {
    if (a.dim !== b.dim) return false;
    for (let i = 0; i < count; i++) {
      const from = i * a.dim;
      const to = from + a.dim;
      if (cosine(a.data.subarray(from, to), b.data.subarray(from, to)) < this.opts.threshold) return false;
    }
    return true;
  }

  evaluate(task) {
    const results = task.results;
    const count = task.texts.length;
    const anchor = results.findIndex((result) => result.trusted);
    if (anchor !== -1) return this.evaluateAgainst(task, anchor);

    let best = [];
    for (let i = 0; i < results.length; i++) {
      const group = [i];
      for (let j = 0; j < results.length; j++) {
        if (j !== i && this.agree(results[i], results[j], count)) group.push(j);
      }
      if (group.length > best.length) best = group;
    }
    if (best.length >= this.opts.replication) return this.verify(task, best);

    if (results.length >= task.need) {
      if (task.status !== 'disputed') this.stats.disputes += 1;
      if (results.length >= this.opts.maxReplicas) {
        task.status = 'failed';
        this.settle(task);
        this.stats.failedTasks += 1;
        const job = this.jobs.get(task.jobId);
        job.failed += 1;
        this.finishJobIfDone(job);
      } else {
        task.status = 'disputed';
        task.need = results.length + 1; // ask one more node to break the tie
      }
    }
    return undefined;
  }

  // One result came from a trusted node, so the answer is known: every other
  // result either matches it or is wrong.
  evaluateAgainst(task, anchor) {
    const results = task.results;
    const count = task.texts.length;
    const group = [anchor];
    results.forEach((result, index) => {
      if (index === anchor) return;
      if (result.pass === undefined) {
        result.pass = this.agree(results[anchor], result, count);
        const worker = this.workers.get(result.workerId);
        if (worker && result.pass) this.passCheck(worker);
        else if (worker) this.failCheck(worker);
      }
      if (result.pass) group.push(index);
    });
    // Enough matching results, or enough nodes asked: the trusted answer stands.
    if (group.length >= this.opts.replication || results.length >= this.opts.maxReplicas) return this.verify(task, group);
    if (results.length >= task.need) task.need = results.length + 1;
    return undefined;
  }

  // `group` lists the results that agree; the first one becomes the answer.
  verify(task, group) {
    const results = task.results;
    const count = task.texts.length;
    const winner = results[group[0]];
    task.accepted = winner.data;
    task.dim = winner.dim;
    task.status = 'verified';
    task.verifiedBy = group.map((index) => results[index].workerId);
    const confirmed = group.some((index) => results[index].trusted);
    results.forEach((result, index) => {
      const worker = this.workers.get(result.workerId);
      if (!worker) return;
      if (group.includes(index)) {
        worker.agreed += 1;
        this.pay(worker, count);
      } else if (result.pass !== false) {
        this.strike(worker, 'disagreed with the verified result'); // a failed check was already punished
      }
    });
    this.settle(task);
    this.stats.tasksVerified += 1;
    this.stats.textsVerified += count;
    this.recent.push([this.now(), count]);
    const job = this.jobs.get(task.jobId);
    job.verified += 1;
    if (confirmed) job.checked += 1;
    else this.trackUnchecked(task);
    this.finishJobIfDone(job);
  }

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
    const matches = this.agree(result, { dim: task.dim, data: task.accepted }, count);
    this.untrack(task);
    auditor.agreed += 1;
    this.pay(auditor, count);
    const job = this.jobs.get(task.jobId);
    job.checked += 1;
    if (matches) {
      for (const verifier of verifiers) this.passCheck(verifier);
      return;
    }
    // They agreed on a wrong answer: remove them and publish the right one.
    for (const verifier of verifiers) this.failCheck(verifier);
    task.accepted = result.data;
    task.dim = result.dim;
    task.verifiedBy = [auditor.id];
    this.stats.corrected += 1;
    job.corrected += 1;
    if (job.status === 'complete') this.onJobCorrected(job);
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
    job.dim = this.tasks.get(job.taskIds[0]).dim;
    this.onJobFinished(job);
  }

  // Expire leases and forget long-gone nodes. Returns true if work was freed.
  sweep() {
    const now = this.now();
    let freed = false;
    for (const taskId of this.open) {
      const task = this.tasks.get(taskId);
      for (const [workerId, expiry] of task.leases) {
        if (expiry > now) continue;
        task.leases.delete(workerId);
        const worker = this.workers.get(workerId);
        if (worker && worker.taskId === task.id) worker.taskId = null;
        freed = true;
      }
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
        state,
        checks: worker.checks,
        done: worker.done,
        agreed: worker.agreed,
        strikes: worker.strikes,
        lastStrike: worker.lastStrike ?? null,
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
