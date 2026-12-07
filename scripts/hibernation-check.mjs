#!/usr/bin/env node
// Checks that nodes on WebSockets survive the coordinator going to sleep, as a
// Durable Object does on Cloudflare after a few seconds with nothing open
// (wrangler dev never sleeps, so this needs the deployed Worker):
//
//   SWARM_API_KEY=... node scripts/hibernation-check.mjs --url https://… [--idle 90]
//
// A trusted node and a volunteer join, the swarm sits idle long enough to
// sleep, a ping is answered meanwhile, and then a queued job must still reach
// both of them and come back checked.

import { socketNode } from './simulated-node.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const base = flag('url', 'http://localhost:8787').replace(/\/$/, '');
const idleSeconds = Number(flag('idle', '90'));
const key = process.env.SWARM_API_KEY ?? '';
const check = (ok, message) => {
  console.log(`${ok ? '  ok  ' : 'FAILED: '}${message}`);
  if (!ok) process.exit(1);
};

// A bare socket answers a ping without saying hello.
const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/nodes/socket`);
const pong = await new Promise((resolve) => {
  ws.onopen = () => ws.send(JSON.stringify({ type: 'ping' }));
  ws.onmessage = ({ data }) => resolve(data);
  setTimeout(() => resolve(null), 5000);
});
ws.close();
check(pong === '{"type":"pong"}', 'a ping is answered with a pong');

const kinds = ['embed'];
const nodes = [
  socketNode(base, 'honest', { kinds, label: 'sleep check, trusted', operatorKey: key }),
  socketNode(base, 'honest', { kinds, label: 'sleep check, volunteer' }),
];
await new Promise((resolve) => setTimeout(resolve, 2000));
check(nodes.every((node) => node.session), 'two nodes connected');
console.log(`  ..  idle for ${idleSeconds} s so the coordinator can sleep`);
await new Promise((resolve) => setTimeout(resolve, idleSeconds * 1000));

const started = Date.now();
const queued = await fetch(`${base}/api/jobs`, {
  method: 'POST',
  headers: { authorization: `Bearer ${key}` },
  body: JSON.stringify({ name: 'sleep check', texts: Array.from({ length: 8 }, (_, i) => `sleep check sentence ${i}`) }),
}).then((r) => r.json());
let job;
for (;;) {
  job = await fetch(`${base}/api/jobs/${queued.id}`).then((r) => r.json());
  if (job.status !== 'running' || Date.now() - started > 30_000) break;
  await new Promise((resolve) => setTimeout(resolve, 250));
}
check(job.status === 'complete', `after the idle spell, a job reached the sleeping nodes and came back checked in ${((Date.now() - started) / 1000).toFixed(1)} s`);
check(nodes.every((node) => node.tasks > 0), `both nodes worked (${nodes.map((node) => node.tasks).join(' + ')} tasks)`);
for (const node of nodes) node.stop();
await Promise.allSettled(nodes.map((node) => node.done));
