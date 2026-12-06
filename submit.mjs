#!/usr/bin/env node
// Submit a file of texts (one per line) to the swarm and save the embeddings.
//
//   node submit.mjs texts.txt --out embeddings.jsonl

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};
const input = args.find((arg, index) => !arg.startsWith('--') && !(args[index - 1] ?? '').startsWith('--'));

if (!input || args.includes('--help')) {
  console.log(`Usage: node submit.mjs <texts.txt> [--out embeddings.jsonl] [--url http://localhost:8787] [--name "job name"]

Reads one text per line, sends them to the coordinator, waits until every task
is verified, and writes one JSON object per line: {"text": ..., "embedding": [...]}.
Set SWARM_API_KEY if the coordinator requires a key.`);
  process.exit(input ? 0 : 1);
}

const base = flag('url', 'http://localhost:8787').replace(/\/$/, '');
const out = flag('out', `${path.basename(input, path.extname(input))}.embeddings.jsonl`);
const headers = process.env.SWARM_API_KEY ? { authorization: `Bearer ${process.env.SWARM_API_KEY}` } : {};

async function api(pathname, init = {}) {
  const response = await fetch(base + pathname, { ...init, headers: { ...headers, ...init.headers } });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(`${pathname}: HTTP ${response.status} ${detail.error ?? ''}`.trim());
  }
  return response;
}

const texts = (await readFile(input, 'utf8')).split('\n').map((line) => line.trim()).filter(Boolean);
if (texts.length === 0) throw new Error(`${input} has no non-empty lines`);

const job = await api('/api/jobs', {
  method: 'POST',
  body: JSON.stringify({ texts, name: flag('name', path.basename(input)) }),
}).then((r) => r.json());
console.log(`job ${job.id}: ${job.texts} texts in ${job.tasks} tasks`);

let status = job;
let warned = false;
while (status.status === 'running') {
  await new Promise((resolve) => setTimeout(resolve, 500));
  status = await api(`/api/jobs/${job.id}`).then((r) => r.json());
  process.stdout.write(`\r  verified ${status.verified}/${status.tasks} tasks`);
  if (!warned && status.verified === 0 && Date.now() - job.createdAt > 15_000) {
    warned = true;
    console.log('\n  nothing verified yet: are at least two nodes online? Open the donate page in two tabs.');
  }
}
console.log('');
if (status.status !== 'complete') throw new Error(`job ${status.status}: ${status.failed} tasks never reached agreement`);

const result = await api(`/api/jobs/${job.id}/result`);
const dim = Number(result.headers.get('x-embedding-dim'));
const data = new Float32Array(await result.arrayBuffer());
const lines = texts.map((text, index) =>
  JSON.stringify({ text, embedding: Array.from(data.subarray(index * dim, (index + 1) * dim), (x) => Number(x.toFixed(6))) }),
);
await writeFile(out, lines.join('\n') + '\n');
const seconds = ((status.completedAt - status.createdAt) / 1000).toFixed(1);
console.log(`wrote ${lines.length} embeddings of ${dim} dimensions to ${out} (${seconds} s)`);
