// The language models a swarm offers.
//
// Two nodes can only check each other if they run the same weights, so every
// entry pins an exact file. A browser node and a native node never serve the
// same entry, because their weight files differ.
//
// `memoryGb` is the weight file plus about 1.5 GB of working room.
// `size` is billions of parameters and orders the models: a job that asks for
// the best available model gets the largest one with enough nodes online.
// `credits` is what a node earns per text for writing an answer and for
// checking one. `tested` says whether that entry has actually been run.

// Qwen3's chat format, with its "think out loud first" mode switched off.
const QWEN3_PROMPT =
  '<|im_start|>system\n{instruction}<|im_end|>\n<|im_start|>user\n{text}<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n';

export const DEFAULT_CATALOGUE = [
  {
    // The swarm's browser model since December 2026: half the download of
    // Qwen3 4B, and measured on its own test on the measuring page
    // (qwen3.5-2b-q4-web-1). Its 4-bit embedding layer has no processor
    // version in the browser's runtime, so it needs a graphics chip.
    id: 'qwen3.5-2b-web',
    name: 'Qwen3.5 2B (browser)',
    runtime: 'browser',
    size: 2,
    source: {
      repo: 'onnx-community/Qwen3.5-2B-ONNX-OPT',
      revision: 'ed446636739bf426e73c5a00714fd8e010d36c21',
      dtype: { embed_tokens: 'q4', decoder_model_merged: 'q4' },
    },
    graphicsOnly: true,
    downloadGb: 1.5,
    memoryGb: 3,
    credits: { write: 4, check: 2 },
    tested: true,
  },
  {
    id: 'qwen3-4b',
    name: 'Qwen3 4B',
    runtime: 'native',
    size: 4,
    source: {
      repo: 'Qwen/Qwen3-4B-GGUF',
      file: 'Qwen3-4B-Q4_K_M.gguf',
      sha256: '7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5',
    },
    downloadGb: 2.5,
    memoryGb: 4,
    promptTemplate: QWEN3_PROMPT,
    credits: { write: 6, check: 2 },
    tested: true,
  },
  {
    id: 'qwen3-8b',
    name: 'Qwen3 8B',
    runtime: 'native',
    size: 8,
    source: {
      repo: 'Qwen/Qwen3-8B-GGUF',
      file: 'Qwen3-8B-Q4_K_M.gguf',
      sha256: 'd98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785',
    },
    downloadGb: 5.0,
    memoryGb: 6.5,
    promptTemplate: QWEN3_PROMPT,
    credits: { write: 12, check: 4 },
    tested: true,
  },
  {
    id: 'qwen3-14b',
    name: 'Qwen3 14B',
    runtime: 'native',
    size: 14,
    source: {
      repo: 'Qwen/Qwen3-14B-GGUF',
      file: 'Qwen3-14B-Q4_K_M.gguf',
      sha256: '500a8806e85ee9c83f3ae08420295592451379b4f8cf2d0f41c15dffeb6b81f0',
    },
    downloadGb: 9.0,
    memoryGb: 10.5,
    promptTemplate: QWEN3_PROMPT,
    credits: { write: 20, check: 7 },
    tested: false,
  },
  {
    id: 'qwen3-32b',
    name: 'Qwen3 32B',
    runtime: 'native',
    size: 32,
    source: {
      repo: 'Qwen/Qwen3-32B-GGUF',
      file: 'Qwen3-32B-Q4_K_M.gguf',
      sha256: 'efd971561896866f0e910cce52761ca77b1b138090c7f15fe284676d57d1f689',
    },
    downloadGb: 19.8,
    memoryGb: 21.5,
    promptTemplate: QWEN3_PROMPT,
    credits: { write: 44, check: 15 },
    tested: false,
  },
];

// Limits for an entry that does not set its own. Measured with Qwen3 4B at
// 4-bit: drafts written on an Apple M4's GPU were re-scored on six other
// machines (see docs/technical.md). The worst honest token sat up to 1.75 below a
// machine's top choice, scores differed from the reference by up to 1.84, and
// machines named the same runner-up token for 94.7% of tokens or more. A
// draft with one token swapped scored about 40.
//   marginTolerance  a draft is accepted if no token is further below the top
//   marginBan        a draft is only held against its writer beyond this
//   scoreTolerance   two checkers agree if no token's scores differ by more
//   rivalAgreement   and they name the same runner-up for this share of tokens
// The browser model (Qwen3.5 2B) uses the same limits, which its own test on
// the measuring page also uses. Until machines of other makers have run that
// test, how well they hold across makers is an informed guess.
export const DEFAULT_TOLERANCES = { marginTolerance: 3, marginBan: 10, scoreTolerance: 4, rivalAgreement: 0.8 };

export class Catalogue {
  constructor(models = DEFAULT_CATALOGUE) {
    this.models = models.map((model) => ({ ...DEFAULT_TOLERANCES, ...model }));
    this.byId = new Map(this.models.map((model) => [model.id, model]));
    if (this.byId.size !== this.models.length) throw new Error('two catalogue models share an id');
  }

  get(id) {
    return this.byId.get(id) ?? null;
  }

  has(id) {
    return this.byId.has(id);
  }

  // The model browser nodes are offered, if there is one.
  get browser() {
    return this.models.find((model) => model.runtime === 'browser') ?? null;
  }

  // Largest first.
  get bySize() {
    return [...this.models].sort((a, b) => b.size - a.size);
  }

  // The largest model that can be served right now. `capable(model)` returns
  // { nodes, trusted }: how many online nodes hold it and how many of those
  // are trusted. A model is servable with one writer plus `checkers` others,
  // or with a single trusted node, whose drafts need no checking.
  best(capable, checkers) {
    for (const model of this.bySize) {
      const { nodes, trusted } = capable(model);
      if (trusted >= 1 || nodes >= checkers + 1) return model;
    }
    // Nothing can be served yet: queue for the model most nodes hold, or
    // failing that the browser model, which anyone can join with.
    const held = this.bySize.filter((model) => capable(model).nodes > 0);
    return held[0] ?? this.browser ?? this.bySize.at(-1);
  }
}
