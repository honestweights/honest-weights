// Nodes on WebSockets, end to end: the Node coordinator's own WebSocket
// server, lib/protocol.mjs behind it, and the client in public/node-socket.js
// that the lending page and the native app use. Node 22 and later have a
// global WebSocket, so this needs no dependencies. Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoordinator } from '../coordinator.mjs';
import { cosine } from '../lib/swarm.mjs';
import { DIM, fakeEmbed, fakeOutput, simulatedWork, socketNode } from '../scripts/simulated-node.mjs';
import { BANNED, UNKNOWN_NODE, openNodeSocket } from '../public/node-socket.js';

const CATALOGUE = [{ id: 'small', name: 'Small', runtime: 'browser', size: 1, source: { repo: 'test/small', dtype: 'q4' }, credits: { write: 6, check: 2 } }];

async function start(t, options = {}) {
  const coordinator = createCoordinator({ pollMs: 150, chunkSize: 8, apiKey: '', catalogue: CATALOGUE, ...options });
  await new Promise((resolve) => coordinator.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${coordinator.server.address().port}`;
  const nodes = [];
  t.after(async () => {
    for (const node of nodes) node.stop?.();
    await coordinator.close();
    await Promise.allSettled(nodes.map((node) => node.done));
  });
  const addNode = (kind, extra) => {
    const node = socketNode(base, kind, extra);
    nodes.push(node);
    return node;
  };
  return { coordinator, base, addNode, nodes };
}

async function runJob(base, body) {
  const response = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify(body) });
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

async function assertEmbeddings(base, jobId, texts) {
  const data = new Float32Array(await fetch(`${base}/api/jobs/${jobId}/result`).then((r) => r.arrayBuffer()));
  assert.equal(data.length, texts.length * DIM);
  texts.forEach((text, i) => assert.ok(cosine(data.subarray(i * DIM, (i + 1) * DIM), fakeEmbed(text)) > 0.999, `text ${i} is wrong`));
}

const texts = (n) => Array.from({ length: n }, (_, i) => `socket sentence ${i}`);
const joinNode = (base, body = {}) => fetch(`${base}/api/nodes`, { method: 'POST', body: JSON.stringify({ label: 'test', ...body }) }).then((r) => r.json());
const socketAddress = (base) => `${base.replace(/^http/, 'ws')}/api/nodes/socket`;

test('the coordinator offers a WebSocket, and two nodes on it complete a checked job', async (t) => {
  const { base, addNode, nodes } = await start(t);
  const config = await fetch(`${base}/api/config`).then((r) => r.json());
  assert.equal(config.socket, 'api/nodes/socket');
  addNode('honest');
  addNode('honest');
  const sample = texts(50);
  const status = await runJob(base, { texts: sample });
  assert.equal(status.status, 'complete');
  assert.equal(status.verified, 7);
  await assertEmbeddings(base, status.id, sample);
  // Both nodes did work, and none of it came by polling.
  assert.ok(nodes.every((node) => node.tasks > 0));
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.equal(state.totals.strikes, 0);
  assert.equal(state.totals.nodesOnline, 2);
});

test('a node on a WebSocket and a node that polls check each other', async (t) => {
  const { base, addNode } = await start(t);
  addNode('honest');
  // A polling node, as the lending page falls back to.
  const joined = await joinNode(base);
  const headers = { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId };
  let polled = 0;
  let stopped = false;
  t.after(() => (stopped = true));
  const poller = (async () => {
    while (!stopped) {
      const poll = await fetch(`${base}/api/nodes/poll`, { method: 'POST', headers }).catch(() => null);
      if (!poll || poll.status !== 200) continue;
      const task = await poll.json();
      polled += 1;
      await fetch(`${base}/api/tasks/${task.taskId}/result`, { method: 'POST', headers, body: Buffer.from(simulatedWork(task, 'honest').buffer) });
    }
  })();
  const sample = texts(24);
  const status = await runJob(base, { texts: sample });
  assert.equal(status.status, 'complete');
  assert.ok(polled > 0, 'the polling node took part');
  await assertEmbeddings(base, status.id, sample);
  stopped = true;
  await Promise.race([poller, new Promise((resolve) => setTimeout(resolve, 500))]);
});

test('over WebSockets one node writes, two others check, and the answer counts', async (t) => {
  const { base, addNode } = await start(t);
  for (let i = 0; i < 3; i++) addNode('honest', { kinds: ['small'] });
  const sample = texts(8);
  const status = await runJob(base, { kind: 'generate', model: 'small', instruction: 'Summarise', texts: sample });
  assert.equal(status.status, 'complete');
  const outputs = await fetch(`${base}/api/jobs/${status.id}/result`).then((r) => r.json());
  assert.deepEqual(outputs, sample.map((text) => fakeOutput('Summarise', text)));
});

test('a cheating node on a WebSocket is banned and its socket closed', async (t) => {
  const { base, addNode, coordinator } = await start(t);
  addNode('honest');
  addNode('honest');
  const cheat = addNode('cheat');
  const status = await runJob(base, { texts: texts(80) });
  assert.equal(status.status, 'complete');
  // Its socket is closed with the "banned" code once the swarm catches it.
  const code = await Promise.race([cheat.done, new Promise((resolve) => setTimeout(() => resolve('still open'), 3000))]);
  assert.ok(cheat.tasks > 0);
  assert.equal(coordinator.swarm.workers.get(cheat.id).banned, true);
  assert.equal(code, BANNED);
});

test('a node that hangs up mid-task hands its task straight back', async (t) => {
  // A lease of a minute: the task can only move on this fast if hanging up frees it.
  const { base, addNode, coordinator } = await start(t, { leaseMs: 60_000 });
  const vanishing = addNode('vanish');
  await new Promise((resolve) => setTimeout(resolve, 100));
  const started = Date.now();
  const job = fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ texts: texts(8) }) }).then((r) => r.json());
  await vanishing.done;
  assert.equal(vanishing.tasks, 1);
  addNode('honest');
  addNode('honest');
  const { id } = await job;
  for (;;) {
    const status = await fetch(`${base}/api/jobs/${id}`).then((r) => r.json());
    if (status.status === 'complete') break;
    assert.ok(Date.now() - started < 5000, 'the task waited for its lease to run out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(coordinator.swarm.workers.get(vanishing.id).strikes, 0);
});

test('a socket from a node the coordinator does not know is closed so it can join again', async (t) => {
  const { base } = await start(t);
  await assert.rejects(openNodeSocket(socketAddress(base), { nodeId: 'nobody', token: 'wrong', kinds: ['embed'] }), (error) => error.code === UNKNOWN_NODE);
  const joined = await joinNode(base);
  await assert.rejects(openNodeSocket(socketAddress(base), { nodeId: joined.nodeId, token: 'wrong', kinds: ['embed'] }), (error) => error.code === UNKNOWN_NODE);
  const session = await openNodeSocket(socketAddress(base), { nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] });
  session.close();
  assert.equal((await session.closed).code, 1000);
});

test('a second socket for the same node replaces the first', async (t) => {
  const { base } = await start(t);
  const joined = await joinNode(base);
  const first = await openNodeSocket(socketAddress(base), { nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] });
  const second = await openNodeSocket(socketAddress(base), { nodeId: joined.nodeId, token: joined.token, kinds: ['embed'] });
  assert.equal((await first.closed).code, 4000);
  second.close();
});

test('results bigger than 64 KB cross the WebSocket intact', async (t) => {
  // 600 texts a task: each result is 600 x 32 floats, 76,800 bytes, which
  // takes the longest of the WebSocket length encodings.
  const { base, addNode } = await start(t, { chunkSize: 600 });
  addNode('honest');
  addNode('honest');
  const sample = texts(1200);
  const status = await runJob(base, { texts: sample });
  assert.equal(status.status, 'complete');
  await assertEmbeddings(base, status.id, sample);
});
