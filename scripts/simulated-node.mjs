// Simulated nodes, standing in for browsers and native apps in the tests and
// in scripts/worker-smoke.mjs. Their "models" are deterministic stand-ins, so
// honest nodes agree with each other the way real ones do, and the dishonest
// kinds misbehave in known ways.

import { openNodeSocket } from '../public/node-socket.js';

export const DIM = 32;

// A deterministic stand-in for a real embedding model.
export function fakeEmbed(text) {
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

// A stand-in for a language model. What it "writes" for a text is fixed, the
// way greedy decoding is, and scoring a draft tells whether each token is the
// one the model would have written.
export const hashOf = (text) => {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
};
export const fakeWrite = (instruction, text) => {
  const hash = hashOf(`${instruction}|${text}`);
  return [hash % 1000, (hash >>> 5) % 1000, (hash >>> 11) % 1000, 2];
};
export const fakeDecode = (ids) => ids.join('-');
export const fakeOutput = (instruction, text) => fakeDecode(fakeWrite(instruction, text));

export function fakeLanguageWork(task, kind) {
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


// What a simulated node sends back for a task: vectors for an embedding task
// (a Float32Array), or an object for language work. kind: 'honest' adds float
// noise like a different GPU would, 'cheat' returns random vectors, 'collude'
// returns the same wrong answer as every other colluding node.
export function simulatedWork(task, kind) {
  if (task.kind !== 'embed') return fakeLanguageWork(task, kind);
  const data = new Float32Array(task.texts.length * DIM);
  task.texts.forEach((text, index) => {
    const vector = fakeEmbed(kind === 'collude' ? `wrong ${text}` : text);
    for (let i = 0; i < DIM; i++) {
      data[index * DIM + i] = kind === 'cheat' ? Math.random() * 2 - 1 : vector[i] + (Math.random() - 0.5) * 1e-4;
    }
  });
  return data;
}

// A simulated node that joins over HTTP and then takes its work over a
// WebSocket, as the lending page and the native app do when the coordinator
// offers one. Returns { done, tasks, closed, stop() }; `done` settles when the
// socket closes, with the close code.
// With `operatorKey` it joins as a trusted node.
export function socketNode(base, kind, { accountKey, kinds = ['embed'], label, onTask, operatorKey } = {}) {
  const node = { kind, tasks: 0, id: null, session: null, stopped: false };
  node.stop = () => {
    node.stopped = true;
    node.session?.close();
  };
  node.done = (async () => {
    const config = await fetch(`${base}/api/config`).then((r) => r.json());
    const joined = await fetch(`${base}/api/nodes`, {
      method: 'POST',
      headers: operatorKey ? { authorization: `Bearer ${operatorKey}` } : {},
      body: JSON.stringify({ label: label ?? `sim ${kind}`, device: 'simulated', account: accountKey, kinds, trusted: Boolean(operatorKey) }),
    }).then((r) => r.json());
    node.id = joined.nodeId;
    const url = new URL(config.socket, `${base}/`);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    node.session = await openNodeSocket(url.href, { nodeId: joined.nodeId, token: joined.token, kinds });
    if (node.stopped) node.session.close();
    for (;;) {
      const task = await node.session.next();
      if (!task) break;
      node.tasks += 1;
      onTask?.(task);
      if (kind === 'vanish') {
        node.session.close();
        break;
      }
      node.session.send(task, simulatedWork(task, kind), 1);
    }
    return (await node.session.closed).code;
  })();
  return node;
}
