// The donate page: loads the model in a web worker, joins the swarm, then
// loops: take a task, do it, send the result back. Tasks arrive over a
// WebSocket when the coordinator offers one, and by long-polling otherwise.

import { currentAccount, ensureAccount, fetchAccount, forgetKey, renameAccount, saveKey, unlinkGitHub } from './account.js';
import { finishSignIn, startSignIn } from './signin.js';
import { api, socketUrl } from './api.js';
import { BANNED, UNKNOWN_NODE, openNodeSocket } from './node-socket.js';

const params = new URLSearchParams(location.search);
const collude = params.has('collude'); // demo only: return the same wrong vectors as every other colluding tab
const cheat = params.has('cheat') || collude; // demo only: return made-up vectors instead of running the model
const forceWasm = params.has('cpu'); // skip WebGPU even if available
const trusted = params.has('trusted'); // the operator's node, whose answers are used to check the others

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const state = { running: false, texts: 0, written: 0, checked: 0, tasks: 0, abort: null, socket: null, engine: null, node: null, account: null, config: null, kinds: ['embed'] };

function setStatus(text, mode = '') {
  $('status').textContent = text;
  $('dot').className = `dot ${mode}`.trim();
}

function render() {
  $('texts').textContent = state.texts.toLocaleString();
  $('written').textContent = state.written.toLocaleString();
  $('checked').textContent = state.checked.toLocaleString();
}

// Wraps the web worker in promises.
function createEngine(config) {
  const worker = new Worker(new URL('./embed-worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let nextId = 1;
  let onReady;
  let onFail;
  const ready = new Promise((resolve, reject) => {
    onReady = resolve;
    onFail = reject;
  });
  let llmLoaded;
  let llmFailed;
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') {
      $('progress').hidden = false;
      $('progress').value = data.percent;
    } else if (data.type === 'ready') {
      onReady(data);
    } else if (data.type === 'llm-progress') {
      $('llm-progress').hidden = false;
      $('llm-progress').value = data.percent;
      $('llm-status').textContent = `Downloading the language model: ${Math.round(data.percent)}% of ${(data.megabytes / 1000).toFixed(1)} GB.`;
    } else if (data.type === 'llm-ready') {
      llmLoaded();
    } else if (data.type === 'partial') {
      pending.get(data.id)?.onPartial?.(data.text);
    } else if (data.type === 'result') {
      pending.get(data.id)?.resolve(data.payload ?? data.data);
      pending.delete(data.id);
    } else if (data.type === 'error') {
      if (data.about === 'init') onFail(new Error(data.message));
      if (data.about === 'init-llm') llmFailed(new Error(data.message));
      pending.get(data.id)?.reject(new Error(data.message));
      pending.delete(data.id);
    }
  };
  const ask = (type, fields, onPartial) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, onPartial });
      worker.postMessage({ type, id, ...fields });
    });
  };
  // A worker that dies (out of memory is the usual reason) must not leave the
  // page waiting forever on a model that will never arrive.
  worker.onerror = (event) => {
    const error = new Error(event.message || 'the model worker stopped, most likely out of memory');
    onFail(error);
    llmFailed?.(error);
    for (const waiting of pending.values()) waiting.reject(error);
    pending.clear();
  };
  worker.postMessage({ type: 'init', model: config.model, dtype: config.dtype, forceWasm });
  return {
    ready,
    embed: (texts) => ask('embed', { texts }),
    // Language work: write drafts, or score someone else's.
    // `onPartial(text)` hears the answer as it is written, when someone is watching.
    write: (task, onPartial) =>
      ask('write', { texts: task.texts, instruction: task.instruction, maxNewTokens: task.maxNewTokens, stream: task.stream === true }, onPartial),
    score: (task) => ask('score', { texts: task.texts, instruction: task.instruction, candidates: task.candidates }),
    loadLlm(llm) {
      return new Promise((resolve, reject) => {
        llmLoaded = resolve;
        llmFailed = reject;
        worker.postMessage({ type: 'init-llm', model: llm.model, revision: llm.revision, dtype: llm.dtype });
      });
    },
  };
}

// The language model is big, so it loads after the node has joined and is
// already doing embedding work. Once it is in, the node says so on its polls.
async function loadLanguageModel(config) {
  if (cheat || !config.llm || !$('llm').checked || state.kinds.includes(config.llm.id) || state.llmLoading) return;
  if (state.engineInfo.device !== 'webgpu') {
    $('llm-status').textContent = 'The language model needs a GPU that this browser can use, so this tab will only do embeddings.';
    return;
  }
  state.llmLoading = true;
  $('llm').disabled = true;
  $('llm-status').textContent = 'Loading the language model.';
  try {
    await state.engine.loadLlm(config.llm);
    state.kinds.push(config.llm.id); // from now on this node says it holds that model
    state.socket?.setKinds(state.kinds);
    const name = state.config?.models?.find((model) => model.id === config.llm.id)?.name?.replace(/\s*\(.*\)$/, '') ?? 'The language model';
    $('llm-status').textContent = `${name} is ready. This tab now answers and checks questions too.`;
    $('measure-offer').hidden = trusted || cheat;
  } catch (error) {
    $('llm-status').textContent = `The language model could not be loaded here: ${error.message}`;
  } finally {
    state.llmLoading = false;
    $('llm-progress').hidden = true;
  }
}

// Does one task and returns the result: vectors for embeddings, or an object
// for language work.
async function compute(task) {
  if (task.kind === 'generate') {
    if (task.stream) {
      setStatus('Answering a question someone is waiting on.', 'live');
      return state.engine.write(task, (text) => state.socket?.partial(task, text));
    }
    setStatus(`Writing ${task.texts.length} outputs with the language model.`, 'live');
    return state.engine.write(task);
  }
  if (task.kind === 'score') {
    setStatus(`Checking ${task.texts.length} outputs another computer wrote.`, 'live');
    return state.engine.score(task);
  }
  setStatus(`Embedding ${task.texts.length} texts.`, 'live');
  return collude ? sameWrongVectors(task.texts) : cheat ? randomVectors(task.texts.length) : state.engine.embed(task.texts);
}

function counted(task) {
  const count = task.texts.length;
  if (task.kind === 'generate') state.written += count;
  else if (task.kind === 'score') state.checked += count;
  else state.texts += count;
  state.tasks += 1;
}

function randomVectors(count, dim = 384) {
  const data = new Float32Array(count * dim);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return data;
}

// Wrong, but identical in every colluding tab, so two of them agree with each other.
function sameWrongVectors(texts, dim = 384) {
  const data = new Float32Array(texts.length * dim);
  texts.forEach((text, index) => {
    let seed = 2166136261;
    for (let i = 0; i < text.length; i++) seed = Math.imul(seed ^ text.charCodeAt(i), 16777619);
    for (let i = 0; i < dim; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      data[index * dim + i] = seed / 2147483648;
    }
  });
  return data;
}

async function join(info) {
  const device = info.device === 'webgpu' ? `WebGPU ${info.adapter}`.trim() : info.device === 'wasm' ? 'CPU (WASM)' : 'none';
  const operatorKey = $('operator-key').value;
  const register = () =>
    fetch(api('api/nodes'), {
      method: 'POST',
      headers: trusted && operatorKey ? { authorization: `Bearer ${operatorKey}` } : {},
      body: JSON.stringify({
        label: collude ? 'collusion demo' : cheat ? 'cheat demo' : trusted ? 'trusted node' : 'browser tab',
        device,
        account: state.account?.key,
        trusted: trusted && !cheat,
        kinds: state.kinds,
      }),
    });
  let response = await register();
  if (response.status === 401) {
    // The coordinator no longer knows this account (it restarted before the
    // account earned anything): start a fresh one.
    showAccount(await ensureAccount());
    response = await register();
  }
  if (trusted && (response.status === 401 || response.status === 403)) {
    throw new Error('a trusted node can only be started on the coordinator machine, or with the operator key');
  }
  if (!response.ok) throw new Error(`could not join the swarm (HTTP ${response.status})`);
  const joined = await response.json();
  return { nodeId: joined.nodeId, token: joined.token, headers: { authorization: `Bearer ${joined.token}`, 'x-node-id': joined.nodeId } };
}

function removed() {
  state.running = false;
  $('toggle').disabled = true;
  setStatus('This computer was removed from the swarm after repeated results that did not match the others.', 'bad');
}

// Use the coordinator's WebSocket if it has one; fall back to polling if it
// cannot be reached at all.
async function workLoop() {
  if (state.config?.socket && typeof WebSocket === 'function' && (await socketLoop()) !== 'unavailable') return;
  return pollLoop();
}

// Returns 'unavailable' if no socket ever opened, otherwise once paused or banned.
async function socketLoop() {
  let backoff = 1000;
  let opened = false;
  while (state.running) {
    let session;
    try {
      session = await openNodeSocket(
        socketUrl(state.config.socket),
        { nodeId: state.node.nodeId, token: state.node.token, kinds: state.kinds },
        { onOutcome: ({ balance }) => showBalance(balance) },
      );
    } catch (error) {
      if (!state.running) return 'paused';
      if (error.code === BANNED) return removed();
      if (!opened && error.code !== UNKNOWN_NODE) return 'unavailable';
      if (error.code !== UNKNOWN_NODE) {
        setStatus(`Lost contact with this swarm. Retrying in ${backoff / 1000} s.`, 'bad');
        await sleep(backoff);
        backoff = Math.min(backoff * 2, 30_000);
      }
      // The coordinator restarted and forgot us: join again.
      state.node = await join(state.engineInfo).catch(() => state.node);
      continue;
    }
    opened = true;
    backoff = 1000;
    state.socket = session;
    setStatus('Connected. Waiting for work.', 'live');
    for (;;) {
      // Only say "waiting" if the coordinator really has nothing for us.
      const idle = setTimeout(() => state.running && setStatus('Connected. Waiting for work.', 'live'), 1500);
      const task = await session.next();
      clearTimeout(idle);
      if (!task) break;
      const started = performance.now();
      try {
        const result = await compute(task);
        session.send(task, result, Math.round(performance.now() - started));
        counted(task);
      } catch (error) {
        setStatus(`A task failed here: ${error.message}`, 'bad');
      }
    }
    state.socket = null;
    const { code } = await session.closed;
    if (code === BANNED) return removed();
    if (!state.running) return 'paused';
    if (code === UNKNOWN_NODE) state.node = await join(state.engineInfo).catch(() => state.node);
    else {
      setStatus(`Lost contact with this swarm. Retrying in ${backoff / 1000} s.`, 'bad');
      await sleep(backoff);
    }
  }
  return 'paused';
}

async function pollLoop() {
  let backoff = 1000;
  while (state.running) {
    // Only say "waiting" if the coordinator really has nothing for us.
    const idle = setTimeout(() => state.running && setStatus('Connected. Waiting for work.', 'live'), 1500);
    try {
      state.abort = new AbortController();
      const poll = await fetch(api('api/nodes/poll'), {
        method: 'POST',
        headers: { ...state.node.headers, 'x-node-kinds': state.kinds.join(',') },
        signal: state.abort.signal,
      });
      clearTimeout(idle);
      if (poll.status === 403) return removed();
      if (poll.status === 401) {
        // The coordinator restarted and forgot us: join again.
        state.node = await join(state.engineInfo);
        continue;
      }
      if (poll.status === 204) continue;
      if (!poll.ok) throw new Error(`coordinator answered HTTP ${poll.status}`);
      const task = await poll.json();
      const started = performance.now();
      const result = await compute(task);
      const ms = Math.round(performance.now() - started);
      const vectors = result instanceof Float32Array;
      const sent = await fetch(api(`api/tasks/${task.taskId}/result`), {
        method: 'POST',
        headers: { ...state.node.headers, 'content-type': vectors ? 'application/octet-stream' : 'application/json', 'x-compute-ms': String(ms) },
        body: vectors ? result : JSON.stringify(result),
      });
      if (sent.status === 403) return removed();
      sent.json().then(({ balance }) => showBalance(balance)).catch(() => {});
      counted(task);
      backoff = 1000;
    } catch (error) {
      clearTimeout(idle);
      if (!state.running) return; // paused on purpose
      setStatus(`Lost contact with this swarm. Retrying in ${backoff / 1000} s.`, 'bad');
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}

async function start() {
  $('toggle').disabled = true;
  try {
    const config = await fetch(api('api/config')).then((r) => r.json());
    state.config = config;
    $('model').textContent = config.model;
    if (!state.engine) {
      setStatus(cheat ? 'Joining.' : 'Loading the model. The first time takes a minute.', 'live');
      if (cheat) {
        state.engineInfo = { device: 'none', adapter: '' };
        state.engine = {};
      } else {
        const engine = createEngine(config);
        state.engineInfo = await engine.ready;
        state.engine = engine;
      }
      $('progress').hidden = true;
      $('device').textContent = cheat ? 'nothing' : state.engineInfo.device === 'webgpu' ? 'GPU' : 'CPU';
    }
    showAccount(await ensureAccount());
    state.node = await join(state.engineInfo);
    state.running = true;
    $('toggle').textContent = 'Pause';
    $('toggle').classList.add('quiet');
    setStatus('Connected. Waiting for work.', 'live');
    workLoop();
    loadLanguageModel(config);
  } catch (error) {
    setStatus(`Could not start: ${error.message}`, 'bad');
  } finally {
    $('toggle').disabled = false;
  }
}

function pause() {
  state.running = false;
  state.abort?.abort();
  state.socket?.close();
  $('toggle').textContent = 'Resume lending';
  $('toggle').classList.remove('quiet');
  setStatus('Paused.');
}

// ---- account ----

// How the front page shows this browser's work. The coordinator also holds
// back names with words the page does not show; this mirrors the simple cases.
function shownAs(account) {
  if (account?.github) return `@${account.github}`;
  if (account?.name) return account.name;
  // The project's own machines go by its name, which style.css holds as --name.
  const project = getComputedStyle(document.documentElement).getPropertyValue('--name').trim().replace(/^['"]|['"]$/g, '');
  return trusted ? project : 'a lender';
}

function showAccount(account) {
  state.account = account;
  $('account-details').hidden = !account;
  $('account-note').hidden = Boolean(account);
  const github = account?.github ?? null;
  $('shown-name').textContent = shownAs(account);
  $('shown-hint').hidden = Boolean(github || account?.name);
  $('signed-in').hidden = !github;
  $('signed-out').hidden = Boolean(github);
  if (github) {
    $('github-name').textContent = `@${github}`;
    $('github-link').href = `https://github.com/${encodeURIComponent(github)}`;
  }
  if (!account) return;
  $('credits').textContent = account.balance.toLocaleString();
  $('key').value = account.key;
  if (document.activeElement !== $('name')) $('name').value = account.name;
  $('account-id').textContent = account.id;
  $('lifetime').textContent =
    `Credited ${account.earned.toLocaleString()} so far, spent ${account.spent.toLocaleString()}.`;
}

// The coordinator sends the balance with every outcome, so this tab only
// asks for the whole account now and then, and not while it is hidden.
function showBalance(balance) {
  if (!state.account || typeof balance !== 'number') return;
  state.account.balance = balance;
  $('credits').textContent = balance.toLocaleString();
}

async function refreshAccount() {
  if (!state.account || document.hidden) return;
  const account = await fetchAccount(state.account.key).catch(() => null);
  if (account) showAccount(account);
}

$('save-name').addEventListener('click', async () => {
  try {
    // Naming before lending makes the account then.
    const account = state.account ?? (await ensureAccount());
    showAccount(await renameAccount(account.key, $('name').value));
    note($('name').value.trim() ? 'Saved.' : 'Name cleared.');
  } catch (error) {
    note(`Could not save the name: ${error.message}`);
  }
});

const note = (text) => ($('signin-note').textContent = text);

$('sign-in').addEventListener('click', async () => {
  $('sign-in').disabled = true;
  note('Going to GitHub…');
  try {
    await startSignIn(state.account?.key, { resume: state.running });
  } catch (error) {
    note(`Could not start signing in: ${error.message}`);
    $('sign-in').disabled = false;
  }
});

$('unlink').addEventListener('click', async () => {
  try {
    showAccount(await unlinkGitHub(state.account.key));
    note('Your GitHub name is no longer shown. Sign in again at any time to show it.');
  } catch (error) {
    note(`Could not change that: ${error.message}`);
  }
});

$('sign-out').addEventListener('click', () => {
  forgetKey();
  // Reload so this tab stops lending under that account.
  location.reload();
});

$('copy-key').addEventListener('click', async () => {
  await navigator.clipboard?.writeText(state.account.key).catch(() => {});
  $('key').type = 'text';
  $('key').select();
});

$('use-key').addEventListener('click', async () => {
  const account = await fetchAccount($('other-key').value.trim()).catch(() => null);
  if (!account) {
    $('key-note').textContent = 'The coordinator does not know that key.';
    return;
  }
  saveKey(account.key);
  // Reload so this tab rejoins the swarm under the other account.
  location.reload();
});

$('toggle').addEventListener('click', () => (state.running ? pause() : start()));
// Measuring loads a second copy of the model, which a small graphics chip may
// not hold alongside the first, so lending pauses while the other tab measures.
$('measure-link').addEventListener('click', () => {
  if (state.running) pause();
});
$('llm').addEventListener('change', async () => {
  if (state.running) loadLanguageModel(await fetch(api('api/config')).then((r) => r.json()));
});
$('cheat-banner').hidden = !cheat;
if (collude) {
  $('cheat-banner').textContent =
    'Collusion demo: this tab sends the same wrong vectors as every other colluding tab, so two of them agree with each other.';
}
$('trusted-banner').hidden = !trusted || cheat;
// Answering is what the front page needs, so it is on wherever this browser
// can use a graphics chip, unless the link says otherwise. Asking for an
// adapter downloads nothing.
async function graphicsAvailable() {
  if (forceWasm || !navigator.gpu) return false;
  try {
    return Boolean(await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }));
  } catch {
    return false;
  }
}

const configLoaded = fetch(api('api/config')).then((r) => r.json());

async function setUp() {
  const [config, graphics] = await Promise.all([configLoaded, graphicsAvailable()]);
  $('model').textContent = config.model;
  $('price').textContent = config.price.embed;
  $('github-option').hidden = !config.signIn?.github;
  $('name-label').textContent = config.signIn?.github ? 'Or type a name to be shown by (optional)' : 'A name to be shown by (optional)';
  const model = config.models.find((candidate) => candidate.id === config.llm?.id);
  if (!model) {
    $('llm').checked = false;
    $('llm').disabled = true;
    $('llm-status').textContent = 'This swarm offers no language model for browser tabs, so this tab does the lighter work only.';
    return;
  }
  const name = model.name.replace(/\s*\(.*\)$/, '');
  $('llm-name').textContent = name;
  $('llm-repo').textContent = name;
  $('llm-size').textContent = `${model.downloadGb} GB`;
  $('llm-size-2').textContent = `${model.downloadGb} GB`;
  $('llm-earn').textContent = `${model.credits.write} for each answer it writes and ${model.credits.check} for each one it checks`;
  if (params.has('llm')) $('llm').checked = params.get('llm') !== '0';
  else $('llm').checked = graphics;
  if (!graphics) {
    $('llm-status').textContent =
      'This browser cannot use a graphics chip here, so this tab can do only the lighter work. Chrome or Edge on a computer with a graphics chip can answer.';
  }
}

async function load() {
  const signedIn = await finishSignIn().catch((error) => ({ error: error.message }));
  if (signedIn?.error) note(signedIn.error);
  if (signedIn?.account) {
    note(`Signed in. Your work is now shown as @${signedIn.account.github}.`);
    $('name-yourself').scrollIntoView({ block: 'start' });
  }
  showAccount(signedIn?.account ?? (await currentAccount().catch(() => null)));
  await setUp().catch(() => {});
  if (signedIn?.resume || params.has('autostart')) start();
}

setInterval(render, 1000);
setInterval(refreshAccount, 30_000);
document.addEventListener('visibilitychange', () => !document.hidden && refreshAccount());
load();
