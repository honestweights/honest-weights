// Runs one language model natively and does the two jobs a swarm node does
// with it:
//   write: follow an instruction for each text, always taking the model's top
//          choice of next token, and return the token ids;
//   score: take token ids someone else wrote and report, for every token, how
//          likely the model found it and how far it sat below its top choice.
// The browser node does the same in public/embed-worker.js. The numbers are
// only comparable between nodes running the same weight file.

import { getLlama } from 'node-llama-cpp';

// Scores for a token id that cannot be something the model wrote.
const IMPOSSIBLE = 1000;

// Loads the llama.cpp runtime: on the GPU if there is one, unless told 'cpu'.
// For the GPU it prefers a library the donor built on this machine (with
// `npx --no node-llama-cpp source download --gpu cuda`, for example, when the
// ready-made one does not suit their driver), and otherwise uses the
// ready-made one. Without "lastBuild", a local build is only used if it was
// made with exactly the default settings.
export const loadRuntime = (gpu = 'auto') =>
  gpu === 'cpu' ? getLlama({ gpu: false, logLevel: 'error' }) : getLlama('lastBuild', { logLevel: 'error' });

export async function createEngine({ modelPath, promptTemplate, gpu = 'auto', contextSize = 4096, llama: runtime }) {
  const llama = runtime ?? (await loadRuntime(gpu));
  const model = await llama.loadModel({ modelPath });
  const context = await model.createContext({ contextSize });
  const sequence = context.getSequence();
  const vocabulary = model.fileInfo?.metadata?.tokenizer?.ggml?.tokens?.length ?? Infinity;

  // The template's own text may contain control tokens; the instruction and
  // the text are data and must never be read as control tokens. Every node
  // builds the prompt this same way, so their scores are about the same thing.
  const pieces = promptTemplate.split(/(\{instruction\}|\{text\})/);
  function promptTokens(instruction, text) {
    const tokens = [];
    for (const piece of pieces) {
      if (piece === '{instruction}') tokens.push(...model.tokenize(instruction, false));
      else if (piece === '{text}') tokens.push(...model.tokenize(text, false));
      else if (piece) tokens.push(...model.tokenize(piece, true));
    }
    return tokens;
  }

  const decode = (tokens) => model.detokenize(tokens, false).trim();

  async function writeOne(instruction, text, maxNewTokens, onText) {
    await sequence.clearHistory();
    const written = [];
    let sentAt = 0;
    // Temperature 0 is greedy decoding: always the most likely next token, so
    // an honest node's draft is what the model itself would write.
    for await (const token of sequence.evaluate(promptTokens(instruction, text), { temperature: 0 })) {
      written.push(token);
      if (model.isEogToken(token) || written.length >= maxNewTokens) break;
      // Someone is watching: send the text so far every quarter of a second.
      if (onText && Date.now() - sentAt >= 250) {
        sentAt = Date.now();
        onText(decode(written));
      }
    }
    return written;
  }

  async function scoreOne(instruction, text, candidate) {
    await sequence.clearHistory();
    const prompt = promptTokens(instruction, text);
    // A token id outside the vocabulary would crash the model. Stand in a
    // harmless one and mark the position as impossible afterwards.
    const valid = candidate.map((token) => Number.isInteger(token) && token >= 0 && token < vocabulary);
    const safe = candidate.map((token, i) => (valid[i] ? token : 0));
    const all = [...prompt, ...safe];
    // Candidate token k is what the model predicts after token (prompt.length - 1 + k).
    const input = all.slice(0, -1).map((token, index) => {
      const k = index - (prompt.length - 1);
      if (k < 0) return token;
      // Ask for the raw scores of the draft's token and of the model's two
      // top choices, plus the total weight needed to turn a raw score into a
      // probability. (`includeTop`, not `includeMax`: the latter does
      // not return the top token.)
      return [token, { generateNext: { logits: { filter: { tokens: [safe[k]], includeTop: 2 } }, totalLogitWeight: true } }];
    });
    const output = await sequence.controlledEvaluate(input);
    const scores = [];
    const margins = [];
    const rivals = [];
    candidate.forEach((_, k) => {
      const next = output[prompt.length - 1 + k]?.next;
      const logits = next?.logits;
      const own = logits?.get(safe[k]);
      if (!valid[k] || own === undefined || !(next.totalLogitWeight > 0)) {
        scores.push(-IMPOSSIBLE);
        margins.push(IMPOSSIBLE);
        rivals.push(-1);
        return;
      }
      let top = -Infinity;
      // The rival is the model's best choice other than the draft's token.
      // Nobody can name it without running the model, so it shows a checker
      // really did the work.
      let rival = -1;
      let rivalScore = -Infinity;
      for (const [token, value] of logits) {
        top = Math.max(top, value);
        if (token !== safe[k] && value > rivalScore) {
          rival = token;
          rivalScore = value;
        }
      }
      rivals.push(rival);
      // totalLogitWeight is the sum of exp(score - top) over the vocabulary,
      // so this is the token's log-probability. Unlike a raw score it does
      // not move if a backend shifts every score at a position by a constant.
      scores.push(Number((own - top - Math.log(next.totalLogitWeight)).toFixed(4)));
      margins.push(Number((top - own).toFixed(4)));
    });
    return { scores, margins, rivals };
  }

  return {
    device: llama.gpu || 'cpu',
    vocabulary,
    promptTokens,

    // `onText(text)`, if given, hears each answer as it is written.
    async write({ texts, instruction, maxNewTokens }, onText) {
      const outputs = [];
      for (const text of texts) outputs.push(await writeOne(instruction, text, maxNewTokens, onText));
      return { outputs, texts: outputs.map(decode) };
    },

    async score({ texts, instruction, candidates }) {
      const scores = [];
      const margins = [];
      const rivals = [];
      for (let i = 0; i < texts.length; i++) {
        const scored = await scoreOne(instruction, texts[i], candidates[i]);
        scores.push(scored.scores);
        margins.push(scored.margins);
        rivals.push(scored.rivals);
      }
      return { scores, margins, rivals, texts: candidates.map((candidate) => decode(candidate.filter((token) => token >= 0 && token < vocabulary))) };
    },

    async dispose() {
      await context.dispose();
      await model.dispose();
    },
  };
}
