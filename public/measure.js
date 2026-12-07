// The "Measure this machine" page. It shows what a person sees and leaves the
// measuring to crosscheck-engine.js. If that cannot be loaded the page says
// so, and the command-line steps below it still work.
//
// The panel shows one group at a time, chosen by its state:
// checking, unsupported, ready, downloading, measuring, done, failed, stopped.

import { POWER_CLASSES, energyOfMeasurement, guessPowerClass } from './cost.js';
import { fixed, percent } from './ledger-view.js';

const $ = (id) => document.getElementById(id);
const panel = $('in-tab');
const params = new URLSearchParams(location.search);
const WORKING = ['downloading', 'measuring'];
const WORDS = {
  checking: 'Checking this computer.',
  ready: 'Not started.',
  downloading: 'Downloading the model.',
  measuring: 'Measuring.',
  done: 'Finished. Your slip is below.',
  failed: 'It did not finish.',
  stopped: 'Stopped. The run was discarded and nothing was sent.',
};

let state = panel.dataset.state;
let engine = null;
let device = null;
let reference = null;
let canRun = false;

function refresh() {
  const working = WORKING.includes(state);
  $('start').disabled = !canRun || !$('consent').checked || working || state === 'checking';
  $('start').textContent = ['done', 'failed', 'stopped'].includes(state) ? 'Measure again' : 'Start measuring';
  $('stop').disabled = !working;
  $('consent').disabled = working;
  $('use-cpu').disabled = working;
  $('label').disabled = working;
  $('measure-dot').className = `dot ${working ? 'live' : state === 'failed' ? 'bad' : ''}`.trim();
  if (!working) $('measure-progress').hidden = true;
}

// `words` replaces the usual sentence for that state.
function setState(next, words) {
  state = next;
  panel.dataset.state = next;
  if (next === 'unsupported' && words) $('unsupported-why').textContent = words;
  const sentence = words ?? WORDS[next] ?? '';
  // Only touch the line when it changes, so a screen reader is not interrupted.
  if ($('measure-status').textContent !== sentence) $('measure-status').textContent = sentence;
  refresh();
}

// A number from 0 to 1, or nothing while the amount of work is unknown.
function setProgress(fraction) {
  const bar = $('measure-progress');
  bar.hidden = false;
  if (fraction == null) bar.removeAttribute('value');
  else bar.value = Math.round(fraction * 100);
}

function ranIn(result) {
  if (result.runtime !== 'browser') return 'The command line';
  return /gpu/i.test(result.device ?? '') ? 'Browser tab, graphics chip' : 'Browser tab, processor';
}

// The slip. It takes a result from the engine, or a row as the command line
// prints it, where the same figures have slightly different names.
function showSlip(result, { label, model, kind, intro, heading, actions = false } = {}) {
  const within = result.withinLimits ?? result.withinTolerance;
  const [same, of] =
    typeof result.identicalDrafts === 'string' ? result.identicalDrafts.split('/') : [result.identicalDrafts, result.drafts];
  $('slip-kind').textContent = kind ?? 'Measuring slip';
  $('slip-intro').textContent = intro ?? 'This is your machine. Nothing has been sent.';
  $('slip-heading').textContent = heading ?? 'Your slip.';
  $('slip-machine').textContent = label || result.machine || 'This machine';
  $('slip-ran').textContent = ranIn(result);
  $('slip-model').textContent = model ?? result.model ?? '';
  $('slip-worst').textContent = fixed(result.worstMargin, 2);
  $('slip-gap').textContent = fixed(result.largestScoreGap, 2);
  $('slip-rival').textContent = percent(result.sameRival);
  $('slip-swapped').textContent = fixed(result.tamperedMargin, 1);
  $('slip-same').textContent = `${same} of ${of}`;
  const verdict = $('slip-verdict');
  verdict.className = `tag ${within ? 'complete' : 'outside'}`;
  verdict.textContent = within ? 'Within the limits' : 'Outside the limits';
  $('slip-note').textContent = within
    ? "Within the limits means the other machines would accept this one's work, and it would accept theirs."
    : 'Outside the limits. That is a finding, not a fault: it is exactly what the record needs.';
  $('slip-actions').hidden = !actions;
  $('slip-sending').hidden = !actions;
  $('slip-copied').textContent = '';
}

// ---- with an engine -------------------------------------------------------

const labelNow = () => $('label').value.trim() || device?.suggestedLabel || 'This machine';

function describeTime({ low, high }) {
  if (high < 90) return `About ${Math.round(low)} to ${Math.round(high)} seconds`;
  const minutes = (seconds) => Math.max(1, Math.round(seconds / 60));
  return minutes(low) === minutes(high) ? `About ${minutes(high)} minutes` : `About ${minutes(low)} to ${minutes(high)} minutes`;
}

// Progress arrives many times a second. The sentence only changes every ten
// per cent, so it can be read aloud without tripping over itself.
function onProgress({ phase, percent: done }) {
  if (phase === 'download') {
    const tens = done == null ? null : Math.floor(done / 10) * 10;
    setState('downloading', tens == null ? 'Downloading the model.' : `Downloading the model: ${tens}%.`);
    setProgress(done == null ? undefined : done / 100);
  } else if (phase === 'load') {
    setState('measuring', 'Loading the model.');
    setProgress();
  } else if (phase === 'check') {
    setState('measuring', 'Scoring the reference answers.');
    setProgress();
  } else if (phase === 'write') {
    setState('measuring', 'Writing its own answers, to compare.');
    setProgress();
  }
}

async function run() {
  setState('downloading', 'Starting.');
  setProgress();
  try {
    const result = await engine.measure({ forceCpu: onProcessor(), onProgress });
    const label = labelNow();
    setState('done');
    showSlip(result, { label, model: modelName(), actions: true });
    $('slip-send').href = engine.submissionUrl(result, label);
    $('slip-copy').onclick = async () => {
      const copied = await navigator.clipboard?.writeText(engine.slipText(result, label)).then(() => true, () => false);
      $('slip-copied').textContent = copied ? 'Copied.' : 'Could not copy from this browser. Use the button above instead.';
    };
    $('slip').scrollIntoView({ block: 'nearest' });
  } catch (error) {
    // The engine's message is already written for a person to read.
    const what = String(error.message).replace(/[.\s]*$/, '.');
    setState('failed', `${what} Nothing was sent. You can try again, or use the command line below.`);
  }
}

// The engine has no way to be interrupted, so stopping means leaving: loading
// the page afresh ends the work and frees the graphics card at once.
function stop() {
  location.replace(`${location.pathname}?stopped=1#in-tab`);
}

// "HuggingFaceTB/SmolLM2-135M-Instruct" is shown as "SmolLM2-135M-Instruct".
const modelName = () => reference.model.repo.split('/').pop();

// The processor is used when there is no graphics card the browser can use,
// or when the person asks for it.
const onProcessor = () => !device.webgpu || $('use-cpu').checked;

// What it will cost, shown before anything is asked for. It depends on
// whether the graphics card or the processor does the work.
function showCost() {
  const megabytes = reference.model.downloadMb;
  $('cost-download').textContent = megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${megabytes} MB`;
  const estimate = engine.estimateSeconds(onProcessor() ? 'wasm' : 'webgpu');
  $('cost-time').textContent = describeTime(estimate);
  const powerClass = guessPowerClass(device.renderer, { mobile: device.mobile });
  const { wattHours } = energyOfMeasurement({ powerClass, seconds: estimate.high });
  const kind = POWER_CLASSES.find((entry) => entry.id === powerClass).name;
  $('cost-energy').textContent = `at most about ${wattHours.high} watt-hours`;
  $('cost-energy-note').textContent =
    `, if this is ${kind.charAt(0).toLowerCase()}${kind.slice(1)}. A rough guide from published power figures, not a measurement of your machine. Expect the fans to spin up.`;
}

async function attach() {
  setState('checking');
  try {
    engine = await import('./crosscheck-engine.js');
    [device, reference] = await Promise.all([engine.describeDevice(), engine.loadReference()]);
  } catch (error) {
    setState('unsupported', `The measuring part of this page could not be loaded: ${error.message}`);
    return;
  }
  showCost();
  $('use-cpu-row').hidden = !device.webgpu;
  $('use-cpu').addEventListener('change', showCost);
  $('label').value = device.suggestedLabel ?? '';
  $('device').textContent = device.webgpu
    ? `${device.renderer ?? device.suggestedLabel ?? 'Graphics card'}: can be used`
    : 'No graphics card this browser can use. It will run on the processor, more slowly.';
  $('device-note').textContent = device.mobile
    ? 'This looks like a phone or tablet. It may run out of memory before it finishes. Nothing is harmed if it does.'
    : '';
  canRun = true;
  setState(params.has('stopped') ? 'stopped' : 'ready');
  $('start').addEventListener('click', run);
  $('stop').addEventListener('click', stop);
}

$('consent').addEventListener('change', refresh);
refresh();

// ---- looking at each state while designing --------------------------------
//
// measure.html?preview=measuring shows that state with no engine. The slip it
// shows is a real row of the record, and is marked as a preview so that it can
// never pass for a measurement.

const preview = params.get('preview');
if (preview) {
  const recorded = {
    machine: 'Apple M4, processor only',
    worstMargin: 0.9,
    largestScoreGap: 0.72,
    sameRival: 0.969,
    tamperedMargin: 40.6,
    identicalDrafts: '6/8',
    withinTolerance: true,
  };
  if (preview === 'unsupported') setState('unsupported');
  else {
    canRun = true;
    $('device').textContent = 'Graphics card: can be used';
    $('label').value = 'Apple M4, processor only';
    $('consent').checked = preview !== 'ready';
    const slip = preview === 'done' || preview === 'outside';
    setState(
      slip ? 'done' : preview,
      preview === 'failed' ? 'It did not finish: the graphics card ran out of memory. Close other tabs and try again, or use the command line.' : undefined,
    );
    if (preview === 'downloading') setProgress(0.4);
    if (preview === 'measuring') setProgress();
    if (slip) {
      showSlip(
        { ...recorded, withinTolerance: preview === 'done' },
        {
          model: 'Qwen3 4B',
          kind: 'Design preview · not a real result',
          intro: 'A preview of how a finished slip looks. Nothing was measured on this machine.',
          actions: true,
        },
      );
    }
  }
} else {
  attach();
}
