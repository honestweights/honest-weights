#!/usr/bin/env node
// Runs simulated nodes against a coordinator over WebSockets and checks that a
// job comes back verified. Made for the Cloudflare Worker under `wrangler dev`,
// and works against any coordinator:
//
//   SWARM_API_KEY=... node scripts/worker-smoke.mjs --url http://localhost:8787
//
// Two honest nodes take an embedding job; with --language a third joins and
// they also write and check a language job. The job is queued with the
// operator key in SWARM_API_KEY. Against a coordinator with strict pairing
// (the deployed Worker), add --trusted. Exits non-zero if anything is wrong.

import { cosine } from '../lib/swarm.mjs';
import { DIM, fakeEmbed, fakeOutput, socketNode } from './simulated-node.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const base = flag('url', 'http://localhost:8787').replace(/\/$/, '');
const language = args.includes('--language');
const key = process.env.SWARM_API_KEY ?? '';
const say = (text) => console.log(text);

function check(ok, message) {
  if (!ok) {
    console.error(`FAILED: ${message}`);
    process.exit(1);
  }
  say(`  ok  ${message}`);
}

async function waitFor(jobId) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const job = await fetch(`${base}/api/jobs/${jobId}`).then((r) => r.json());
    if (job.status !== 'running') return job;
    if (Date.now() > deadline) throw new Error(`job ${jobId} did not finish: ${JSON.stringify(job)}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function queue(body) {
  const response = await fetch(`${base}/api/jobs`, {
    method: 'POST',
    headers: key ? { authorization: `Bearer ${key}` } : {},
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  check(response.status === 201, `job queued (HTTP ${response.status}${answer.error ? `: ${answer.error}` : ''})`);
  return answer;
}

const config = await fetch(`${base}/api/config`).then((r) => r.json());
check(typeof config.socket === 'string', `the coordinator offers a WebSocket at ${config.socket}`);
const kinds = language ? ['embed', config.llm.id] : ['embed'];
// With strict pairing on, nodes from one address never check each other, so
// --trusted makes every node but the last a trusted one (it needs the key).
const trusted = args.includes('--trusted');
const count = language ? 3 : 2;
const nodes = Array.from({ length: count }, (_, i) =>
  socketNode(base, 'honest', { kinds, label: `smoke node ${i + 1}`, operatorKey: trusted && i < count - 1 ? key : undefined }),
);
await new Promise((resolve) => setTimeout(resolve, 500));
const state = await fetch(`${base}/api/state`).then((r) => r.json());
check(state.totals.nodesOnline >= nodes.length, `${state.totals.nodesOnline} nodes online over WebSockets`);
const strikesBefore = state.totals.strikes; // the totals are kept across runs

const texts = Array.from({ length: 40 }, (_, i) => `smoke test sentence ${i}`);
const embedJob = await queue({ name: 'smoke test', texts });
const embedded = await waitFor(embedJob.id);
check(embedded.status === 'complete', `embedding job ${embedded.id} ${embedded.status}, ${embedded.verified} of ${embedded.tasks} tasks verified`);
const response = await fetch(`${base}/api/jobs/${embedJob.id}/result`);
check(Number(response.headers.get('x-embedding-dim')) === DIM, 'the result has the right width');
const data = new Float32Array(await response.arrayBuffer());
const worst = Math.min(...texts.map((text, i) => cosine(data.subarray(i * DIM, (i + 1) * DIM), fakeEmbed(text))));
check(worst > 0.999, `every embedding matches the model (worst cosine ${worst.toFixed(6)})`);

if (language) {
  const instruction = 'Say it back';
  const job = await queue({ name: 'smoke test, language', kind: 'generate', model: config.llm.id, instruction, texts: texts.slice(0, 8) });
  const done = await waitFor(job.id);
  check(done.status === 'complete', `language job ${done.id} ${done.status}: written once and checked by two other nodes`);
  const outputs = await fetch(`${base}/api/jobs/${job.id}/result`).then((r) => r.json());
  check(outputs.every((output, i) => output === fakeOutput(instruction, texts[i])), 'every written answer is the one the model would write');
}

const after = await fetch(`${base}/api/state`).then((r) => r.json());
check(after.totals.strikes === strikesBefore, 'no strikes against honest nodes');
for (const node of nodes) node.stop();
await Promise.allSettled(nodes.map((node) => node.done));
say(`passed: ${nodes.map((node) => node.tasks).join(' + ')} tasks done by ${nodes.length} nodes over WebSockets`);
