// Runs the models off the main thread so the page stays responsive and keeps
// working when the tab is in the background.
//
// Two models: a small embedding model every node runs, and an optional
// language model. For the language model a node does one of two jobs:
//   write: follow an instruction for each text, always taking the model's top
//          choice of next token, and return the token ids;
//   score: take someone else's token ids and report, for every token, how
//          likely the model found it and how far it sat below the top choice.
// Scoring is one pass of the model, far cheaper than writing, and it is what
// lets other nodes check a draft without trusting the node that wrote it.

import {
  pipeline,
  AutoTokenizer,
  AutoModelForCausalLM,
  Tensor,
  TextStreamer,
  env,
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

// A laptop with graphics built into its processor and a separate, faster card
// gets the built-in one unless a page asks for the fast one. Ask, here and in
// the model runtime (as the measuring page does).
const HIGH_PERFORMANCE = { powerPreference: 'high-performance' };
if (env?.backends?.onnx?.webgpu) env.backends.onnx.webgpu.powerPreference = 'high-performance';

let device = 'wasm';
let extractor = null;
let llm = null; // { tokenizer, model }

// A graphics chip can be taken away while a tab is lending: its driver
// restarts, the system wants the memory back, a laptop changes chips. Every
// task after that fails. The browser says when it happens, so the page is
// told at once and stops lending, without waiting for a task to fail. The
// runtime makes the device itself and offers it once a model has loaded;
// where it offers none, a failed task is still how the page finds out.
let watched = null;
async function watchGraphics() {
  if (device !== 'webgpu') return;
  try {
    const gpu = await env?.backends?.onnx?.webgpu?.device;
    if (!gpu?.lost || gpu === watched) return;
    watched = gpu;
    gpu.lost.then((info) => {
      const why = info?.message || info?.reason || 'no reason was given';
      self.postMessage({ type: 'error', about: 'graphics-lost', message: `the graphics chip stopped working (${why})` });
    });
  } catch {
    // This runtime does not hand its device over.
  }
}

// ---- embeddings ------------------------------------------------------------

async function loadExtractor(model, dtype) {
  return pipeline('feature-extraction', model, {
    device,
    dtype,
    progress_callback: (event) => {
      if (event.status === 'progress' && event.file?.endsWith('.onnx')) {
        self.postMessage({ type: 'progress', percent: event.progress ?? 0 });
      }
    },
  });
}

async function init({ model, dtype, forceWasm }) {
  let adapter = '';
  if (!forceWasm && self.navigator.gpu) {
    const gpu = await self.navigator.gpu.requestAdapter(HIGH_PERFORMANCE).catch(() => null);
    if (gpu) {
      device = 'webgpu';
      adapter = [gpu.info?.vendor, gpu.info?.architecture].filter(Boolean).join(' ');
    }
  }
  try {
    extractor = await loadExtractor(model, dtype);
  } catch (error) {
    if (device !== 'webgpu') throw error;
    // The GPU path failed (driver, missing feature): fall back to the CPU.
    device = 'wasm';
    adapter = '';
    extractor = await loadExtractor(model, dtype);
  }
  watchGraphics();
  self.postMessage({ type: 'ready', device, adapter });
}

async function embed({ id, texts }) {
  const output = await extractor(texts, { pooling: 'mean', normalize: true });
  const data = new Float32Array(output.data); // copy: the tensor's buffer is reused
  self.postMessage({ type: 'result', id, data }, [data.buffer]);
}

// ---- language model --------------------------------------------------------

async function initLlm({ model, revision, dtype }) {
  // The weights come as several files; report one overall percentage.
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
    self.postMessage({ type: 'llm-progress', percent: (100 * loaded) / total, megabytes: Math.round(total / 1e6) });
  };
  // An exact revision, when the catalogue pins one: every node must run the
  // same weights, or their scores would not be comparable.
  const pinned = revision ? { revision } : {};
  const tokenizer = await AutoTokenizer.from_pretrained(model, pinned);
  const net = await AutoModelForCausalLM.from_pretrained(model, { ...pinned, dtype, device, progress_callback });
  llm = { tokenizer, model: net };
  watchGraphics();
  self.postMessage({ type: 'llm-ready' });
}

// The exact prompt for one text. Every node must build it the same way, or
// their scores would not be about the same thing.
function promptFor(instruction, text) {
  const messages = [
    { role: 'system', content: instruction },
    { role: 'user', content: text },
  ];
  // enable_thinking is read by models that can "think out loud" first (Qwen3);
  // other models ignore it.
  return llm.tokenizer.apply_chat_template(messages, { add_generation_prompt: true, return_dict: true, enable_thinking: false });
}

const decode = (ids) => llm.tokenizer.decode(ids, { skip_special_tokens: true }).trim();

// While writing an answer someone is watching, the text so far goes back to
// the page every quarter of a second or so. It changes nothing about which
// tokens are chosen.
function streamerFor(id) {
  let text = '';
  let sentAt = 0;
  return new TextStreamer(llm.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (piece) => {
      text += piece;
      const now = Date.now();
      if (now - sentAt < 250) return;
      sentAt = now;
      self.postMessage({ type: 'partial', id, text: text.trim() });
    },
  });
}

async function write({ id, texts, instruction, maxNewTokens, stream }) {
  const outputs = [];
  const decoded = [];
  for (const text of texts) {
    const inputs = promptFor(instruction, text);
    const promptLength = inputs.input_ids.dims[1];
    // do_sample: false means greedy decoding: always the most likely next
    // token, so an honest node's draft is what the model itself would write.
    const output = await llm.model.generate({
      ...inputs,
      max_new_tokens: maxNewTokens,
      do_sample: false,
      repetition_penalty: 1,
      ...(stream ? { streamer: streamerFor(id) } : {}),
    });
    const ids = Array.from(output.data, Number).slice(promptLength);
    outputs.push(ids);
    decoded.push(decode(ids));
  }
  self.postMessage({ type: 'result', id, payload: { outputs, texts: decoded } });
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

async function score({ id, texts, instruction, candidates }) {
  const scores = [];
  const margins = [];
  const rivals = [];
  const decoded = [];
  for (let n = 0; n < texts.length; n++) {
    const inputs = promptFor(instruction, texts[n]);
    const promptIds = Array.from(inputs.input_ids.data, Number);
    const ids = promptIds.concat(candidates[n]);
    const input_ids = new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]);
    const attention_mask = new Tensor('int64', new BigInt64Array(ids.length).fill(1n), [1, ids.length]);
    const { logits } = await llm.model({ input_ids, attention_mask });
    const vocabulary = logits.dims[2];
    const raw = logits.data;
    const read = raw instanceof Uint16Array ? (i) => halfToFloat(raw[i]) : (i) => raw[i];
    const logprobs = [];
    const below = [];
    const others = [];
    for (let position = promptIds.length; position < ids.length; position++) {
      const token = ids[position];
      const offset = (position - 1) * vocabulary; // the model's view just before this token
      let top = -Infinity;
      // The rival is the model's best choice other than the draft's token.
      // Nobody can name it without running the model, so it shows a checker
      // really did the work.
      let rival = -1;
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
      const logit = token < vocabulary ? read(offset + token) : top - 1000;
      logprobs.push(Number((logit - top - Math.log(sum)).toFixed(5)));
      below.push(Number((top - logit).toFixed(5)));
      others.push(token < vocabulary ? rival : -1);
    }
    logits.dispose?.();
    scores.push(logprobs);
    margins.push(below);
    rivals.push(others);
    decoded.push(decode(candidates[n]));
  }
  self.postMessage({ type: 'result', id, payload: { scores, margins, rivals, texts: decoded } });
}

// ---- messages --------------------------------------------------------------

const handlers = { init, embed, 'init-llm': initLlm, write, score };

// One at a time: the models are not safe to run concurrently.
let queue = Promise.resolve();
self.onmessage = ({ data: message }) => {
  queue = queue.then(async () => {
    try {
      await handlers[message.type](message);
    } catch (error) {
      self.postMessage({ type: 'error', id: message.id, about: message.type, message: String(error?.message ?? error) });
    }
  });
};
