// The engine behind the "measure this machine" page. A page imports this,
// shows the person what it will cost, and calls measure() when they agree.
//
// Every address here is relative to this file, so the page works whether it is
// served from the root of a site or from a folder.
//
// Nothing leaves the browser. submissionUrl() only builds a link; a result is
// sent to the project when, and only when, the person opens that link and
// submits the form themselves.

const REPOSITORY = 'honestweights/honest-weights';
const here = (file) => new URL(file, import.meta.url);

// The tests a browser can run, each with its own reference file. The first is
// the small model that runs anywhere. The second is the model the swarm runs:
// Qwen3.5-2B, which needs a graphics chip (its compact word table has no
// processor version in the browser's runtime, found 7 December 2026).
export const TESTS = {
  'smollm2-135m-q4-web-1': 'crosscheck-reference.json',
  'qwen3.5-2b-q4-web-1': 'crosscheck-reference-qwen3.5-2b.json',
};
export const DEFAULT_TEST = 'smollm2-135m-q4-web-1';
export const SWARM_TEST = 'qwen3.5-2b-q4-web-1';
const known = (test) => (Object.hasOwn(TESTS, test ?? '') ? test : DEFAULT_TEST);

const referenceFiles = new Map();
function loadReferenceFile(test) {
  const id = known(test);
  if (!referenceFiles.has(id)) {
    referenceFiles.set(
      id,
      fetch(here(`./${TESTS[id]}`)).then((response) => {
        if (!response.ok) throw new Error('The reference drafts could not be loaded.');
        return response.json();
      }),
    );
  }
  return referenceFiles.get(id);
}

// What the test is and what it will cost, for showing before anything starts.
// `items` names what is scored ("summaries", "answers"), and `written` is the
// reference machine's own words, shown while each one is scored.
export async function loadReference(test = DEFAULT_TEST) {
  const reference = await loadReferenceFile(test);
  return {
    test: reference.test,
    model: { repo: reference.model.repo, dtype: reference.model.dtype, downloadMb: reference.model.downloadMb, name: reference.model.name },
    graphicsOnly: Boolean(reference.model.graphicsOnly),
    items: reference.items ?? { one: 'summary', many: 'summaries' },
    drafts: reference.drafts.length,
    tokens: reference.drafts.flat().length,
    limits: reference.limits,
    recordedOn: reference.recordedOn,
    written: reference.written ?? [],
  };
}

// A rough range for how long the measurement takes once the model has
// downloaded, in seconds. From runs on one Apple M4 only: the small model
// took 3 seconds on its graphics chip and 32 on its processor, the swarm's
// model about 30 on the graphics chip. Other machines will differ, so the
// range is wide and should be presented as a guess.
export function estimateSeconds(device, test = DEFAULT_TEST) {
  if (known(test) === SWARM_TEST) return { low: 30, high: 300 };
  return device === 'webgpu' ? { low: 5, high: 60 } : { low: 30, high: 300 };
}

// The graphics card's name as the browser reports it, tidied for people.
// Some browsers hide the chip's real name to resist fingerprinting: Brave
// reports just "Brave" (seen in stage A, 7 December 2026), and others report a
// generic name. Such a name says nothing about the hardware, so it is treated
// as unknown rather than offered as the machine's name.
export function maskedName(name = '') {
  return /^(brave|webkit webgl|generic renderer|disabled|unknown)$/i.test(name.trim()) || name.trim() === '';
}

function rendererName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl?.getExtension('WEBGL_debug_renderer_info');
    const raw = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
    if (!raw) return null;
    // Chromium wraps it: "ANGLE (Vendor, Renderer details, Driver version)".
    const inner = raw.match(/^ANGLE \((.*)\)$/)?.[1];
    let name = inner ? inner.split(', ').slice(1, -1).join(', ') || inner : raw;
    name = name
      .replace(/^ANGLE Metal Renderer: /, '')
      .replace(/ Direct3D\d+.*$/, '')
      .replace(/ \(0x[0-9a-f]+\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    return maskedName(name) ? null : name.slice(0, 80) || null;
  } catch {
    return null;
  }
}

function browserName() {
  const brands = navigator.userAgentData?.brands?.filter((brand) => !/not.?a.?brand/i.test(brand.brand)) ?? [];
  const known = brands.find((brand) => !/chromium/i.test(brand.brand)) ?? brands[0];
  if (known) return `${known.brand} ${known.version}`;
  const agent = navigator.userAgent;
  const match = agent.match(/(Firefox|Edg|Chrome|Version)\/(\d+)/);
  if (!match) return 'unknown browser';
  const name = { Edg: 'Edge', Version: 'Safari' }[match[1]] ?? match[1];
  return `${name} ${match[2]}`;
}

function systemName() {
  const platform = navigator.userAgentData?.platform ?? '';
  const agent = navigator.userAgent;
  if (/android/i.test(platform + agent)) return 'Android';
  if (/iphone|ipad|ipod/i.test(agent)) return 'iOS';
  if (/mac/i.test(platform + agent)) return 'macOS';
  if (/win/i.test(platform + agent)) return 'Windows';
  if (/cros/i.test(platform + agent)) return 'ChromeOS';
  if (/linux/i.test(platform + agent)) return 'Linux';
  return 'unknown system';
}

// The name to suggest for this machine in the record. It must name the part
// that actually does the work: a browser can report its graphics chip (Safari
// says "Apple GPU") and still run the test on the processor, when it offers no
// WebGPU or the person asks for the processor.
export function labelFor({ renderer = null, adapter = null, system = 'unknown system' } = {}, onProcessor = false) {
  if (!onProcessor) return renderer ?? (adapter && `${adapter.vendor} ${adapter.architecture}`.trim()) ?? 'Graphics chip';
  if (/^apple/i.test(renderer ?? '') || /^apple/i.test(adapter?.vendor ?? '')) return 'Apple silicon processor';
  return `${system} processor`;
}

// Does the graphics chip the browser offered look like one built into the
// processor? Laptops often have such a chip as well as a separate graphics
// card, and a web page cannot choose between them: the browser or the system
// decides, and some browsers ignore a page's request for the fast one.
export function looksBuiltIn(name = '') {
  return /^AMD Radeon(\(TM\))? Graphics$/i.test(name.trim()) || /Intel.*\b(UHD|Iris|HD Graphics)\b/i.test(name);
}

// Stage A, 7 December 2026: on an iPhone, Safari closed the tab twice while it
// was scoring ("A problem repeatedly occurred"), running out of memory, while
// an iPad Air (M2) finished and agreed. Until the test fits, iPhones (in any
// browser: they all run on Safari's engine) are told so before anything is
// downloaded. iPads, which can present themselves as Macs, are let through.
export function isIPhone(userAgent = '') {
  return /iphone|ipod/i.test(userAgent);
}

// What this device is, for the check before asking for anything.
export async function describeDevice() {
  let adapter = null;
  if (navigator.gpu) {
    // The same chip the measuring worker will ask for: the fast one, where a
    // laptop has a power-saving chip as well.
    const gpu = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
    if (gpu) adapter = { vendor: gpu.info?.vendor ?? '', architecture: gpu.info?.architecture ?? '' };
  }
  const renderer = rendererName();
  const mobile = navigator.userAgentData?.mobile ?? /android|iphone|ipad|mobile/i.test(navigator.userAgent);
  const iphone = isIPhone(navigator.userAgent);
  return {
    webgpu: Boolean(adapter),
    adapter,
    renderer,
    system: systemName(),
    suggestedLabel: labelFor({ renderer, adapter, system: systemName() }, !adapter),
    mobile,
    iphone,
    memoryGb: navigator.deviceMemory ?? null,
  };
}

// Sixteen words drawn at random from this list make each run's proof
// challenge: 128^16 possibilities, so no answer can be prepared in advance.
const CHALLENGE_WORDS = (
  'apple river stone cloud lamp garden window seven bread music north quiet orange table winter ' +
  'bridge candle forest silver market ladder engine pocket thunder violin harbor pepper meadow ' +
  'rocket canyon velvet saddle lantern pebble falcon copper island marble feather tunnel orchard ' +
  'compass blanket kettle mirror basket parrot helmet ribbon glacier hammer trumpet cabin needle ' +
  'walnut beacon carpet dragon puzzle mustard sailor tiger wizard cookie pillow shadow summer ' +
  'jacket camera butter castle dolphin garlic hollow insect jungle kitten lemon magnet nectar ' +
  'olive planet quilt radish saucer timber umbrella valley wagon yellow zebra anchor biscuit ' +
  'cactus desert eagle fossil giant hazel igloo jelly koala lobster mango noodle oyster panda ' +
  'raven spider tomato whistle acorn bamboo cobalt canoe daisy ember flute gravel honey ivory ' +
  'jasmine kayak linen maple nickel opal prism'
).split(' ');

// Pure, so it can be tested: turns random bytes into a challenge text.
export function challengeFrom(bytes) {
  return Array.from(bytes.slice(0, 16), (byte) => CHALLENGE_WORDS[byte % 128]).join(' ');
}

// A challenge is valid only if it is sixteen words from the list.
export function validChallenge(text) {
  const words = String(text ?? '').split(' ');
  return words.length === 16 && words.every((word) => CHALLENGE_WORDS.slice(0, 128).includes(word));
}

const newChallenge = () => challengeFrom(crypto.getRandomValues(new Uint8Array(16)));

function run(type, { test = DEFAULT_TEST, forceCpu = false, onProgress = () => {}, challenge = null, proof = null } = {}) {
  return loadReferenceFile(test).then(
    (reference) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(here('./crosscheck-worker.js'), { type: 'module' });
        const finish = (settle, value) => {
          worker.terminate();
          settle(value);
        };
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') onProgress({ phase: data.phase, percent: data.percent, detail: data.detail });
          else if (data.type === 'error') finish(reject, new Error(`The measurement could not finish: ${data.message}`));
          else finish(resolve, { reference, ...data });
        };
        // A worker that dies (out of memory is the usual reason) must not leave the page waiting.
        worker.onerror = (event) => finish(reject, new Error(event.message || 'The measurement stopped, most likely out of memory.'));
        worker.postMessage({ type, reference, forceCpu, challenge, proof });
      }),
  );
}

// Measures this machine against the reference. Resolves with the result.
export async function measure(options = {}) {
  const { reference, result } = await run('measure', { ...options, challenge: newChallenge() });
  options.onProgress?.({ phase: 'done' });
  return {
    schema: 1,
    proof: result.proof,
    test: reference.test,
    runtime: 'browser',
    device: result.device,
    adapter: result.adapter,
    renderer: rendererName(),
    browser: browserName(),
    os: systemName(),
    worstMargin: result.worstMargin,
    largestScoreGap: result.largestScoreGap,
    sameRival: result.sameRival,
    identicalDrafts: result.identicalDrafts,
    drafts: result.drafts,
    tokens: result.tokens,
    tamperedMargin: result.tamperedMargin,
    checkMs: result.checkMs,
    writeMs: result.writeMs,
    samePrompt: result.samePrompt,
    sameText: result.sameText,
    withinLimits: result.withinLimits,
    measuredAt: new Date().toISOString().slice(0, 10),
  };
}

// For the maintainer: re-score a submitted result's proof on this machine.
// The proof holds when the submitted answer is what the model writes here
// (every word within the margin limit) and the runner-up words match, by the
// same limits the swarm uses to check strangers.
export async function verifyProof(result, options = {}) {
  const proof = result?.proof;
  if (!proof || !validChallenge(proof.challenge) || !Array.isArray(proof.tokens) || !Array.isArray(proof.rivals) || proof.tokens.length < 4 || proof.tokens.length !== proof.rivals.length) {
    return { holds: false, why: 'This result has no usable proof: it was made before proofs existed, or it has been edited.' };
  }
  // The proof is re-scored with the model of the test it came from.
  const { reference, check } = await run('verify', { ...options, test: result.test, proof });
  const { marginTolerance, rivalAgreement } = reference.limits;
  const holds = check.worstMargin <= marginTolerance && check.sameRival >= rivalAgreement;
  return { holds, ...check, limits: { marginTolerance, rivalAgreement } };
}

// For the maintainer: turn this machine into the reference. Returns the
// contents of a new crosscheck-reference.json.
export async function recordReference(options = {}) {
  const { reference, recorded } = await run('record', options);
  const { device, adapter, ...results } = recorded;
  if (reference.model.graphicsOnly && device !== 'webgpu') throw new Error('This test needs a graphics chip; the reference must be recorded on one.');
  const machine = [device === 'webgpu' ? 'graphics chip' : 'processor', rendererName() ?? adapter?.vendor, browserName(), systemName()].filter(Boolean).join(', ');
  return { ...reference, recordedOn: machine, ...results };
}

const percent = (share) => `${(100 * share).toFixed(1)}%`;

// The slip, as plain text a person can copy anywhere.
export function slipText(result, label) {
  const lines = [
    `MEASURED: ${label || 'an unnamed machine'}`,
    `${result.device === 'webgpu' ? 'Graphics chip' : 'Processor'}, ${result.browser}, ${result.os}, ${result.measuredAt}`,
    '',
    `Honest drafts, worst token ........ ${result.worstMargin} below this machine's top choice`,
    `Largest gap to the reference ...... ${result.largestScoreGap}`,
    `Same runner-up as the reference ... ${percent(result.sameRival)} of ${result.tokens} tokens`,
    `Wrote the same words .............. ${result.identicalDrafts} of ${result.drafts} answers`,
    `One token swapped scored .......... ${result.tamperedMargin}`,
    '',
    result.withinLimits ? 'This machine agrees with the reference machine.' : 'This machine does NOT agree with the reference machine at the current limits.',
    `Test ${result.test}. https://github.com/${REPOSITORY}`,
  ];
  return lines.join('\n');
}

// A link to a pre-filled form on the project's public issue tracker. Opening
// it sends nothing; the person reviews it there and submits it themselves.
export function submissionUrl(result, label) {
  const name = String(label ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 80);
  const parameters = new URLSearchParams({
    template: 'measurement.yml',
    title: `Measurement: ${name || 'unnamed machine'}`,
    hardware: name,
    result: JSON.stringify(result),
  });
  return `https://github.com/${REPOSITORY}/issues/new?${parameters}`;
}
