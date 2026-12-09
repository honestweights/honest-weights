// The coordinator as it runs on Cloudflare (worker/index.mjs and
// worker/swarm-object.mjs), on Node: the Durable Object's SQLite storage is
// Node's own SQLite, and its WebSockets are stand-ins that keep what they were
// sent. This covers the glue between Cloudflare and lib/protocol.mjs that the
// other tests cannot reach: CORS, the client's address, saving between
// requests, and coming back after the object is evicted or hibernates.
// Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  // Older Node without node:sqlite: these tests are skipped.
}
// `cloudflare:workers` only exists on Cloudflare. Here it is a stand-in with
// the one class the Durable Object extends.
const canLoad = Boolean(DatabaseSync && module.registerHooks);
if (canLoad) {
  module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== 'cloudflare:workers') return next(specifier, context);
      const source = 'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }';
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    },
  });
  globalThis.WebSocketRequestResponsePair ??= class {
    constructor(request, response) {
      Object.assign(this, { request, response });
    }
  };
}
const { SwarmObject } = canLoad ? await import('../worker/swarm-object.mjs') : {};
const worker = canLoad ? (await import('../worker/index.mjs')).default : null;

const PAGES = 'https://honestweights.github.io';
const OPERATOR_KEY = 'operator-key-for-tests';
const ENV = { ALLOWED_ORIGINS: `${PAGES}, http://localhost:8000`, SWARM_API_KEY: OPERATOR_KEY, STRICT_PAIRING: 'true' };
const MODEL = 'qwen3.5-2b-web';

// The parts of a Durable Object's storage that worker/storage.mjs uses.
function durableStorage(db) {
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
        statement.run(...values);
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

// A WebSocket as the Hibernation API hands it to the object.
class FakeSocket {
  constructor(address) {
    this.sent = [];
    this.closed = null;
    this.attachment = { address, state: {} };
  }
  send(text) {
    if (this.closed) throw new Error('closed');
    this.sent.push(JSON.parse(text));
  }
  serializeAttachment(value) {
    this.attachment = structuredClone(value);
  }
  deserializeAttachment() {
    return structuredClone(this.attachment);
  }
  close(code, reason) {
    this.closed = { code, reason };
  }
  last(type) {
    return this.sent.findLast((message) => message.type === type);
  }
}

// One Durable Object over a database that outlives it, as Cloudflare's does.
function place(t, env = ENV) {
  const db = new DatabaseSync(':memory:');
  const sockets = [];
  const objects = [];
  const ctx = {
    storage: durableStorage(db),
    getWebSockets: () => sockets.filter((ws) => !ws.closed),
    acceptWebSocket: (ws) => sockets.push(ws),
    setWebSocketAutoResponse() {},
  };
  // Make (or, after an eviction, remake) the object.
  const start = () => {
    const object = new SwarmObject(ctx, env);
    objects.push(object);
    return object;
  };
  t.after(() => {
    for (const object of objects) clearInterval(object.timer);
  });
  // A socket the object has accepted.
  const socket = (object, address) => {
    const ws = new FakeSocket(address);
    ctx.acceptWebSocket(ws);
    object.connOf(ws);
    return ws;
  };
  return { db, sockets, start, socket, env };
}

const call = (object, method, path, { body, headers = {}, address = '203.0.113.1' } = {}) =>
  object.fetch(
    new Request(`https://coordinator.example${path}`, {
      method,
      headers: { 'cf-connecting-ip': address, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

// The Worker's front door, in front of `object`.
const front = (object, request, env = ENV) =>
  worker.fetch(request, { ...env, SWARM: { idFromName: (name) => name, get: () => object } });

async function lender(object, place, { address = '203.0.113.1', name = 'ada' } = {}) {
  const account = await (await call(object, 'POST', '/api/accounts', { body: { name }, address })).json();
  const node = await (await call(object, 'POST', '/api/nodes', { body: { account: account.key, kinds: [MODEL], label: 'Test GPU' }, address })).json();
  const ws = place.socket(object, address);
  object.webSocketMessage(ws, JSON.stringify({ type: 'hello', nodeId: node.nodeId, token: node.token, kinds: [MODEL] }));
  return { account, node, ws };
}

test('the front door adds CORS only for the swarm’s own pages, and sends only /api/ on', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const config = await front(object, new Request('https://coordinator.example/api/config', { headers: { origin: PAGES } }));
  assert.equal(config.status, 200);
  assert.equal(config.headers.get('access-control-allow-origin'), PAGES);
  assert.equal(config.headers.get('vary'), 'origin');

  const stranger = await front(object, new Request('https://coordinator.example/api/config', { headers: { origin: 'https://evil.example' } }));
  assert.equal(stranger.status, 200, 'the answer is public, but a stranger’s page cannot read it');
  assert.equal(stranger.headers.get('access-control-allow-origin'), null);

  const preflight = await front(object, new Request('https://coordinator.example/api/accounts', { method: 'OPTIONS', headers: { origin: PAGES } }));
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /x-account-key/);
  assert.equal(preflight.headers.get('access-control-allow-origin'), PAGES);

  assert.equal((await front(object, new Request('https://coordinator.example/'))).status, 200);
  assert.equal((await front(object, new Request('https://coordinator.example/donate.html'))).status, 404);
});

test('accounts and credits are saved after each request and survive the object being evicted', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const first = here.start();
  const account = await (await call(first, 'POST', '/api/accounts', { body: { name: 'ada' } })).json();
  // A change made by a request is saved without anything else happening.
  const renamed = await call(first, 'POST', '/api/accounts/me', { body: { name: 'ada lovelace' }, headers: { 'x-account-key': account.key } });
  assert.equal(renamed.status, 200);
  // Credits earned by confirmed work are saved within seconds while work runs.
  first.protocol.ledger.earn(account.id, 40);
  first.flush();

  // Cloudflare may drop the object from memory at any point; a new one reads the database.
  const second = here.start();
  const me = await call(second, 'GET', '/api/accounts/me', { headers: { 'x-account-key': account.key } });
  assert.equal(me.status, 200);
  const described = await me.json();
  assert.equal(described.id, account.id);
  assert.equal(described.name, 'ada lovelace');
  assert.equal(described.earned, 40);
  assert.ok(!JSON.stringify(described).includes(account.key.split('.')[1]), 'the key itself is never sent back');

  const wrong = await call(second, 'GET', '/api/accounts/me', { headers: { 'x-account-key': `${account.id}.not-the-secret` } });
  assert.equal(wrong.status, 401);
});

test('nobody can hand out credits on the public swarm, and operator routes need the operator key', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const account = await (await call(object, 'POST', '/api/accounts', { body: {} })).json();
  for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer ${OPERATOR_KEY}x` }, { 'x-account-key': account.key }, { authorization: `Bearer ${OPERATOR_KEY}` }]) {
    const granted = await call(object, 'POST', '/api/accounts/grant', { body: { account: account.id, credits: 1_000_000 }, headers });
    assert.equal(granted.status, 403, `grant with ${JSON.stringify(headers)} gave ${granted.status}`);
  }
  for (const headers of [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer ${OPERATOR_KEY}x` }, { 'x-account-key': account.key }]) {
    const hidden = await call(object, 'POST', '/api/feed/anything/hide', { body: {}, headers });
    assert.ok([401, 403].includes(hidden.status), `hide with ${JSON.stringify(headers)} gave ${hidden.status}`);
  }
  const me = await (await call(object, 'GET', '/api/accounts/me', { headers: { 'x-account-key': account.key } })).json();
  assert.equal(me.purchased ?? 0, 0);
  assert.equal(me.earned ?? 0, 0);
});

test('limits count by the address Cloudflare saw, not one a client claims', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const make = (address, headers = {}) => call(object, 'POST', '/api/accounts', { body: {}, address, headers });
  for (let i = 0; i < 10; i += 1) assert.equal((await make('198.51.100.7')).status, 201);
  assert.equal((await make('198.51.100.7')).status, 429, 'the eleventh account in an hour from one address');
  // Headers a client can set itself change nothing.
  for (const headers of [{ 'x-forwarded-for': '192.0.2.1' }, { 'x-real-ip': '192.0.2.2' }, { forwarded: 'for=192.0.2.3' }]) {
    assert.equal((await make('198.51.100.7', headers)).status, 429, JSON.stringify(headers));
  }
  assert.equal((await make('198.51.100.8')).status, 201, 'another address has its own allowance');
});

test('requests that are too large are turned away before they are read', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const huge = 'x'.repeat(object.maxBodyBytes + 1);
  const answer = await object.fetch(
    new Request('https://coordinator.example/api/accounts', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.1' }, body: JSON.stringify({ name: huge }) }),
  );
  assert.equal(answer.status, 413);
});

test('the socket address only takes WebSockets', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const plain = await call(object, 'GET', '/api/nodes/socket');
  assert.equal(plain.status, 426);
});

test('a sign-in returning from GitHub is redirected, with nothing in the body', { skip: !canLoad }, async (t) => {
  const object = place(t, { ...ENV, GITHUB_CLIENT_ID: 'Iv1.test', GITHUB_CLIENT_SECRET: 'secret' }).start();
  const started = await call(object, 'POST', '/api/auth/github', { body: { return: `${PAGES}/honest-weights/donate.html`, nonce: 'n'.repeat(32) } });
  assert.equal(started.status, 200, await started.clone().text());
  const state = new URL((await started.json()).url).searchParams.get('state');
  const back = await call(object, 'GET', `/api/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`);
  assert.equal(back.status, 302);
  assert.equal(back.headers.get('location'), `${PAGES}/honest-weights/donate.html#signin-error=cancelled`);
  assert.equal(await back.text(), '');
  // Sign-in may only send people back to the swarm's own pages.
  const elsewhere = await call(object, 'POST', '/api/auth/github', { body: { return: 'https://evil.example/', nonce: 'n'.repeat(32) } });
  assert.equal(elsewhere.status, 400);
});

test('a lender on a socket is listed live, and is still there after the object hibernates and wakes', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const first = here.start();
  const { ws, node } = await lender(first, here);
  assert.equal(ws.last('ready')?.nodeId, node.nodeId);

  const viewer = here.socket(first, '192.0.2.50');
  first.webSocketMessage(viewer, JSON.stringify({ type: 'watch' }));
  const live = viewer.last('live');
  assert.equal(live.online, 1);
  assert.equal(live.machines[0].name, 'ada');

  // Hibernation: memory is gone, the sockets and their attachments stay.
  const woken = here.start();
  const again = here.socket(woken, '192.0.2.51');
  woken.webSocketMessage(again, JSON.stringify({ type: 'watch' }));
  assert.equal(again.last('live').online, 1, 'the node is known again from its socket');
  // The node can carry on without saying hello again.
  woken.webSocketMessage(ws, JSON.stringify({ type: 'kinds', kinds: [MODEL] }));
  assert.equal(ws.last('error'), undefined, JSON.stringify(ws.sent.at(-1)));

  // Its socket closing takes it off the front page at once.
  woken.webSocketClose(ws, 1006, '');
  woken.webSocketMessage(again, JSON.stringify({ type: 'watch' }));
  assert.equal(again.last('live').online, 0);
});

test('a socket that has not said hello cannot act as a node', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const object = here.start();
  const ws = here.socket(object, '203.0.113.9');
  object.webSocketMessage(ws, JSON.stringify({ type: 'result', taskId: 'x', payload: { text: 'hi' } }));
  assert.equal(ws.last('error').status, 401);
  assert.equal(ws.closed?.code, 4001);

  const forged = here.socket(object, '203.0.113.9');
  object.webSocketMessage(forged, JSON.stringify({ type: 'hello', nodeId: 'made-up', token: 'made-up' }));
  assert.equal(forged.last('error').status, 401);
  assert.equal(forged.closed?.code, 4001);

  const junk = here.socket(object, '203.0.113.9');
  object.webSocketMessage(junk, 'not json');
  assert.equal(junk.last('error').status, 400);
});

test('free questions are limited per address, also over a socket', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const object = here.start();
  // Three lenders in three homes: enough to write an answer and check it twice.
  for (const [i, name] of ['ada', 'bo', 'cy'].entries()) await lender(object, here, { address: `203.0.113.${i + 1}`, name });
  const outcomes = [];
  for (let i = 0; i < 4; i += 1) {
    // A new tab each time, from the same address.
    const asker = here.socket(object, '198.51.100.20');
    object.webSocketMessage(asker, JSON.stringify({ type: 'watch' }));
    object.webSocketMessage(asker, JSON.stringify({ type: 'ask', question: `What is ${i} plus ${i}?` }));
    outcomes.push(asker.sent.at(-1));
  }
  // The first three are taken, and a lender starts writing each.
  assert.deepEqual(outcomes.map((message) => message.type), ['answer', 'answer', 'answer', 'error'], JSON.stringify(outcomes));
  assert.deepEqual(new Set(outcomes.slice(0, 3).map((message) => message.writer)), new Set(['ada', 'bo', 'cy']));
  assert.equal(outcomes[3].status, 429);
  // Someone else is not held back by them.
  const other = here.socket(object, '198.51.100.21');
  object.webSocketMessage(other, JSON.stringify({ type: 'watch' }));
  object.webSocketMessage(other, JSON.stringify({ type: 'ask', question: 'Why is the sky blue?' }));
  assert.notEqual(other.sent.at(-1).type, 'error', JSON.stringify(other.sent.at(-1)));
});

test('hourly limits carry on counting after the object sleeps and wakes, and one IPv6 home counts once', { skip: !canLoad }, async (t) => {
  const here = place(t);
  let object = here.start();
  // Ten addresses in one IPv6 /64, as one home connection can use.
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await call(object, 'POST', '/api/accounts', { body: {}, address: `2001:db8:5:6::${i + 1}` })).status, 201);
  }
  assert.equal((await call(object, 'POST', '/api/accounts', { body: {}, address: '2001:db8:5:6:ffff::1' })).status, 429);
  // Asleep, then woken by the next request: memory is gone, the count is not.
  object = here.start();
  assert.equal((await call(object, 'POST', '/api/accounts', { body: {}, address: '2001:db8:5:6::99' })).status, 429);
  assert.equal((await call(object, 'POST', '/api/accounts', { body: {}, address: '2001:db8:5:7::1' })).status, 201, 'the next network along is someone else');
});

test('only the swarm’s own pages may open a socket; the native app sends no Origin', { skip: !canLoad }, async (t) => {
  const object = place(t).start();
  const foreign = await call(object, 'GET', '/api/nodes/socket', { headers: { upgrade: 'websocket', origin: 'https://evil.example' } });
  assert.equal(foreign.status, 403);
});

test('a paid question cut off by a restart is given back when the object wakes', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const first = here.start();
  for (const [i, name] of ['ada', 'bo', 'cy'].entries()) await lender(first, here, { address: `203.0.113.${i + 1}`, name });
  const asker = await (await call(first, 'POST', '/api/accounts', { body: { name: 'asker' }, address: '198.51.100.30' })).json();
  first.protocol.ledger.earn(asker.id, 20);
  first.flush();
  const page = here.socket(first, '198.51.100.30');
  first.webSocketMessage(page, JSON.stringify({ type: 'watch' }));
  first.webSocketMessage(page, JSON.stringify({ type: 'ask', question: 'Why is the sky blue?', key: asker.key }));
  const asked = page.last('asked');
  assert.equal(asked.cost, 8);
  assert.equal(asked.balance, 12);

  // A deploy or eviction now: the question is gone from memory.
  const second = here.start();
  const me = await (await call(second, 'GET', '/api/accounts/me', { headers: { 'x-account-key': asker.key } })).json();
  assert.equal(me.balance, 20, 'the 8 credits came back');
  // And only once.
  const third = here.start();
  const again = await (await call(third, 'GET', '/api/accounts/me', { headers: { 'x-account-key': asker.key } })).json();
  assert.equal(again.balance, 20);
});

test('a paid question nobody finishes in time is given back, once', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const object = here.start();
  for (const [i, name] of ['ada', 'bo', 'cy'].entries()) await lender(object, here, { address: `203.0.113.${i + 1}`, name });
  const asker = await (await call(object, 'POST', '/api/accounts', { body: {}, address: '198.51.100.31' })).json();
  object.protocol.ledger.earn(asker.id, 20);
  const page = here.socket(object, '198.51.100.31');
  object.webSocketMessage(page, JSON.stringify({ type: 'watch' }));
  object.webSocketMessage(page, JSON.stringify({ type: 'ask', question: 'Why is the sky blue?', key: asker.key }));
  assert.equal(page.last('asked').balance, 12);
  // The writer never answers. After three minutes the question is given up on.
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60_000 + 1000;
  t.after(() => {
    Date.now = realNow;
  });
  object.protocol.tick();
  const failed = page.sent.findLast((message) => message.type === 'answer' && message.stage === 'failed');
  assert.ok(failed, JSON.stringify(page.sent.at(-1)));
  object.protocol.tick();
  const me = await (await call(object, 'GET', '/api/accounts/me', { headers: { 'x-account-key': asker.key } })).json();
  assert.equal(me.balance, 20);
  // Nothing left to give back on the next wake either.
  const woken = here.start();
  assert.equal((await (await call(woken, 'GET', '/api/accounts/me', { headers: { 'x-account-key': asker.key } })).json()).balance, 20);
});

test('a node caught after the object slept still loses what it earned before, and a banned node stays banned', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const first = here.start();
  const { account, node, ws } = await lender(first, here, { address: '203.0.113.1' });
  const other = await lender(first, here, { address: '203.0.113.2', name: 'bo' });
  // Paid for work two volunteers agreed on, which no trusted node has re-checked.
  first.protocol.swarm.pay(first.protocol.swarm.workers.get(node.nodeId), 12);
  first.protocol.swarm.workers.get(other.node.nodeId).banned = true;
  first.settle();
  assert.equal(first.protocol.ledger.get(account.id).earned, 12);

  // The object sleeps and wakes. Later a trusted check shows the work was wrong.
  const woken = here.start();
  const worker = woken.protocol.swarm.workers.get(node.nodeId);
  assert.equal(worker.credited, 12);
  woken.protocol.swarm.failCheck(worker);
  woken.flush();
  const me = await (await call(woken, 'GET', '/api/accounts/me', { headers: { 'x-account-key': account.key } })).json();
  assert.equal(me.balance, 0, 'the 12 credits were taken back');
  assert.equal(woken.protocol.swarm.workers.get(other.node.nodeId).banned, true);
  // Its socket keeps the ban too, for the next wake.
  assert.equal(here.start().protocol.swarm.workers.get(node.nodeId).banned, true);
  assert.ok(ws);
});

test('the object stays awake while a trusted node is online to re-check volunteers’ answers', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const object = here.start();
  const { swarm } = object.protocol;
  swarm.unchecked.add('some-task');
  assert.equal(object.protocol.busy(), false, 'with nobody trusted online, there is nothing to stay awake for');
  const trusted = await (await call(object, 'POST', '/api/nodes', { body: { kinds: [MODEL], label: 'operator', trusted: true }, headers: { authorization: `Bearer ${OPERATOR_KEY}` } })).json();
  const ws = here.socket(object, '203.0.113.50');
  object.webSocketMessage(ws, JSON.stringify({ type: 'hello', nodeId: trusted.nodeId, token: trusted.token, kinds: [MODEL] }));
  assert.equal(swarm.workers.get(trusted.nodeId).trusted, true);
  assert.equal(object.protocol.busy(), true);
  swarm.unchecked.clear();
  assert.equal(object.protocol.busy(), false);
});

test('a lender’s typed name is kept from the start, before they have earned anything', { skip: !canLoad }, async (t) => {
  const here = place(t);
  const first = here.start();
  const named = await (await call(first, 'POST', '/api/accounts', { body: { name: 'ada' } })).json();
  const renamed = await (await call(first, 'POST', '/api/accounts', { body: {} })).json();
  await call(first, 'POST', '/api/accounts/me', { body: { name: 'bo' }, headers: { 'x-account-key': renamed.key } });
  const woken = here.start();
  for (const [account, name] of [[named, 'ada'], [renamed, 'bo']]) {
    const me = await call(woken, 'GET', '/api/accounts/me', { headers: { 'x-account-key': account.key } });
    assert.equal(me.status, 200, name);
    assert.equal((await me.json()).name, name);
  }
});
