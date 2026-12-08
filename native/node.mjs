#!/usr/bin/env node
// The native donor app. Run it instead of a browser tab to lend a GPU to a
// swarm for large language models:
//
//   npx gpu-swarm-node --url https://swarm.example
//
// It picks the largest model the swarm offers that fits this machine,
// downloads it once, then writes and checks answers for other people's jobs
// and earns credits for it.

import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createEngine, loadRuntime } from './engine.mjs';
import { useGpuOrRestartOnCpu } from './gpu-check.mjs';
import { HOME, chooseModel, fetchModel, usableMemoryGb } from './models.mjs';
import { BANNED, UNKNOWN_NODE, openNodeSocket } from '../public/node-socket.js';

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

if (has('help')) {
  console.log(`Usage: gpu-swarm-node [options]

  --url <address>      the swarm's coordinator (default http://localhost:8787)
  --model <id>         run this model instead of the largest that fits
  --share <0-1>        fraction of the time to work; 0.5 rests as long as it works (default 1)
  --keep-on-battery    keep working on battery power (default: pause until plugged in)
  --cpu                do not use the GPU
  --skip-gpu-check     do not try the GPU in a separate process first
  --trusted            join as a trusted node. Only works on the coordinator's
                       machine, or with SWARM_API_KEY set to the operator key
  --list               show the swarm's models and which fit here, then exit
  --poll               ask for work by long-polling, even if the swarm offers a WebSocket

Model files and your account key are kept in ${HOME}.`);
  process.exit(0);
}

const base = flag('url', 'http://localhost:8787').replace(/\/$/, '');
const share = Math.min(1, Math.max(0.05, Number(flag('share', 1)) || 1));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => console.log(`[${new Date().toLocaleTimeString()}] ${text}`);

async function api(pathname, init = {}) {
  const response = await fetch(base + pathname, init);
  return response;
}

// ---- account: a key the coordinator made, kept on this machine --------------

async function account() {
  const file = path.join(HOME, 'accounts.json');
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (saved[base]) {
    const known = await api('/api/accounts/me', { headers: { 'x-account-key': saved[base] } });
    if (known.ok) return { key: saved[base], ...(await known.json()) };
  }
  const made = await api('/api/accounts', { method: 'POST', body: JSON.stringify({ name: os.hostname().replace(/\.local$/, '') }) });
  if (!made.ok) throw new Error(`could not create an account (HTTP ${made.status})`);
  const fresh = await made.json();
  mkdirSync(HOME, { recursive: true });
  writeFileSync(file, JSON.stringify({ ...saved, [base]: fresh.key }, null, 2), { mode: 0o600 });
  return fresh;
}

// ---- being a good guest on the donor's machine -----------------------------

function onBattery() {
  if (process.platform !== 'darwin') return false; // only macOS is checked so far
  try {
    return execFileSync('pmset', ['-g', 'batt'], { encoding: 'utf8' }).includes('Battery Power');
  } catch {
    return false;
  }
}

async function waitForPower() {
  if (has('keep-on-battery') || !onBattery()) return;
  say('on battery power: paused until plugged in');
  while (onBattery()) await sleep(30_000);
  say('plugged in: back to work');
}

// ---- main ------------------------------------------------------------------

const config = await api('/api/config').then((r) => r.json());
const llama = await loadRuntime(has('cpu') ? 'cpu' : 'auto');
const usable = await usableMemoryGb(llama);

if (has('list')) {
  console.log(`This machine: ${llama.gpu || 'no GPU'}, about ${usable.toFixed(1)} GB usable for a model.`);
  for (const model of config.models.filter((m) => m.runtime === 'native')) {
    const fits = model.memoryGb <= usable ? 'fits' : 'too big';
    console.log(`  ${model.id.padEnd(12)} ${String(model.size).padStart(3)}B  needs ${model.memoryGb} GB (${fits}), ${model.downloadGb} GB download, earns ${model.credits.write} per answer written and ${model.credits.check} per answer checked`);
  }
  process.exit(0);
}

const model = chooseModel(config.models, usable, flag('model', 'auto'));
say(`this machine: ${llama.gpu || 'no GPU'}, about ${usable.toFixed(1)} GB usable. Running ${model.name}.`);
const modelPath = await fetchModel(model, say);
if (llama.gpu) useGpuOrRestartOnCpu(modelPath, say);
say('loading the model');
const engine = await createEngine({ llama, modelPath, promptTemplate: model.promptTemplate });
const me = await account();
say(`account ${me.id}, ${me.balance} credits`);

const trusted = has('trusted');
async function join() {
  const response = await api('/api/nodes', {
    method: 'POST',
    headers: trusted && process.env.SWARM_API_KEY ? { authorization: `Bearer ${process.env.SWARM_API_KEY}` } : {},
    body: JSON.stringify({
      label: trusted ? 'trusted native node' : 'native node',
      device: `${llama.gpu || 'cpu'} ${os.cpus()[0]?.model ?? ''}`.trim(),
      account: me.key,
      trusted,
      kinds: [model.id],
    }),
  });
  if (trusted && (response.status === 401 || response.status === 403)) {
    throw new Error('a trusted node can only be started on the coordinator machine, or with the operator key in SWARM_API_KEY');
  }
  if (!response.ok) throw new Error(`could not join the swarm (HTTP ${response.status})`);
  const joined = await response.json();
  return {
    nodeId: joined.nodeId,
    token: joined.token,
    headers: { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId, 'x-node-kinds': model.id },
  };
}

let node = await join();
say(`joined ${base}. Waiting for work. Press Ctrl+C to stop.`);

let stopping = false;
let busy = false; // in the middle of a task, as opposed to waiting for one
let waiting = null; // lets Ctrl+C cut short the wait for work
let session = null; // the WebSocket, while one is open
process.on('SIGINT', () => {
  if (stopping) process.exit(1);
  stopping = true;
  if (busy) say('stopping after the current task');
  else {
    waiting?.abort();
    session?.close();
  }
});

let done = 0;
// Does one task and says how it went. Returns how long it took, in seconds.
async function work(task, send, onText) {
  const started = Date.now();
  busy = true;
  try {
    const result = task.kind === 'generate' ? await engine.write(task, task.stream ? onText : undefined) : await engine.score(task);
    await send(result, Date.now() - started);
  } finally {
    busy = false;
  }
  const seconds = (Date.now() - started) / 1000;
  done += 1;
  const balance = done % 5 === 1 ? await api('/api/accounts/me', { headers: { 'x-account-key': me.key } }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null;
  say(`${task.kind === 'generate' ? 'wrote' : 'checked'} ${task.texts.length} answers in ${seconds.toFixed(1)} s${balance ? ` · ${balance.balance} credits` : ''}`);
  return seconds;
}

// Rest in proportion to the work just done, if asked to share the machine.
const rest = (seconds) => (share < 1 ? sleep((seconds * 1000 * (1 - share)) / share) : null);

// One WebSocket session: tasks arrive as they appear, with no polling.
// Returns 'unavailable' if the socket cannot be opened at all, 'banned', or
// 'closed' when it ends for any other reason.
let socketWorked = false;
async function socketSession() {
  const url = new URL(config.socket, `${base}/`);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    session = await openNodeSocket(url.href, { nodeId: node.nodeId, token: node.token, kinds: [model.id] });
  } catch (error) {
    if (error.code === BANNED) return 'banned';
    if (error.code === UNKNOWN_NODE) {
      node = await join(); // the coordinator restarted and forgot us
      return 'closed';
    }
    return socketWorked ? 'closed' : 'unavailable';
  }
  socketWorked = true;
  backoff = 1000;
  if (stopping) session.close();
  for (;;) {
    const task = await session.next();
    if (!task) break;
    // Stop taking work on battery: hanging up hands the task straight back.
    if (!has('keep-on-battery') && onBattery()) {
      session.close();
      break;
    }
    const seconds = await work(
      task,
      (result, ms) => session.send(task, result, ms),
      (text) => session?.partial(task, text),
    );
    if (stopping) session.close();
    else await rest(seconds);
  }
  const { code } = await session.closed;
  session = null;
  if (code === BANNED) return 'banned';
  if (code === UNKNOWN_NODE && !stopping) node = await join();
  return 'closed';
}

let useSocket = Boolean(config.socket) && !has('poll');
let backoff = 1000;
while (!stopping) {
  await waitForPower();
  try {
    if (useSocket) {
      const outcome = await socketSession();
      if (outcome === 'banned') {
        say('this node was removed from the swarm after results that did not match other nodes');
        break;
      }
      if (outcome === 'unavailable') {
        say('the WebSocket could not be opened; asking for work by polling instead');
        useSocket = false;
      } else if (!stopping) {
        say(`connection to the coordinator closed. Reconnecting in ${backoff / 1000} s.`);
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
      continue;
    }
    waiting = new AbortController();
    const poll = await api('/api/nodes/poll', { method: 'POST', headers: node.headers, signal: waiting.signal });
    if (poll.status === 403) {
      say('this node was removed from the swarm after results that did not match other nodes');
      break;
    }
    if (poll.status === 401) {
      node = await join(); // the coordinator restarted and forgot us
      continue;
    }
    if (poll.status === 204) continue;
    if (!poll.ok) throw new Error(`coordinator answered HTTP ${poll.status}`);
    const task = await poll.json();
    const seconds = await work(task, (result, ms) =>
      api(`/api/tasks/${task.taskId}/result`, {
        method: 'POST',
        headers: { ...node.headers, 'content-type': 'application/json', 'x-compute-ms': String(ms) },
        body: JSON.stringify(result),
      }),
    );
    backoff = 1000;
    await rest(seconds);
  } catch (error) {
    busy = false;
    if (stopping) break;
    say(`lost contact with the coordinator (${error.message}). Retrying in ${backoff / 1000} s.`);
    await sleep(backoff);
    backoff = Math.min(backoff * 2, 30_000);
  }
}
say('stopped');
await engine.dispose();
process.exit(0);
