// Does the measuring for the "measure this machine" page, off the main thread.
//
// It loads one small language model, then re-scores a fixed set of drafts that
// a reference machine wrote. For every token it works out how likely this
// machine finds it, how far it sits below this machine's top choice, and
// which token this machine would have picked instead. Comparing those with
// the reference machine's numbers shows how far two honest computers differ.
//
// Nothing is sent anywhere. The result goes back to the page, and the person
// decides whether to submit it.

import { AutoTokenizer, AutoModelForCausalLM, Tensor, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

// A laptop with a power-saving graphics chip built into its processor and a
// separate, faster graphics card gets the power-saving one unless a page asks
// for the fast one (first seen on a laptop with integrated AMD graphics and a
// dedicated card, 7 December 2026). Ask for it here and in the model runtime.
// The runtime marks this option as deprecated in favour of handing it a
// device, which would mean copying its list of required features; the option
// still works and is the smaller risk.
const HIGH_PERFORMANCE = { powerPreference: 'high-performance' };
if (env?.backends?.onnx?.webgpu) env.backends.onnx.webgpu.powerPreference = 'high-performance';

let tokenizer = null;
let model = null;
let device = 'wasm';
let adapter = null;

const progress = (phase, percent, detail) => self.postMessage({ type: 'progress', phase, percent, detail });

async function load(reference, forceCpu) {
  device = 'wasm';
  adapter = null;
  if (!forceCpu && self.navigator.gpu) {
    const gpu = await self.navigator.gpu.requestAdapter(HIGH_PERFORMANCE).catch(() => null);
    if (gpu) {
      device = 'webgpu';
      adapter = { vendor: gpu.info?.vendor ?? '', architecture: gpu.info?.architecture ?? '' };
    }
  }
  const { repo, revision, dtype, graphicsOnly } = reference.model;
  // The swarm's model has no processor version in the browser's runtime, so
  // there is nothing to fall back to: say so plainly instead.
  if (graphicsOnly && device !== 'webgpu') throw new Error('This test needs a graphics chip this browser can use, and none was found');
  // The weights may come as several files; report one overall percentage.
  const files = new Map();
  const progress_callback = (event) => {
    if (event.status !== 'progress' || !event.total) return;
    files.set(event.file, [event.loaded, event.total]);
    let loaded = 0;
    let total = 0;
    for (const [fileLoaded, fileTotal] of files.values()) {
      loaded += fileLoaded;
      total += fileTotal;
    }
    progress('download', (100 * loaded) / total);
  };
  tokenizer = await AutoTokenizer.from_pretrained(repo, { revision });
  const open = (on) => AutoModelForCausalLM.from_pretrained(repo, { revision, dtype, device: on, progress_callback });
  try {
    model = await open(device);
  } catch (error) {
    if (device !== 'webgpu' || graphicsOnly) throw error;
    // The graphics path failed (driver, missing feature): measure the processor instead.
    device = 'wasm';
    adapter = null;
    model = await open(device);
  }
  progress('load');
}

// The exact prompt for one text. The reference machine built it the same way.
function promptFor(instruction, text) {
  const messages = [
    { role: 'system', content: instruction },
    { role: 'user', content: text },
  ];
  return tokenizer.apply_chat_template(messages, { add_generation_prompt: true, return_dict: true, enable_thinking: false });
}

const promptIds = (instruction, text) => Array.from(promptFor(instruction, text).input_ids.data, Number);
const decode = (ids) => tokenizer.decode(ids, { skip_special_tokens: true }).trim();

async function write(instruction, text, maxNewTokens) {
  const inputs = promptFor(instruction, text);
  const promptLength = inputs.input_ids.dims[1];
  // Greedy decoding: always the most likely next token.
  const output = await model.generate({ ...inputs, max_new_tokens: maxNewTokens, do_sample: false, repetition_penalty: 1 });
  return Array.from(output.data, Number).slice(promptLength);
}

// Half-precision models may hand back raw 16-bit floats.
function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

async function score(instruction, text, candidate) {
  const prompt = promptIds(instruction, text);
  const ids = prompt.concat(candidate);
  const input_ids = new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]);
  const attention_mask = new Tensor('int64', new BigInt64Array(ids.length).fill(1n), [1, ids.length]);
  const { logits } = await model({ input_ids, attention_mask });
  const vocabulary = logits.dims[2];
  const raw = logits.data;
  const read = raw instanceof Uint16Array ? (i) => halfToFloat(raw[i]) : (i) => raw[i];
  const scores = [];
  const margins = [];
  const rivals = [];
  for (let position = prompt.length; position < ids.length; position++) {
    const token = ids[position];
    const offset = (position - 1) * vocabulary; // the model's view just before this token
    let top = -Infinity;
    let rival = -1; // the best choice other than the draft's token
    let rivalScore = -Infinity;
    for (let v = 0; v < vocabulary; v++) {
      const value = read(offset + v);
      if (value > top) top = value;
      if (v !== token && value > rivalScore) {
        rival = v;
        rivalScore = value;
      }
    }
    let sum = 0;
    for (let v = 0; v < vocabulary; v++) sum += Math.exp(read(offset + v) - top);
    // A token id outside the vocabulary cannot be something the model wrote.
    const own = token >= 0 && token < vocabulary ? read(offset + token) : top - 1000;
    scores.push(Number((own - top - Math.log(sum)).toFixed(4)));
    margins.push(Number((top - own).toFixed(4)));
    rivals.push(rival);
  }
  logits.dispose?.();
  return { scores, margins, rivals };
}

const flat = (lists) => lists.flat();

// Proof that the model really ran here. The page makes up a random text for
// each run; the model writes a short answer to it and names the runner-up word
// at every position. Nobody can produce those without running the model, and
// a maintainer re-scores them on another machine (verify.html) with the same
// limits the swarm uses to check strangers.
const PROOF_TOKENS = 12;
async function prove(instruction, challenge) {
  const tokens = await write(instruction, challenge, PROOF_TOKENS);
  const { rivals } = await score(instruction, challenge, tokens);
  return { challenge, tokens, rivals };
}

// The maintainer's side: re-score a submitted proof here.
async function checkProof(instruction, proof) {
  const { margins, rivals } = await score(instruction, proof.challenge, proof.tokens);
  const same = rivals.filter((rival, i) => rival === proof.rivals[i]).length / Math.max(1, rivals.length);
  return { worstMargin: Number(Math.max(0, ...margins).toFixed(4)), sameRival: Number(same.toFixed(4)), tokens: proof.tokens.length };
}

// Compare this machine with the reference machine.
async function measure(reference, challenge) {
  const { instruction, texts, maxNewTokens } = reference;
  const samePrompt = JSON.stringify(promptIds(instruction, texts[0])) === JSON.stringify(reference.promptTokens);

  let started = performance.now();
  const scored = [];
  for (let i = 0; i < texts.length; i++) {
    scored.push(await score(instruction, texts[i], reference.drafts[i]));
    progress('check', (100 * (i + 1)) / texts.length);
  }
  const checkMs = Math.round(performance.now() - started);

  started = performance.now();
  let identicalDrafts = 0;
  for (let i = 0; i < texts.length; i++) {
    const own = await write(instruction, texts[i], maxNewTokens);
    if (JSON.stringify(own) === JSON.stringify(reference.drafts[i])) identicalDrafts += 1;
    progress('write', (100 * (i + 1)) / texts.length);
  }
  const writeMs = Math.round(performance.now() - started);

  // A draft with one token changed must still stand out on this machine.
  const tampered = reference.drafts[0].slice();
  tampered[Math.min(3, tampered.length - 1)] += 1;
  const tamperedMargin = Math.max(...(await score(instruction, texts[0], tampered)).margins);

  const scores = flat(scored.map((s) => s.scores));
  const margins = flat(scored.map((s) => s.margins));
  const rivals = flat(scored.map((s) => s.rivals));
  const referenceScores = flat(reference.scores);
  const referenceRivals = flat(reference.rivals);
  const sameText = reference.drafts.every((draft, i) => decode(draft) === reference.written[i]);
  const worstMargin = Math.max(...margins);
  const largestScoreGap = Math.max(...scores.map((value, i) => Math.abs(value - referenceScores[i])));
  const sameRival = rivals.filter((rival, i) => rival === referenceRivals[i]).length / rivals.length;
  const { limits } = reference;
  const proof = challenge ? await prove(instruction, challenge) : null;
  return {
    proof,
    device,
    adapter,
    samePrompt,
    sameText,
    worstMargin: Number(worstMargin.toFixed(4)),
    largestScoreGap: Number(largestScoreGap.toFixed(4)),
    sameRival: Number(sameRival.toFixed(4)),
    identicalDrafts,
    drafts: texts.length,
    tokens: scores.length,
    tamperedMargin: Number(tamperedMargin.toFixed(2)),
    checkMs,
    writeMs,
    withinLimits:
      samePrompt && sameText && worstMargin <= limits.marginTolerance && largestScoreGap <= limits.scoreTolerance && sameRival >= limits.rivalAgreement,
  };
}

// Make this machine the reference: write the drafts and score them here.
async function record(reference) {
  const { instruction, texts, maxNewTokens } = reference;
  const drafts = [];
  const scored = [];
  for (let i = 0; i < texts.length; i++) {
    drafts.push(await write(instruction, texts[i], maxNewTokens));
    scored.push(await score(instruction, texts[i], drafts[i]));
    progress('write', (100 * (i + 1)) / texts.length);
  }
  return {
    device,
    adapter,
    promptTokens: promptIds(instruction, texts[0]),
    drafts,
    written: drafts.map(decode),
    scores: scored.map((s) => s.scores),
    margins: scored.map((s) => s.margins),
    rivals: scored.map((s) => s.rivals),
  };
}

self.onmessage = async ({ data: message }) => {
  try {
    await load(message.reference, message.forceCpu);
    if (message.type === 'record') {
      self.postMessage({ type: 'recorded', recorded: await record(message.reference) });
    } else if (message.type === 'verify') {
      self.postMessage({ type: 'verified', check: { device, ...(await checkProof(message.reference.instruction, message.proof)) } });
    } else {
      progress('check', 0);
      self.postMessage({ type: 'done', result: await measure(message.reference, message.challenge) });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message ?? error) });
  }
};
