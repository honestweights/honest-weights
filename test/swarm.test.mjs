// End-to-end tests of the coordinator over real HTTP, with simulated nodes
// standing in for browsers. Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { createCoordinator } from '../coordinator.mjs';
import { cosine, Swarm } from '../lib/swarm.mjs';

const DIM = 32;

// A deterministic stand-in for a real embedding model.
function fakeEmbed(text) {
  let seed = 2166136261;
  for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
  const out = new Float32Array(DIM);
  for (let i = 0; i < DIM; i++) {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  }
  return out;
}

// Two made-up language models: a small one any node might hold and a big one
// that pays more.
const TEST_CATALOGUE = [
  { id: 'small', name: 'Small', runtime: 'browser', size: 1, source: { repo: 'test/small', dtype: 'q4' }, credits: { write: 6, check: 2 } },
  { id: 'big', name: 'Big', runtime: 'native', size: 8, source: { repo: 'test/big', file: 'big.gguf', sha256: 'none' }, credits: { write: 12, check: 4 } },
];

// Starts a coordinator for one test and shuts it and its nodes down afterwards,
// whether the test passed or not.
async function start(t, options = {}) {
  const coordinator = createCoordinator({ pollMs: 150, chunkSize: 8, apiKey: '', fee: 0, catalogue: TEST_CATALOGUE, ...options });
  await new Promise((resolve) => coordinator.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${coordinator.server.address().port}`;
  const nodes = [];
  t.after(async () => {
    for (const node of nodes) node.stopped = true;
    await coordinator.close();
    await Promise.allSettled(nodes.map((node) => node.done));
  });
  const addNode = (kind, accountKey, extra) => {
    const node = simulateNode(base, kind, accountKey, extra);
    nodes.push(node);
    return node;
  };
  return { coordinator, base, addNode };
}

// A stand-in for a language model. What it "writes" for a text is fixed, the
// way greedy decoding is, and scoring a draft tells whether each token is the
// one the model would have written.
const hashOf = (text) => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
};
const fakeWrite = (instruction, text) => {
  const hash = hashOf(`${instruction}|${text}`);
  return [hash % 1000, (hash >>> 5) % 1000, (hash >>> 11) % 1000, 2];
};
const fakeDecode = (ids) => ids.join('-');
const fakeOutput = (instruction, text) => fakeDecode(fakeWrite(instruction, text));

function fakeLanguageWork(task, kind) {
  const dishonest = kind === 'collude' || kind === 'badwriter';
  if (task.kind === 'generate') {
    const outputs = task.texts.map((text) => {
      if (dishonest) return [7, 7, 7, 2];
      const honest = fakeWrite(task.instruction, text);
      // A machine whose arithmetic rounds differently: one token is the
      // model's close second choice instead of its first.
      if (kind === 'rounding') return [honest[0] + 1, ...honest.slice(1)];
      // A steering writer swaps in a near-tie at every position it can. Each
      // swap is inside the margin limit; the number of them is not.
      if (kind === 'steer') return [honest[0] + 2, honest[1] + 2, honest[2] + 2, honest[3]];
      return honest;
    });
    return { outputs, texts: outputs.map(fakeDecode) };
  }
  // Scoring. A colluding or lazy node says every draft is perfect without
  // running the model, so it cannot know the runner-up tokens and has to
  // make them up.
  const guessing = kind === 'collude' || kind === 'lazy';
  const scores = [];
  const margins = [];
  const rivals = [];
  task.texts.forEach((text, n) => {
    const expected = fakeWrite(task.instruction, text);
    const candidate = task.candidates[n];
    scores.push(candidate.map((_, i) => (guessing ? -0.5 : -((hashOf(text) + i * 37) % 100) / 100 + (Math.random() - 0.5) * 1e-4)));
    // A close second choice scores a little below the top; anything else is far off.
    // A near-tie (+2) scores just below the top, inside the limit.
    const below = (token, i) => (token === expected[i] ? 0 : token === expected[i] + 1 ? 5 : token === expected[i] + 2 ? 1 : 40);
    margins.push(candidate.map((token, i) => (guessing ? 0 : below(token, i))));
    rivals.push(candidate.map((_, i) => (guessing ? 0 : (hashOf(text) + i * 101) % 5000)));
  });
  return { scores, margins, rivals, texts: task.candidates.map(fakeDecode) };
}

// kind: 'honest' adds float noise like a different GPU would, 'cheat' returns
// random vectors, 'collude' returns the same wrong answer as every other
// colluding node (and waves through any draft it is asked to check),
// 'badwriter' writes wrong drafts but checks honestly, 'rounding' is honest
// but its drafts land just outside the limit, 'lazy' writes honestly
// but approves every draft without running the model, 'vanish' takes one task
// and never answers. Pass { kinds: ['embed', 'small'] } for a node that also
// holds the language model called "small".
function simulateNode(base, kind, accountKey, extra = {}) {
  const node = { kind, stopped: false, id: null, tasks: 0 };
  node.done = (async () => {
    const joined = await fetch(`${base}/api/nodes`, {
      method: 'POST',
      body: JSON.stringify({ label: `sim ${kind}`, device: 'simulated', account: accountKey, ...extra }),
    }).then((r) => r.json());
    node.id = joined.nodeId;
    const headers = { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId, 'x-node-kinds': (extra.kinds ?? ['embed']).join(',') };
    while (!node.stopped) {
      const poll = await fetch(`${base}/api/nodes/poll`, { method: 'POST', headers });
      if (poll.status === 403) return; // banned
      if (poll.status !== 200) continue;
      const task = await poll.json();
      node.tasks += 1;
      if (kind === 'vanish') return;
      if (task.kind !== 'embed') {
        await fetch(`${base}/api/tasks/${task.taskId}/result`, {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify(fakeLanguageWork(task, kind)),
        });
        continue;
      }
      const data = new Float32Array(task.texts.length * DIM);
      task.texts.forEach((text, index) => {
        const vector = fakeEmbed(kind === 'collude' ? `wrong ${text}` : text);
        for (let i = 0; i < DIM; i++) {
          data[index * DIM + i] = kind === 'cheat' ? Math.random() * 2 - 1 : vector[i] + (Math.random() - 0.5) * 1e-4;
        }
      });
      await fetch(`${base}/api/tasks/${task.taskId}/result`, { method: 'POST', headers, body: Buffer.from(data.buffer) });
    }
  })();
  return node;
}

const newAccount = (base, name) =>
  fetch(`${base}/api/accounts`, { method: 'POST', body: JSON.stringify({ name }) }).then((r) => r.json());
const accountOf = (base, key) => fetch(`${base}/api/accounts/me`, { headers: { 'x-account-key': key } }).then((r) => r.json());

// Queues a job and waits for it. With an account key the job is paid for with
// credits; without one it is a free operator job.
async function runJob(base, texts, accountKey) {
  const response = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: accountKey ? { 'x-account-key': accountKey } : {},
    body: JSON.stringify({ texts, public: true }),
  });
  assert.equal(response.status, 201);
  const job = await response.json();
  const deadline = Date.now() + 10_000;
  for (;;) {
    const status = await fetch(`${base}/api/jobs/${job.id}`).then((r) => r.json());
    if (status.status !== 'running') return status;
    assert.ok(Date.now() < deadline, `job did not finish: ${JSON.stringify(status)}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function assertResultsCorrect(base, jobId, texts) {
  const response = await fetch(`${base}/api/jobs/${jobId}/result`);
  assert.equal(response.status, 200);
  const dim = Number(response.headers.get('x-embedding-dim'));
  assert.equal(dim, DIM);
  const data = new Float32Array(await response.arrayBuffer());
  assert.equal(data.length, texts.length * DIM);
  texts.forEach((text, index) => {
    const similarity = cosine(data.subarray(index * DIM, (index + 1) * DIM), fakeEmbed(text));
    assert.ok(similarity > 0.999, `text ${index} has a wrong embedding (cosine ${similarity})`);
  });
}

const sampleTexts = (n) => Array.from({ length: n }, (_, i) => `sample sentence number ${i}`);

test('two honest nodes complete a job with correct embeddings', async (t) => {
  const { base, addNode } = await start(t);
  addNode('honest');
  addNode('honest');
  const texts = sampleTexts(50);
  const status = await runJob(base, texts);
  assert.equal(status.status, 'complete');
  assert.equal(status.verified, 7); // 50 texts in chunks of 8
  await assertResultsCorrect(base, status.id, texts);
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.equal(state.totals.textsVerified, 50);
  assert.equal(state.totals.strikes, 0);
});

test('a cheating node is caught, banned, and never corrupts the output', async (t) => {
  const { base, addNode } = await start(t, { maxStrikes: 2 });
  const cheat = addNode('cheat');
  await new Promise((resolve) => setTimeout(resolve, 50)); // let the cheat park first so it is given work
  addNode('honest');
  addNode('honest');
  const texts = sampleTexts(120);
  const status = await runJob(base, texts);
  assert.equal(status.status, 'complete');
  await assertResultsCorrect(base, status.id, texts);
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  const cheater = state.workers.find((w) => w.id === cheat.id);
  assert.ok(cheat.tasks > 0, 'the cheat should have been given work');
  assert.equal(cheater.state, 'banned');
  assert.ok(cheater.strikes >= 2);
  assert.ok(cheater.done <= 4, `a new node on probation returned ${cheater.done} unverified results`);
  assert.equal(cheater.agreed, 0);
  assert.ok(state.totals.disputes >= 2);
  for (const honest of state.workers.filter((w) => w.id !== cheat.id)) assert.equal(honest.strikes, 0);
});

test('with only one honest node and one cheat, nothing is verified', async (t) => {
  const { base, addNode } = await start(t, { maxStrikes: 99 });
  addNode('cheat');
  addNode('honest');
  await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ texts: sampleTexts(8) }) });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.equal(state.totals.textsVerified, 0);
  assert.equal(state.totals.disputes, 1);
  assert.equal(state.jobs[0].status, 'running');
});

test('a task held by a node that vanishes is reassigned', async (t) => {
  const { base, addNode } = await start(t, { leaseMs: 200 });
  const vanish = addNode('vanish');
  await new Promise((resolve) => setTimeout(resolve, 50));
  addNode('honest');
  addNode('honest');
  const texts = sampleTexts(20);
  const status = await runJob(base, texts);
  assert.equal(status.status, 'complete');
  assert.equal(vanish.tasks, 1);
  await assertResultsCorrect(base, status.id, texts);
});

test('malformed results are rejected and earn a strike', async (t) => {
  const { base, addNode } = await start(t);
  const joined = await fetch(`${base}/api/nodes`, { method: 'POST', body: '{}' }).then((r) => r.json());
  const headers = { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId };
  await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ texts: sampleTexts(8) }) });
  const task = await fetch(`${base}/api/nodes/poll`, { method: 'POST', headers }).then((r) => r.json());
  const bad = new Float32Array(8 * DIM).fill(NaN);
  const outcome = await fetch(`${base}/api/tasks/${task.taskId}/result`, {
    method: 'POST',
    headers,
    body: Buffer.from(bad.buffer),
  }).then((r) => r.json());
  assert.equal(outcome.status, 'rejected');
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.equal(state.workers[0].strikes, 1);
});

test('nodes need a valid token, and jobs need the API key when one is set', async (t) => {
  const { base, addNode } = await start(t, { apiKey: 'test-key' });
  const poll = await fetch(`${base}/api/nodes/poll`, { method: 'POST', headers: { 'x-node-id': 'nope', authorization: 'Bearer x' } });
  assert.equal(poll.status, 401);
  const body = JSON.stringify({ texts: ['hello'] });
  const denied = await fetch(`${base}/api/jobs`, { method: 'POST', body });
  assert.equal(denied.status, 401);
  const allowed = await fetch(`${base}/api/jobs`, { method: 'POST', body, headers: { authorization: 'Bearer test-key' } });
  assert.equal(allowed.status, 201);
  const job = await allowed.json();
  // Reading is open to everyone, key or not.
  const details = await fetch(`${base}/api/jobs/${job.id}`);
  assert.equal(details.status, 200);
  const texts = await fetch(`${base}/api/jobs/${job.id}/texts`).then((r) => r.json());
  assert.deepEqual(texts, ['hello']);
});

test('without an API key, requests that came through a proxy cannot submit jobs', async (t) => {
  const { base } = await start(t);
  const body = JSON.stringify({ texts: ['hello'] });
  const proxied = await fetch(`${base}/api/jobs`, { method: 'POST', body, headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(proxied.status, 403);
  const direct = await fetch(`${base}/api/jobs`, { method: 'POST', body });
  assert.equal(direct.status, 201);
});

test('static files cannot escape the public directory', async (t) => {
  const { base, addNode } = await start(t);
  const response = await fetch(`${base}/..%2fcoordinator.mjs`);
  assert.equal(response.status, 404);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
});

test('donors earn credits for confirmed work and spend them on their own jobs', async (t) => {
  const { base, addNode } = await start(t);
  const ada = await newAccount(base, 'Ada');
  const bo = await newAccount(base, 'Bo');
  addNode('honest', ada.key);
  addNode('honest', bo.key);

  // A free operator job puts the first credits into circulation.
  await runJob(base, sampleTexts(50));
  assert.equal((await accountOf(base, ada.key)).balance, 50);
  assert.equal((await accountOf(base, bo.key)).balance, 50);

  // Ada queues 10 texts: 2 credits each, because two nodes compute each text.
  const texts = sampleTexts(10);
  const status = await runJob(base, texts, ada.key);
  assert.equal(status.owner, 'Ada');
  assert.equal(status.cost, 20);
  await assertResultsCorrect(base, status.id, texts);
  const after = await accountOf(base, ada.key);
  assert.equal(after.spent, 20);
  assert.equal(after.earned, 60); // her own node helped compute her job
  assert.equal((await accountOf(base, bo.key)).balance, 60);

  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.deepEqual(state.donors.map((d) => d.name).sort(), ['Ada', 'Bo']);

  // The results are a public download.
  const lines = (await fetch(`${base}/api/jobs/${status.id}/download`).then((r) => r.text())).trim().split('\n');
  assert.equal(lines.length, 10);
  assert.equal(JSON.parse(lines[3]).text, texts[3]);
  assert.equal(JSON.parse(lines[3]).embedding.length, DIM);
});

test('an account cannot spend credits it does not have, and must agree the job is public', async (t) => {
  const { base, addNode } = await start(t);
  const ada = await newAccount(base, 'Ada');
  const headers = { 'x-account-key': ada.key };
  const broke = await fetch(`${base}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ texts: ['hi'], public: true }) });
  assert.equal(broke.status, 402);

  addNode('honest', ada.key);
  addNode('honest');
  await runJob(base, sampleTexts(8));
  const shy = await fetch(`${base}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ texts: ['hi'] }) });
  assert.equal(shy.status, 400);
  const tooBig = await fetch(`${base}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ texts: sampleTexts(5), public: true }) });
  assert.equal(tooBig.status, 402);
  assert.equal((await accountOf(base, ada.key)).balance, 8); // nothing was taken by the refusals

  const stranger = await fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'x-account-key': 'nope.nope' }, body: '{}' });
  assert.equal(stranger.status, 401);
});

test('credits and finished jobs survive a restart, and unfinished jobs are queued again', async (t) => {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'gpu-swarm-test-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const texts = sampleTexts(20);
  const waiting = sampleTexts(5).map((text) => `unfinished ${text}`);
  let key;
  let finishedId;
  let waitingId;

  await t.test('first run', async (t) => {
    const { base, addNode, coordinator } = await start(t, { dataDir });
    key = (await newAccount(base, 'Ada')).key;
    const nodes = [addNode('honest', key), addNode('honest')];
    finishedId = (await runJob(base, texts)).id;
    // Stop the nodes, then queue a job nobody will compute before shutdown.
    for (const node of nodes) node.stopped = true;
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const worker of coordinator.swarm.workers.values()) worker.banned = true;
    const queued = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: { 'x-account-key': key },
      body: JSON.stringify({ texts: waiting, public: true, name: 'left waiting' }),
    });
    assert.equal(queued.status, 201);
    waitingId = (await queued.json()).id;
  });

  await t.test('second run', async (t) => {
    const { base, addNode } = await start(t, { dataDir });
    const account = await accountOf(base, key);
    assert.equal(account.earned, 20);
    assert.equal(account.spent, 10);
    assert.equal(account.name, 'Ada');

    const finished = await fetch(`${base}/api/jobs/${finishedId}`).then((r) => r.json());
    assert.equal(finished.status, 'complete');
    await assertResultsCorrect(base, finishedId, texts);
    assert.deepEqual(await fetch(`${base}/api/jobs/${finishedId}/texts`).then((r) => r.json()), texts);

    const requeued = await fetch(`${base}/api/jobs/${waitingId}`).then((r) => r.json());
    assert.equal(requeued.status, 'running');
    assert.equal(requeued.name, 'left waiting');
    addNode('honest');
    addNode('honest');
    const deadline = Date.now() + 5000;
    while ((await fetch(`${base}/api/jobs/${waitingId}`).then((r) => r.json())).status === 'running') {
      assert.ok(Date.now() < deadline, 'the requeued job did not finish');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await assertResultsCorrect(base, waitingId, waiting);
  });
});

// ---- trusted nodes and known-answer checks ----

const stateOf = (base) => fetch(`${base}/api/state`).then((r) => r.json());

async function waitFor(check, what) {
  const deadline = Date.now() + 8000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const allChecked = (base) => waitFor(async () => (await stateOf(base)).totals.unchecked === 0, 'every task to be checked');

test('honest nodes pass the checks a trusted node makes on them', async (t) => {
  const { base, addNode } = await start(t);
  addNode('honest', undefined, { trusted: true });
  addNode('honest');
  addNode('honest');
  const texts = sampleTexts(64);
  const status = await runJob(base, texts);
  await allChecked(base);
  await assertResultsCorrect(base, status.id, texts);
  const state = await stateOf(base);
  assert.equal(state.totals.trustedOnline, true);
  assert.ok(state.totals.checksPassed > 0);
  assert.equal(state.totals.checksFailed, 0);
  assert.equal(state.totals.strikes, 0);
  assert.equal(state.jobs[0].checked, 8);
  assert.equal(state.jobs[0].corrected, 0);
});

test('two colluding nodes are believed until a trusted node re-checks their work', async (t) => {
  const { base, addNode } = await start(t);
  const one = await newAccount(base, 'Colluder one');
  const two = await newAccount(base, 'Colluder two');
  const nodes = [addNode('collude', one.key), addNode('collude', two.key)];
  const texts = sampleTexts(40);
  const status = await runJob(base, texts);

  // Nothing but agreement was checked, so the lie went through and was paid for.
  const before = new Float32Array(await fetch(`${base}/api/jobs/${status.id}/result`).then((r) => r.arrayBuffer()));
  assert.ok(cosine(before.subarray(0, DIM), fakeEmbed(texts[0])) < 0.9, 'the colluders should have got a wrong answer accepted');
  assert.equal((await accountOf(base, one.key)).balance, 40);

  addNode('honest', undefined, { trusted: true });
  await allChecked(base);
  await assertResultsCorrect(base, status.id, texts);
  const state = await stateOf(base);
  assert.equal(state.jobs[0].corrected, 5);
  assert.equal(state.jobs[0].checked, 5);
  for (const node of nodes) assert.equal(state.workers.find((w) => w.id === node.id).state, 'banned');
  assert.equal((await accountOf(base, one.key)).balance, 0);
  assert.equal((await accountOf(base, two.key)).balance, 0);
  assert.deepEqual(state.donors, []);
});

test('while a trusted node is online, colluding nodes are stopped after a few tasks', async (t) => {
  const { base, addNode } = await start(t);
  const one = await newAccount(base, 'Colluder one');
  const two = await newAccount(base, 'Colluder two');
  addNode('honest', undefined, { trusted: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const colluders = [addNode('collude', one.key), addNode('collude', two.key)];
  addNode('honest');
  const texts = sampleTexts(160);
  const status = await runJob(base, texts);
  await allChecked(base);
  await assertResultsCorrect(base, status.id, texts);
  const state = await stateOf(base);
  for (const node of colluders) {
    const seen = state.workers.find((w) => w.id === node.id);
    assert.equal(seen.state, 'banned');
    assert.ok(seen.done <= 6, `a colluder got ${seen.done} of 20 tasks in before being caught`);
  }
  assert.ok((await accountOf(base, one.key)).balance <= 0);
  assert.ok((await accountOf(base, two.key)).balance <= 0);
});

test('only the operator can add a trusted node', async (t) => {
  const { base } = await start(t);
  const body = JSON.stringify({ trusted: true });
  const outsider = await fetch(`${base}/api/nodes`, { method: 'POST', body, headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(outsider.status, 403);
  const operator = await fetch(`${base}/api/nodes`, { method: 'POST', body });
  assert.equal(operator.status, 201);
  const state = await stateOf(base);
  assert.deepEqual(state.workers.map((w) => w.trusted), [true]);
});

test('under strict pairing, two nodes at one address cannot verify each other', async (t) => {
  const { base, addNode } = await start(t, { strictPairing: true });
  addNode('honest');
  addNode('honest');
  const texts = sampleTexts(16);
  const response = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ texts }) });
  const job = await response.json();
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal((await stateOf(base)).totals.tasksVerified, 0);

  // A trusted node is allowed to pair with anyone.
  addNode('honest', undefined, { trusted: true });
  await waitFor(async () => (await stateOf(base)).jobs[0].status === 'complete', 'the job to finish');
  await assertResultsCorrect(base, job.id, texts);
});

// ---- language-model jobs ----

const LLM = { kinds: ['embed', 'small'] };
const BIG = { kinds: ['big'] }; // like a native node: one large model, no embeddings
const INSTRUCTION = 'Summarise the text in one short sentence.';

async function queueLanguageJob(base, texts, accountKey, model) {
  const response = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: accountKey ? { 'x-account-key': accountKey } : {},
    body: JSON.stringify({ kind: 'generate', instruction: INSTRUCTION, texts, public: true, model }),
  });
  assert.equal(response.status, 201);
  return response.json();
}

const jobIsComplete = (base, id) => async () => (await fetch(`${base}/api/jobs/${id}`).then((r) => r.json())).status === 'complete';

async function assertOutputsCorrect(base, jobId, texts) {
  const outputs = await fetch(`${base}/api/jobs/${jobId}/result`).then((r) => r.json());
  assert.deepEqual(outputs, texts.map((text) => fakeOutput(INSTRUCTION, text)));
}

test('one node writes, two others check, and the answer counts once the scores agree', async (t) => {
  const { base, addNode } = await start(t);
  const accounts = await Promise.all(['A', 'B', 'C'].map((name) => newAccount(base, name)));
  for (const account of accounts) addNode('honest', account.key, LLM);
  const embedOnly = addNode('honest');
  const texts = sampleTexts(10);
  const job = await queueLanguageJob(base, texts);
  assert.equal(job.kind, 'generate');
  assert.equal(job.tasks, 3); // 10 texts in chunks of 4
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  await assertOutputsCorrect(base, job.id, texts);

  // Per text: 6 credits to the writer and 2 to each of two checkers.
  const balances = await Promise.all(accounts.map((account) => accountOf(base, account.key)));
  assert.equal(balances.reduce((sum, account) => sum + account.earned, 0), 10 * (6 + 2 * 2));

  const state = await stateOf(base);
  assert.equal(state.totals.strikes, 0);
  assert.equal(state.workers.find((w) => w.id === embedOnly.id).done, 0, 'a node without the language model must not get language work');

  const lines = (await fetch(`${base}/api/jobs/${job.id}/download`).then((r) => r.text())).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(lines[4], { text: texts[4], output: fakeOutput(INSTRUCTION, texts[4]) });
});

test('a draft the model would not have written is rejected and written again', async (t) => {
  const { base, addNode } = await start(t);
  const bad = addNode('badwriter', undefined, LLM);
  await new Promise((resolve) => setTimeout(resolve, 50)); // let it park first so it gets a draft to write
  for (let i = 0; i < 3; i++) addNode('honest', undefined, LLM);
  const texts = sampleTexts(8);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  await assertOutputsCorrect(base, job.id, texts);
  const seen = (await stateOf(base)).workers.find((w) => w.id === bad.id);
  assert.ok(seen.strikes >= 1, 'the bad writer should have been struck');
});

test('a trusted node and a single volunteer are enough for language jobs', async (t) => {
  const { base, addNode } = await start(t);
  addNode('honest', undefined, { ...LLM, trusted: true });
  addNode('honest', undefined, LLM);
  const texts = sampleTexts(12);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  await assertOutputsCorrect(base, job.id, texts);
});

test('a ring that waves its own fake drafts through is undone by a trusted node', async (t) => {
  const { base, addNode } = await start(t);
  const accounts = await Promise.all(['X', 'Y', 'Z'].map((name) => newAccount(base, name)));
  const ring = accounts.map((account) => addNode('collude', account.key, LLM));
  const texts = sampleTexts(8);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the ring to finish the job');
  const fake = await fetch(`${base}/api/jobs/${job.id}/result`).then((r) => r.json());
  assert.equal(fake[0], '7-7-7-2'); // the lie was accepted, and paid for
  assert.ok((await accountOf(base, accounts[0].key)).earned > 0);

  addNode('honest', undefined, { ...LLM, trusted: true });
  await waitFor(async () => {
    const state = await stateOf(base);
    return state.totals.unchecked === 0 && state.jobs[0].status === 'complete' && state.totals.openTasks === 0;
  }, 'the trusted node to redo the job');
  await assertOutputsCorrect(base, job.id, texts);
  const state = await stateOf(base);
  for (const node of ring) assert.equal(state.workers.find((w) => w.id === node.id).state, 'banned');
  for (const account of accounts) assert.ok((await accountOf(base, account.key)).balance <= 0);
});

// ---- making money: bought credits, the operator's fee, unlisted jobs ----

test('bought credits pay for unlisted jobs and the operator keeps a fee', async (t) => {
  const { base, addNode } = await start(t, { privatePool: true, fee: 0.25 });
  const buyer = await newAccount(base, 'Buyer');
  const outsider = { 'x-forwarded-for': '203.0.113.9' };
  const grant = (headers) =>
    fetch(`${base}/api/accounts/grant`, { method: 'POST', headers, body: JSON.stringify({ account: buyer.id, credits: 100, note: 'test sale' }) });
  assert.equal((await grant(outsider)).status, 403); // only the operator hands out credits
  assert.equal((await grant({})).status, 200);
  assert.equal((await accountOf(base, buyer.key)).purchasedBalance, 100);

  const texts = sampleTexts(8);
  const queued = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'x-account-key': buyer.key },
    body: JSON.stringify({ texts, unlisted: true, name: 'private work' }),
  });
  assert.equal(queued.status, 201);
  const job = await queued.json();
  assert.equal(job.cost, 20); // 8 texts x 2 nodes, plus the 25% fee
  assert.equal(job.unlisted, true);
  let state = await stateOf(base);
  assert.deepEqual(state.treasury, { fees: 4, granted: 100 });
  assert.equal(state.jobs.length, 0, 'an unlisted job must not be on the public board');
  assert.equal((await fetch(`${base}/api/jobs/${job.id}`, { headers: outsider })).status, 404);
  assert.equal((await fetch(`${base}/api/jobs/${job.id}`, { headers: { 'x-account-key': buyer.key } })).status, 200);

  addNode('honest');
  addNode('honest');
  await waitFor(async () => (await fetch(`${base}/api/jobs/${job.id}`, { headers: { 'x-account-key': buyer.key } }).then((r) => r.json())).status === 'complete', 'the unlisted job to finish');
  assert.equal((await fetch(`${base}/api/jobs/${job.id}/download`, { headers: outsider })).status, 404);
  const mine = await fetch(`${base}/api/jobs/${job.id}/download`, { headers: { 'x-account-key': buyer.key } });
  assert.equal(mine.status, 200);
  assert.equal((await mine.text()).trim().split('\n').length, 8);
  const after = await accountOf(base, buyer.key);
  assert.equal(after.balance, 80);
  assert.equal(after.purchasedBalance, 80);
  const listed = await fetch(`${base}/api/accounts/me/jobs`, { headers: { 'x-account-key': buyer.key } }).then((r) => r.json());
  assert.deepEqual(listed.map((j) => j.name), ['private work']);
});

test('earned credits cannot buy an unlisted job, and language jobs cost more', async (t) => {
  const { base, addNode } = await start(t, { privatePool: true, fee: 0.1 });
  const donor = await newAccount(base, 'Donor');
  addNode('honest', donor.key, LLM);
  addNode('honest', undefined, LLM);
  addNode('honest', undefined, LLM);
  await runJob(base, sampleTexts(64)); // a free operator job: the donor earns 64
  const headers = { 'x-account-key': donor.key };
  const earned = (await accountOf(base, donor.key)).balance;
  assert.ok(earned >= 32);

  const unlisted = await fetch(`${base}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ texts: ['hi'], unlisted: true }) });
  assert.equal(unlisted.status, 402);

  const language = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ kind: 'generate', instruction: INSTRUCTION, texts: sampleTexts(2), public: true }),
  });
  assert.equal(language.status, 201);
  assert.equal((await language.json()).cost, 22); // 2 texts x (6 + 2 x 2) credits, plus the 10% fee
  const missing = await fetch(`${base}/api/jobs`, { method: 'POST', headers, body: JSON.stringify({ kind: 'generate', texts: ['hi'], public: true }) });
  assert.equal(missing.status, 400); // no instruction
});

// ---- several models ----

const nodesHolding = (base, model) => async () =>
  (await fetch(`${base}/api/config`).then((r) => r.json())).models.find((m) => m.id === model).nodes;

test('a job for a model only goes to nodes that hold it, and a bigger model pays more', async (t) => {
  const { base, addNode } = await start(t);
  const accounts = await Promise.all(['A', 'B', 'C'].map((name) => newAccount(base, name)));
  for (const account of accounts) addNode('honest', account.key, BIG);
  const smallOnly = [addNode('honest', undefined, LLM), addNode('honest', undefined, LLM), addNode('honest', undefined, LLM)];
  await waitFor(async () => (await nodesHolding(base, 'small')()) === 3, 'the small nodes to join');

  const texts = sampleTexts(8);
  const job = await queueLanguageJob(base, texts, undefined, 'big');
  assert.equal(job.model, 'big');
  await waitFor(jobIsComplete(base, job.id), 'the big-model job to finish');
  await assertOutputsCorrect(base, job.id, texts);

  const state = await stateOf(base);
  for (const node of smallOnly) assert.equal(state.workers.find((w) => w.id === node.id).done, 0, 'a node without the model did its work');
  const earned = (await Promise.all(accounts.map((account) => accountOf(base, account.key)))).reduce((sum, a) => sum + a.earned, 0);
  assert.equal(earned, 8 * (12 + 2 * 4)); // the big model's rates, not the small one's

  // A node that holds only a language model is never sent embedding work.
  const embedding = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ texts: sampleTexts(8) }) }).then((r) => r.json());
  await waitFor(jobIsComplete(base, embedding.id), 'the embedding job to finish');
  const after = await stateOf(base);
  const bigNodes = after.workers.filter((w) => w.kinds.includes('big'));
  assert.equal(bigNodes.reduce((sum, w) => sum + w.done, 0), state.workers.filter((w) => w.kinds.includes('big')).reduce((sum, w) => sum + w.done, 0));
});

test('a job that asks for the best model gets the largest one enough nodes can serve', async (t) => {
  const { base, addNode } = await start(t, { privatePool: true, fee: 0.1 });
  for (let i = 0; i < 3; i++) addNode('honest', undefined, LLM);
  await waitFor(async () => (await nodesHolding(base, 'small')()) === 3, 'the small nodes to join');
  assert.equal((await queueLanguageJob(base, sampleTexts(2))).model, 'small');

  // Two nodes with the big model are not enough to write and double-check...
  addNode('honest', undefined, BIG);
  addNode('honest', undefined, BIG);
  await waitFor(async () => (await nodesHolding(base, 'big')()) === 2, 'two big nodes to join');
  assert.equal((await queueLanguageJob(base, sampleTexts(2))).model, 'small');

  // ...but a third is, and so is a single trusted one.
  addNode('honest', undefined, BIG);
  await waitFor(async () => (await nodesHolding(base, 'big')()) === 3, 'a third big node to join');
  const job = await queueLanguageJob(base, sampleTexts(2));
  assert.equal(job.model, 'big');

  const config = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.deepEqual(config.models.map((m) => [m.id, m.price]), [['big', 22], ['small', 11]]); // per text, with the 10% fee
  assert.equal(config.llm.id, 'small'); // what a browser tab is offered

  const unknown = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    body: JSON.stringify({ kind: 'generate', instruction: INSTRUCTION, texts: ['hi'], model: 'nope' }),
  });
  assert.equal(unknown.status, 400);
});

test('a checker that approves drafts without running the model is caught by honest ones', async (t) => {
  const { base, addNode } = await start(t);
  const lazy = addNode('lazy', undefined, LLM);
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (let i = 0; i < 3; i++) addNode('honest', undefined, LLM);
  const texts = sampleTexts(24);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  await assertOutputsCorrect(base, job.id, texts);
  // Its made-up scores are within the limits, since most tokens score near
  // perfect anyway. What gives it away is not knowing the runner-up tokens.
  const seen = (await stateOf(base)).workers.find((w) => w.id === lazy.id);
  assert.ok(seen.strikes >= 1, 'the lazy checker should have been struck');
});

test('a draft just outside the limit is written again without blaming its writer', async (t) => {
  const { base, addNode } = await start(t);
  const rounding = addNode('rounding', undefined, LLM);
  await new Promise((resolve) => setTimeout(resolve, 50)); // let it park first so it gets a draft to write
  for (let i = 0; i < 3; i++) addNode('honest', undefined, LLM);
  const texts = sampleTexts(8);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  // Its drafts were not accepted: the published answers are the model's own.
  await assertOutputsCorrect(base, job.id, texts);
  const state = await stateOf(base);
  const seen = state.workers.find((w) => w.id === rounding.id);
  assert.ok(rounding.tasks > 0, 'the node should have been given work');
  assert.equal(seen.strikes, 0, 'honest rounding must not earn a strike');
  assert.equal(seen.state !== 'banned', true);
});

test('a running coordinator points to the source of the version it runs', async (t) => {
  const { base } = await start(t, { sourceUrl: 'https://example.org/my-fork' });
  const response = await fetch(`${base}/source`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://example.org/my-fork');
  assert.equal((await fetch(`${base}/api/config`).then((r) => r.json())).source, 'https://example.org/my-fork');
});

test('a public swarm has no fee, sells no credits and keeps no job unlisted', async (t) => {
  const { base, addNode } = await start(t, { fee: 0.5 }); // a fee setting is ignored outside a private pool
  const donor = await newAccount(base, 'Donor');
  addNode('honest', donor.key);
  addNode('honest');
  await runJob(base, sampleTexts(16));
  const config = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.equal(config.privatePool, false);
  assert.equal(config.fee, 0);
  assert.equal(config.price.embed, 2); // exactly what the two nodes are paid

  const grant = await fetch(`${base}/api/accounts/grant`, { method: 'POST', body: JSON.stringify({ account: donor.id, credits: 10 }) });
  assert.equal(grant.status, 403);
  const unlisted = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: { 'x-account-key': donor.key },
    body: JSON.stringify({ texts: ['hi'], unlisted: true }),
  });
  assert.equal(unlisted.status, 400);
  const paid = await runJob(base, sampleTexts(4), donor.key);
  assert.equal(paid.cost, 8);
});

test('prices are whole numbers of credits with no rounding surprises', async (t) => {
  const catalogue = [{ id: 'huge', name: 'Huge', runtime: 'native', size: 32, source: { repo: 'test/huge', file: 'huge.gguf', sha256: 'none' }, credits: { write: 44, check: 15 } }];
  const { base } = await start(t, { privatePool: true, fee: 0.1, catalogue });
  const config = await fetch(`${base}/api/config`).then((r) => r.json());
  // 74 credits to the nodes per text, plus 10%. This used to come out as 81.41.
  assert.equal(config.models[0].price, 81.4);
});

test('the front page, the lending page and old links to it are all served', async (t) => {
  const { base } = await start(t);
  const front = await fetch(`${base}/`);
  assert.equal(front.status, 200);
  assert.match(front.headers.get('content-type'), /text\/html/);
  assert.match(await front.text(), /id="record"/, 'the front page carries the public record');

  const lending = await fetch(`${base}/donate`);
  assert.equal(lending.status, 200);
  assert.match(await lending.text(), /id="toggle"/, 'the lending page keeps its start button');

  // The lending page used to be the front page, and the README's links carry its switches.
  const old = await fetch(`${base}/?trusted=1&llm=1`, { redirect: 'manual' });
  assert.equal(old.status, 302);
  assert.equal(old.headers.get('location'), '/donate?trusted=1&llm=1');
  const plain = await fetch(`${base}/?utm=x`, { redirect: 'manual' });
  assert.equal(plain.status, 200, 'other query strings stay on the front page');
});

test('a dead link gets a page, an unknown API path gets JSON, and fonts are served as fonts', async (t) => {
  const { base } = await start(t);
  const missing = await fetch(`${base}/no/such/page`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type'), /text\/html/);
  assert.match(await missing.text(), /nothing at this address/i);

  const outside = await fetch(`${base}/..%2Fcoordinator.mjs`);
  assert.equal(outside.status, 404, 'nothing outside the public folder is served');
  assert.doesNotMatch(await outside.text(), /createCoordinator/);

  const api = await fetch(`${base}/api/no-such-thing`);
  assert.equal(api.status, 404);
  assert.deepEqual(await api.json(), { error: 'not found' });

  const font = await fetch(`${base}/fonts/newsreader.woff2`);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get('content-type'), 'font/woff2');
  assert.equal(Buffer.from(await font.arrayBuffer()).subarray(0, 4).toString('latin1'), 'wOF2');
});

test('a writer that picks near-ties far more often than honest machines is rewritten and soft-struck', async (t) => {
  const { base, addNode } = await start(t);
  const steer = addNode('steer', undefined, LLM);
  await new Promise((resolve) => setTimeout(resolve, 50)); // let it park first so it gets a draft to write
  for (let i = 0; i < 3; i++) addNode('honest', undefined, LLM);
  const texts = sampleTexts(16);
  const job = await queueLanguageJob(base, texts);
  await waitFor(jobIsComplete(base, job.id), 'the language job to finish');
  // Every token it swapped was within the margin limit, but none of its
  // drafts was accepted: the published answers are the model's own.
  await assertOutputsCorrect(base, job.id, texts);
  const seen = (await stateOf(base)).workers.find((w) => w.id === steer.id);
  assert.ok(steer.tasks > 0, 'the node should have been given work');
  assert.ok(seen.softStrikes > 0 || seen.strikes > 0, 'steering should cost the writer something');
});

test('a writer whose average margin stays high is flagged for re-checking, and an honest one is not', () => {
  const swarm = new Swarm();
  const cheap = swarm.addWorker({ label: 'cheap copy' });
  const honest = swarm.addWorker({ label: 'honest' });
  // Measured: honest drafts re-scored on another machine average about 0.01.
  for (let i = 0; i < 10; i++) {
    swarm.recordMargins(cheap, { margins: Float32Array.from({ length: 60 }, () => 0.3) });
    swarm.recordMargins(honest, { margins: Float32Array.from({ length: 60 }, (_, k) => (k === 0 ? 0.3 : 0)) });
  }
  assert.match(cheap.flagged ?? '', /average margin/);
  assert.equal(honest.flagged, null);
  // Too few tokens to judge: no flag yet, however high.
  const early = swarm.addWorker({ label: 'early' });
  swarm.recordMargins(early, { margins: Float32Array.from({ length: 60 }, () => 2) });
  assert.equal(early.flagged, null);
});

test('soft strikes fade with good work and only become a strike when they pile up', () => {
  const swarm = new Swarm();
  const worker = swarm.addWorker({ label: 'sometimes off' });
  swarm.softStrike(worker, 'wrote a draft outside the honest limit');
  swarm.softStrike(worker, 'wrote a draft outside the honest limit');
  assert.equal(worker.strikes, 0);
  worker.softStrikes -= 1; // what accepted drafts do, a quarter at a time
  swarm.softStrike(worker, 'wrote a draft outside the honest limit');
  assert.equal(worker.strikes, 0, 'faded slips are forgiven');
  swarm.softStrike(worker, 'wrote a draft outside the honest limit');
  assert.equal(worker.strikes, 1, 'three at once become a real strike');
  assert.equal(worker.softStrikes, 0);
});
