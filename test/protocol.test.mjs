// lib/protocol.mjs on its own, with no web server: what the Node coordinator
// and the Cloudflare Worker both run. Also the Worker's SQLite storage
// (worker/storage.mjs), on Node's own SQLite. Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { createProtocol, packResult, unpackResult } from '../lib/protocol.mjs';
import { Store } from '../lib/store.mjs';
import { SqlStore } from '../worker/storage.mjs';
import { fakeEmbed, simulatedWork } from '../scripts/simulated-node.mjs';

const encoder = new TextEncoder();

// A request as the servers in front hand it over.
const request = (method, pathname, { body, headers = {}, local = true, address = '127.0.0.1', signal } = {}) => ({
  method,
  url: new URL(pathname, 'http://coordinator'),
  header: (name) => headers[name],
  body: async () => encoder.encode(body === undefined ? '' : JSON.stringify(body)),
  address,
  local,
  signal,
});
const read = (answer) => JSON.parse(answer.body);

// A WebSocket as the servers in front hand it over. `saved` is what a Durable
// Object would keep in the socket's attachment.
function fakeSocket(address = '10.0.0.1') {
  const conn = {
    address,
    local: false,
    state: {},
    saved: null,
    sent: [],
    closed: null,
    send: (message) => conn.sent.push(message),
    close: (code, reason) => (conn.closed = { code, reason }),
    save: () => (conn.saved = structuredClone(conn.state)),
  };
  return conn;
}
const tasksSent = (conn) => conn.sent.filter((message) => message.type === 'task');

async function joinOverHttp(protocol, body = {}) {
  return read(await protocol.handle(request('POST', '/api/nodes', { body: { label: 'test node', ...body } })));
}

async function queue(protocol, texts) {
  const answer = await protocol.handle(request('POST', '/api/jobs', { body: { texts } }));
  assert.equal(answer.status, 201, answer.body);
  return read(answer);
}

// Sends what an honest node would for every task a socket has been given and
// not yet answered.
function answerTasks(protocol, conn, done = new Set()) {
  for (const task of tasksSent(conn)) {
    if (done.has(task.taskId)) continue;
    done.add(task.taskId);
    protocol.socketMessage(conn, packResult({ taskId: task.taskId, ms: 1 }, simulatedWork(task, 'honest')));
  }
  return done;
}

const texts = (n) => Array.from({ length: n }, (_, i) => `protocol sentence ${i}`);

test('outside /api/ the protocol answers nothing, so the server in front can serve pages', async () => {
  const protocol = createProtocol();
  assert.equal(await protocol.handle(request('GET', '/donate')), null);
  assert.equal(await protocol.handle(request('GET', '/')), null);
  const source = await protocol.handle(request('GET', '/source'));
  assert.equal(source.status, 302);
  assert.equal(source.headers.location, 'https://github.com/honestweights/honest-weights');
  const unknown = await protocol.handle(request('GET', '/api/nothing-here'));
  assert.equal(unknown.status, 404);
  assert.equal(read(unknown).error, 'not found');
  const config = read(await protocol.handle(request('GET', '/api/config')));
  assert.equal(config.socket, 'api/nodes/socket');
});

test('free jobs need the operator: the machine itself, or the API key when one is set', async () => {
  const open = createProtocol();
  assert.equal((await open.handle(request('POST', '/api/jobs', { body: { texts: ['a'] }, local: false }))).status, 403);
  assert.equal((await open.handle(request('POST', '/api/jobs', { body: { texts: ['a'] }, local: true }))).status, 201);

  // With a key, being local is not enough (a Worker is never local).
  const keyed = createProtocol({ apiKey: 'operator-key' });
  assert.equal((await keyed.handle(request('POST', '/api/jobs', { body: { texts: ['a'] }, local: true }))).status, 401);
  const wrong = { authorization: 'Bearer nope' };
  assert.equal((await keyed.handle(request('POST', '/api/jobs', { body: { texts: ['a'] }, headers: wrong }))).status, 401);
  const right = { authorization: 'Bearer operator-key' };
  assert.equal((await keyed.handle(request('POST', '/api/jobs', { body: { texts: ['a'] }, headers: right, local: false }))).status, 201);
  // The same goes for trusted nodes.
  assert.equal((await keyed.handle(request('POST', '/api/nodes', { body: { trusted: true }, local: false }))).status, 401);
  assert.equal((await keyed.handle(request('POST', '/api/nodes', { body: { trusted: true }, headers: right, local: false }))).status, 201);
});

test('a node joins with the address the server in front saw', async () => {
  const protocol = createProtocol();
  const joined = read(await protocol.handle(request('POST', '/api/nodes', { body: {}, address: '203.0.113.7' })));
  assert.equal(protocol.swarm.workers.get(joined.nodeId).ip, '203.0.113.7');
});

test('an embedding result packs into one binary message and back', () => {
  const vectors = Float32Array.from([1.5, -2, 0.25, 3]);
  const { header, data } = unpackResult(packResult({ taskId: 'abc', ms: 12 }, vectors));
  assert.deepEqual(header, { taskId: 'abc', ms: 12 });
  assert.deepEqual(Array.from(new Float32Array(data.slice().buffer)), Array.from(vectors));
  assert.throws(() => unpackResult(new Uint8Array([0, 0, 0, 50, 1])), /cut short/);
});

test('a node says hello on its socket and is sent work one task at a time', async () => {
  const protocol = createProtocol({ chunkSize: 4 });
  const joined = await joinOverHttp(protocol);
  const conn = fakeSocket();
  protocol.socketMessage(conn, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] }));
  assert.deepEqual(conn.sent, [{ type: 'ready', nodeId: joined.nodeId }]);
  assert.equal(conn.saved.nodeId, joined.nodeId, 'the socket keeps who it belongs to');

  await queue(protocol, texts(12)); // three tasks
  assert.equal(tasksSent(conn).length, 1, 'a node is given one task, not the whole queue');
  const [task] = tasksSent(conn);
  assert.equal(task.kind, 'embed');
  assert.equal(task.texts.length, 4);

  protocol.socketMessage(conn, packResult({ taskId: task.taskId, ms: 5 }, simulatedWork(task, 'honest')));
  const outcome = conn.sent.find((message) => message.type === 'outcome');
  assert.equal(outcome.taskId, task.taskId);
  assert.equal(outcome.status, 'pending'); // a second node has to agree
  assert.equal(tasksSent(conn).length, 2, 'the next task follows the result');
  assert.equal(protocol.swarm.isOnline(protocol.swarm.workers.get(joined.nodeId)), true);

  protocol.socketClosed(conn);
  assert.equal(protocol.swarm.workers.get(joined.nodeId).waiting, false);
});

test('a socket is closed for a node it does not know, and for a banned one', async () => {
  const protocol = createProtocol();
  const stranger = fakeSocket();
  protocol.socketMessage(stranger, JSON.stringify({ type: 'hello', nodeId: 'nope', token: 'nope' }));
  assert.equal(stranger.closed.code, 4001);

  const joined = await joinOverHttp(protocol);
  const early = fakeSocket();
  protocol.socketMessage(early, JSON.stringify({ type: 'kinds', kinds: ['embed'] }));
  assert.equal(early.sent[0].status, 401, 'nothing before hello');

  protocol.swarm.workers.get(joined.nodeId).banned = true;
  const banned = fakeSocket();
  protocol.socketMessage(banned, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token }));
  assert.equal(banned.closed.code, 4003);

  const garbled = fakeSocket();
  protocol.socketMessage(garbled, '{not json');
  assert.equal(garbled.sent[0].status, 400);
});

test('two nodes on sockets finish a job, and its result is the right one', async () => {
  const protocol = createProtocol({ chunkSize: 8 });
  const conns = [];
  for (let i = 0; i < 2; i++) {
    const joined = await joinOverHttp(protocol);
    const conn = fakeSocket(`10.0.0.${i + 1}`);
    protocol.socketMessage(conn, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] }));
    conns.push(conn);
  }
  const sample = texts(20);
  const job = await queue(protocol, sample);
  const done = conns.map(() => new Set());
  for (let round = 0; round < 10 && protocol.swarm.getJob(job.id).status === 'running'; round++) {
    conns.forEach((conn, i) => answerTasks(protocol, conn, done[i]));
  }
  assert.equal(protocol.swarm.getJob(job.id).status, 'complete');
  const result = await protocol.handle(request('GET', `/api/jobs/${job.id}/result`));
  const data = new Float32Array(result.body.slice().buffer);
  assert.equal(result.headers['x-embedding-dim'], '32');
  sample.forEach((text, i) => {
    const expected = fakeEmbed(text);
    for (let d = 0; d < 32; d++) assert.ok(Math.abs(data[i * 32 + d] - expected[d]) < 1e-3);
  });
});

test('a socket is answered pong to a ping, even before hello', () => {
  const protocol = createProtocol();
  const conn = fakeSocket();
  protocol.socketMessage(conn, JSON.stringify({ type: 'ping' }));
  assert.deepEqual(conn.sent, [{ type: 'pong' }]);
  assert.equal(conn.closed, null);
});

test('each outcome carries the balance of the account the node earns for', async () => {
  const protocol = createProtocol({ chunkSize: 8 });
  const conns = [];
  for (let i = 0; i < 2; i++) {
    const made = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: `lender ${i}` } })));
    const joined = await joinOverHttp(protocol, { account: made.key });
    const conn = fakeSocket(`10.0.1.${i + 1}`);
    protocol.socketMessage(conn, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] }));
    conns.push(conn);
  }
  const job = await queue(protocol, texts(16));
  const done = conns.map(() => new Set());
  for (let round = 0; round < 10 && protocol.swarm.getJob(job.id).status === 'running'; round++) {
    conns.forEach((conn, i) => answerTasks(protocol, conn, done[i]));
  }
  assert.equal(protocol.swarm.getJob(job.id).status, 'complete');
  const balances = conns.flatMap((conn) => conn.sent.filter((m) => m.type === 'outcome').map((m) => m.balance));
  assert.ok(balances.length > 0 && balances.every((b) => typeof b === 'number'));
  // By the last outcome, every confirmed task has been paid for.
  const last = conns.map((conn) => conn.sent.filter((m) => m.type === 'outcome').at(-1).balance);
  assert.ok(last.some((b) => b > 0));
});

test('one address can only make so many accounts and nodes an hour; the operator is never limited', async () => {
  const protocol = createProtocol({ limits: { accountsPerHour: 2, nodesPerHour: 3, maxNodes: 4 } });
  const stranger = (pathname, body, address = '203.0.113.9') => protocol.handle(request('POST', pathname, { body, local: false, address }));
  assert.equal((await stranger('/api/accounts', {})).status, 201);
  assert.equal((await stranger('/api/accounts', {})).status, 201);
  const third = await stranger('/api/accounts', {});
  assert.equal(third.status, 429);
  assert.match(read(third).error, /too many new accounts/);
  assert.equal((await stranger('/api/accounts', {}, '203.0.113.10')).status, 201, 'another address is not affected');

  for (let i = 0; i < 3; i++) assert.equal((await stranger('/api/nodes', { label: 'tab' })).status, 201);
  assert.equal((await stranger('/api/nodes', { label: 'tab' })).status, 429);
  // The fourth node fills the swarm; a fifth from anyone else is turned away.
  assert.equal((await stranger('/api/nodes', { label: 'tab' }, '203.0.113.11')).status, 201);
  assert.equal((await stranger('/api/nodes', { label: 'tab' }, '203.0.113.12')).status, 503);
  // The operator's own machine still gets in.
  assert.equal((await protocol.handle(request('POST', '/api/nodes', { body: { label: 'mine' } }))).status, 201);
  for (let i = 0; i < 3; i++) assert.equal((await protocol.handle(request('POST', '/api/accounts', { body: {} }))).status, 201);
});

test('a Durable Object that slept knows its sockets again and starts unfinished jobs over', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'protocol-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = createProtocol({ chunkSize: 8 }, { store: new Store(dir) });
  const conns = [];
  for (let i = 0; i < 2; i++) {
    const joined = await joinOverHttp(before);
    const conn = fakeSocket(`10.0.0.${i + 1}`);
    before.socketMessage(conn, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] }));
    conns.push(conn);
  }
  const job = await queue(before, texts(16));
  const oldTask = tasksSent(conns[0])[0];
  assert.ok(oldTask);

  // The object sleeps: memory is gone, the sockets and storage are not.
  const after = createProtocol({ chunkSize: 8 }, { store: new Store(dir) });
  for (const conn of conns) {
    conn.state = structuredClone(conn.saved);
    conn.sent = [];
    after.restoreSocket(conn);
  }
  for (const conn of conns) assert.ok(after.swarm.workers.has(conn.state.nodeId), 'the node is known again');
  assert.equal(after.swarm.getJob(job.id).status, 'running', 'the unfinished job is back in the queue');
  after.wake();
  assert.ok(conns.every((conn) => tasksSent(conn).length === 1), 'each node is offered work again');

  // A result for a task from before the sleep is answered, not an error.
  after.socketMessage(conns[1], packResult({ taskId: oldTask.taskId, ms: 1 }, simulatedWork(oldTask, 'honest')));
  assert.equal(conns[1].sent.at(-1).status, 'stale');

  const done = conns.map(() => new Set([oldTask.taskId]));
  for (let round = 0; round < 10 && after.swarm.getJob(job.id).status === 'running'; round++) {
    conns.forEach((conn, i) => answerTasks(after, conn, done[i]));
  }
  assert.equal(after.swarm.getJob(job.id).status, 'complete');
});

test('a long poll ends with 204 when no work comes, and as soon as the node hangs up', async () => {
  const protocol = createProtocol({ pollMs: 50 });
  const joined = await joinOverHttp(protocol);
  const headers = { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId };
  const quiet = await protocol.handle(request('POST', '/api/nodes/poll', { headers }));
  assert.equal(quiet.status, 204);

  const slow = createProtocol({ pollMs: 60_000 });
  const node = await joinOverHttp(slow);
  const hangUp = new AbortController();
  const parked = slow.handle(request('POST', '/api/nodes/poll', { headers: { authorization: `Bearer ${node.token}`, 'x-node-id': node.nodeId }, signal: hangUp.signal }));
  assert.equal(slow.busy(), true, 'a parked poll keeps the timer going');
  hangUp.abort();
  assert.equal((await parked).status, 499);
  assert.equal(slow.busy(), false);
});

// ---- the Worker's SQLite storage, on Node's own SQLite ----------------------

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without node:sqlite: these tests are skipped.
}

// The parts of a Durable Object's storage that worker/storage.mjs uses.
function durableStorage(db, counts = { writes: 0 }) {
  return {
    sql: {
      exec(query, ...params) {
        if (!params.length && query.trim().split(';').filter((part) => part.trim()).length > 1) {
          db.exec(query);
          return { toArray: () => [] };
        }
        const statement = db.prepare(query);
        const values = params.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value));
        if (/^\s*select/i.test(query)) return { toArray: () => statement.all(...values) };
        counts.writes += statement.run(...values).changes;
        return { toArray: () => [] };
      },
    },
    transactionSync(fn) {
      db.exec('BEGIN');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

test('the SQLite store keeps large values in parts and only rewrites accounts that changed', { skip: !DatabaseSync }, () => {
  const db = new DatabaseSync(':memory:');
  const counts = { writes: 0 };
  const store = new SqlStore(durableStorage(db, counts));
  // Texts bigger than one 2 MB value.
  const big = Array.from({ length: 3000 }, (_, i) => `${i} ${'x'.repeat(900)}`);
  store.saveJob({ id: 'job1', createdAt: 1, status: 'running' }, big);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM blobs WHERE name = 'texts:job1'").get().n >= 3);
  assert.deepEqual(store.readTexts('job1'), big);
  const vectors = Float32Array.from({ length: 400_000 }, (_, i) => i / 7);
  store.saveResult('job1', vectors);
  assert.deepEqual(store.readResult('job1').subarray(0, 5), vectors.subarray(0, 5));
  assert.equal(store.readResult('job1').length, vectors.length);
  store.updateJob({ id: 'job1', createdAt: 1, status: 'complete' });
  assert.equal(store.loadJobs()[0].record.status, 'complete');

  const accounts = [
    { id: 'a', earned: 1 },
    { id: 'b', earned: 2 },
  ];
  store.saveAccounts(accounts);
  const afterFirst = counts.writes;
  store.saveAccounts(accounts);
  assert.equal(counts.writes, afterFirst, 'nothing changed, nothing written');
  accounts[1].earned = 3;
  store.saveAccounts(accounts);
  assert.equal(counts.writes, afterFirst + 1, 'only the account that changed');
  assert.deepEqual(new SqlStore(durableStorage(db)).loadAccounts(), accounts);
  // An account merged into another at sign-in is left out of the next save, and goes.
  store.saveAccounts([accounts[0]]);
  assert.deepEqual(new SqlStore(durableStorage(db)).loadAccounts(), [accounts[0]]);
});

test('on SQLite, credits, finished jobs and the totals survive a restart', { skip: !DatabaseSync }, async () => {
  const db = new DatabaseSync(':memory:');
  const first = createProtocol({ chunkSize: 8 }, { store: new SqlStore(durableStorage(db)) });
  const account = read(await first.handle(request('POST', '/api/accounts', { body: { name: 'lender' } })));
  const conns = [];
  for (let i = 0; i < 2; i++) {
    const joined = await joinOverHttp(first, { account: account.key });
    const conn = fakeSocket(`10.0.0.${i + 1}`);
    first.socketMessage(conn, JSON.stringify({ type: 'hello', nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] }));
    conns.push(conn);
  }
  const sample = texts(16);
  const job = await queue(first, sample);
  const done = conns.map(() => new Set());
  for (let round = 0; round < 10 && first.swarm.getJob(job.id).status === 'running'; round++) {
    conns.forEach((conn, i) => answerTasks(first, conn, done[i]));
  }
  assert.equal(first.swarm.getJob(job.id).status, 'complete');
  first.flush();

  const second = createProtocol({ chunkSize: 8 }, { store: new SqlStore(durableStorage(db)) });
  const me = read(await second.handle(request('GET', '/api/accounts/me', { headers: { 'x-account-key': account.key } })));
  assert.equal(me.earned, 32, 'two nodes credited for 16 texts each');
  const described = read(await second.handle(request('GET', `/api/jobs/${job.id}`)));
  assert.equal(described.status, 'complete');
  const result = await second.handle(request('GET', `/api/jobs/${job.id}/result`));
  assert.equal(result.body.byteLength, 16 * 32 * 4);
  assert.deepEqual(read(await second.handle(request('GET', `/api/jobs/${job.id}/texts`))), sample);
  let lines = '';
  for await (const chunk of (await second.handle(request('GET', `/api/jobs/${job.id}/download`))).body) lines += chunk;
  assert.equal(lines.trim().split('\n').length, 16);
  const state = read(await second.handle(request('GET', '/api/state')));
  assert.equal(state.totals.textsVerified, 16);
});

test('a failed job is given back once, even if a trusted check later finds one of its answers wrong', async () => {
  const protocol = createProtocol({});
  const { ledger, swarm } = protocol;
  const { account, key } = ledger.create({ name: 'owner' });
  ledger.earn(account.id, 1000);
  const model = protocol.catalogue.bySize[0].id;
  const created = await protocol.handle({
    method: 'POST',
    url: new URL('http://coordinator/api/jobs'),
    header: (name) => ({ 'x-account-key': key })[name],
    body: async () => new TextEncoder().encode(JSON.stringify({ kind: 'generate', model, instruction: 'x', texts: Array(8).fill('hi'), public: true })),
    address: '10.0.0.1',
  });
  assert.equal(created.status, 201, created.body);
  const before = ledger.balance(account);
  const job = [...swarm.jobs.values()][0];
  const [a, b] = job.taskIds.map((id) => swarm.tasks.get(id));
  // One task passes on untrusted nodes' word, the other fails, so the job fails and is given back.
  Object.assign(a, { status: 'verified', scoreTaskId: 'score-a' });
  swarm.open.delete(a.id);
  job.verified += 1;
  b.status = 'failed';
  swarm.open.delete(b.id);
  swarm.failTask(b);
  assert.equal(job.status, 'failed');
  assert.equal(ledger.balance(account), 1000);
  assert.ok(before < 1000);

  // Later a trusted node finds the first task's scores were wrong.
  swarm.faithful = () => false;
  swarm.dishonest = () => false;
  swarm.rejudgeDraft({ id: 'score-a', parent: a.id, accepted: { texts: ['y'] } });
  assert.equal(job.status, 'failed', 'a job that is over stays over');
  assert.equal(a.status, 'verified', 'and nothing is written again for it');
  // Even if it did finish again, nothing more is given back.
  swarm.finishJobIfDone(job);
  assert.equal(ledger.balance(account), 1000);
  assert.equal(ledger.treasury.fees, 0);
});

test('addresses are counted per home: IPv4 as it is, IPv6 by its /64 network', async () => {
  const { addressKey } = await import('../lib/protocol.mjs');
  assert.equal(addressKey('203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8:1:2::1'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:DB8:0001:0002:0:0:0:9'), '2001:db8:1:2::/64');
  assert.equal(addressKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.notEqual(addressKey('2001:db8:1:3::1'), addressKey('2001:db8:1:2::1'));
});
