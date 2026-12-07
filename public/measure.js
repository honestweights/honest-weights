// The "Measure this machine" page. It shows what a person sees and leaves the
// measuring to crosscheck-engine.js. If that cannot be loaded the page says
// so, and the command-line steps below it still work.
//
// The panel shows one group at a time, chosen by its state:
// checking, unsupported, ready, downloading, measuring, done, failed, stopped.
//
// A finished result is drawn as a dot landing among the others in the record.
// It can be copied as text, or as a link that shows the same result to
// someone else. A shared link is only what its sender's browser said: the
// page says so, because nobody has checked it.

import { POWER_CLASSES, energyOfMeasurement, guessPowerClass } from './cost.js';
import { chartMarkup, csvName, fixed, inWords, percent } from './ledger-view.js';

const $ = (id) => document.getElementById(id);
const panel = $('in-tab');
const params = new URLSearchParams(location.search);
const WORKING = ['downloading', 'measuring'];
const WORDS = {
  checking: 'Checking this computer.',
  ready: 'Not started.',
  downloading: 'Downloading the model.',
  measuring: 'Measuring.',
  done: 'Finished. Your result is below.',
  failed: 'It did not finish.',
  stopped: 'Stopped. The run was discarded and nothing was sent.',
};
const LIMITS = { margin: 3, score: 4, rival: 0.8 };

let state = panel.dataset.state;
let engine = null;
let device = null;
let reference = null;
let canRun = false;

function refresh() {
  const working = WORKING.includes(state);
  $('start').disabled = !canRun || !$('consent').checked || working || state === 'checking';
  $('start').textContent = ['done', 'failed', 'stopped'].includes(state) ? 'Measure again' : 'Start measuring';
  // One filled button on the screen: once there is a result, it is the one that sends it.
  $('start').classList.toggle('quiet', state === 'done');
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

// ---- the result ---------------------------------------------------------------

function ranIn(result) {
  if (result.runtime !== 'browser') return 'The command line';
  return /gpu/i.test(result.device ?? '') ? 'A browser tab, on the graphics chip' : 'A browser tab, on the processor';
}

// The other measurements of the same test, to draw the cluster. None if the
// record cannot be read: the result is then drawn on its own.
async function othersIn(test) {
  try {
    const response = await fetch('ledger.json');
    if (!response.ok) return [];
    return (await response.json()).rows.filter((row) => row.test === test);
  } catch {
    return [];
  }
}

// `how` says where the result came from: 'run' here, 'shared' by link, or
// 'preview' while designing.
async function showResult(result, { label, model, how = 'run' }) {
  const within = Boolean(result.withinLimits);
  const others = await othersIn(result.test);
  $('result-heading').textContent = how === 'run' ? 'Your result' : how === 'shared' ? 'A shared result' : 'A design preview';
  $('result-note').textContent =
    how === 'run'
      ? 'Nothing has been sent.'
      : how === 'shared'
        ? "This is what someone's browser reported. It is not in the record, and nobody has checked it."
        : 'A preview of how a result looks. Nothing was measured on this machine.';
  $('result-figure').textContent = fixed(result.worstMargin);
  $('result-figure').classList.toggle('off', !within);
  $('result-words').textContent =
    `points, on the model's own score, is how far this machine's least likely word sat below the model's first choice. ` +
    (within
      ? "It is within the limits: the other machines would accept this one's work, and it would accept theirs."
      : 'It is outside the limits. That is a finding, not a fault, and exactly what the record needs.');
  $('result-dots').innerHTML = chartMarkup(others, { worstMargin: result.worstMargin, off: !within }, '', result.tamperedMargin);
  $('result-caption').textContent =
    (others.length
      ? `The open dot is this machine. The ${inWords(others.length)} filled ${others.length === 1 ? 'dot is the other measurement' : 'dots are the other measurements'} of the same test in the record. `
      : 'The open dot is this machine. ') +
    `The same answers with one word changed land at about ${Number(result.tamperedMargin).toFixed(1)}. Anything up to ${LIMITS.margin}, the short line, is accepted as honest.`;
  // Where the picture came from: this result, and the record's rows of the same test.
  const data = Object.assign(document.createElement('a'), { href: csvName(result.test), textContent: 'CSV' });
  const method = Object.assign(document.createElement('a'), { href: './#how', textContent: 'Method' });
  $('result-source').replaceChildren(
    `Source: this result${result.measuredAt ? `, measured ${result.measuredAt}` : ''}, and the record's ${others.length} ${others.length === 1 ? 'row' : 'rows'} of test ${result.test}${model ? `, ${model}` : ''}. Licence: AGPL version 3. `,
    data,
    ' · ',
    method,
  );
  $('result-machine').textContent = label || 'This machine';
  $('result-ran').textContent = ranIn(result);
  $('result-model').textContent = model ?? '';
  $('result-worst').textContent = fixed(result.worstMargin);
  $('result-gap').textContent = fixed(result.largestScoreGap);
  $('result-rival').textContent = percent(result.sameRival) ?? 'not recorded';
  $('result-swapped').textContent = fixed(result.tamperedMargin);
  $('result-same').textContent = `${result.identicalDrafts} of ${result.drafts}`;
  // A shared result has nothing to send: only the machine that measured can do that.
  $('result-actions').hidden = how === 'shared';
  $('result-sending').hidden = how === 'shared';
  $('result-copied').textContent = '';
  $('result').hidden = false;
}

// A link that shows this result to someone else. Everything is in the link
// itself: nothing is stored anywhere.
const SHARED = ['test', 'runtime', 'device', 'worstMargin', 'largestScoreGap', 'sameRival', 'identicalDrafts', 'drafts', 'tamperedMargin', 'withinLimits', 'measuredAt'];

function linkFor(result, label, model) {
  const kept = Object.fromEntries(SHARED.map((key) => [key, result[key]]));
  const packed = btoa(unescape(encodeURIComponent(JSON.stringify({ label, model, result: kept }))));
  return `${location.origin}${location.pathname}?r=${packed.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

// Reads a shared link. Anything that is not the right shape is ignored.
function fromLink(packed) {
  try {
    const { label, model, result } = JSON.parse(decodeURIComponent(escape(atob(packed.replace(/-/g, '+').replace(/_/g, '/')))));
    for (const key of ['worstMargin', 'largestScoreGap', 'tamperedMargin', 'identicalDrafts', 'drafts']) {
      if (!Number.isFinite(result[key])) return null;
    }
    if (result.sameRival != null && !Number.isFinite(result.sameRival)) return null;
    return { label: String(label ?? '').slice(0, 80), model: String(model ?? '').slice(0, 80), result };
  } catch {
    return null;
  }
}

async function copy(text, done) {
  const copied = await navigator.clipboard?.writeText(text).then(() => true, () => false);
  $('result-copied').textContent = copied ? done : 'Could not copy from this browser.';
}

// ---- with the engine ----------------------------------------------------------

const labelNow = () => $('label').value.trim() || device?.suggestedLabel || 'This machine';

function describeTime({ low, high }) {
  if (high < 90) return `About ${Math.round(low)} to ${Math.round(high)} seconds`;
  const minutes = (seconds) => Math.max(1, Math.round(seconds / 60));
  return minutes(low) === minutes(high) ? `About ${minutes(high)} minutes` : `About ${minutes(low)} to ${minutes(high)} minutes`;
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
  $('result').hidden = true;
  try {
    const result = await engine.measure({ forceCpu: onProcessor(), onProgress });
    const label = labelNow();
    setState('done');
    await showResult(result, { label, model: modelName() });
    $('result-send').href = engine.submissionUrl(result, label);
    $('result-copy').onclick = () => copy(engine.slipText(result, label), 'Copied.');
    $('result-link').onclick = () => copy(linkFor(result, label, modelName()), 'Link copied. It shows this result to whoever opens it.');
    $('result').scrollIntoView({ block: 'start' });
  } catch (error) {
    // The engine's message is already written for a person to read.
    const what = String(error.message).replace(/[.\s]*$/, '.');
    setState('failed', `${what} Nothing was sent. You can try again, or use the command line below.`);
  }
}

// The engine has no way to be interrupted, so stopping means leaving: loading
// the page afresh ends the work and frees the graphics card at once.
function stop() {
  location.replace(`${location.pathname}?stopped=1`);
}

async function attach() {
  setState('checking');
  try {
    engine = await import('./crosscheck-engine.js');
    [device, reference] = await Promise.all([engine.describeDevice(), engine.loadReference()]);
  } catch (error) {
    setState('unsupported', `The measuring part of this page could not be loaded: ${String(error.message).replace(/[.\s]*$/, '.')}`);
    return;
  }
  showCost();
  $('use-cpu-row').hidden = !device.webgpu;
  $('use-cpu').addEventListener('change', showCost);
  $('label').value = device.suggestedLabel ?? '';
  $('device').textContent = device.webgpu
    ? `${device.renderer ?? device.suggestedLabel ?? 'a graphics card'}, which this page can use`
    : 'no graphics card this browser can use, so it will run on the processor, more slowly';
  $('device-note').textContent = device.mobile ? 'This looks like a phone or tablet. It may run out of memory before it finishes. Nothing is harmed if it does.' : '';
  canRun = true;
  setState(params.has('stopped') ? 'stopped' : 'ready');
  $('start').addEventListener('click', run);
  $('stop').addEventListener('click', stop);
}

$('consent').addEventListener('change', refresh);
refresh();

// ---- looking at each state while designing ------------------------------------
//
// measure.html?preview=measuring shows that state with no engine. The result it
// shows is a real row of the record, and is marked as a preview so that it can
// never pass for a measurement.

const preview = params.get('preview');
const shared = params.get('r');
if (preview) {
  const recorded = {
    test: 'qwen3-4b-q4-native-1',
    runtime: 'native',
    worstMargin: 0.8966,
    largestScoreGap: 0.7178,
    sameRival: 0.9689,
    tamperedMargin: 40.63,
    identicalDrafts: 6,
    drafts: 8,
    withinLimits: true,
  };
  if (preview === 'unsupported') setState('unsupported');
  else {
    canRun = true;
    $('device').textContent = 'a graphics card, which this page can use';
    $('label').value = 'Apple M4';
    $('consent').checked = preview !== 'ready';
    const done = preview === 'done' || preview === 'outside';
    setState(
      done ? 'done' : preview,
      preview === 'failed' ? 'The measurement could not finish: the graphics card ran out of memory. Nothing was sent. You can try again, or use the command line below.' : undefined,
    );
    if (preview === 'downloading') setProgress(0.4);
    if (preview === 'measuring') setProgress();
    if (done) {
      const outside = preview === 'outside';
      showResult({ ...recorded, withinLimits: !outside, worstMargin: outside ? 6.2 : recorded.worstMargin }, { label: 'Apple M4, processor', model: 'Qwen3 4B', how: 'preview' });
    }
  }
} else {
  attach();
  const opened = shared && fromLink(shared);
  if (opened) showResult(opened.result, { label: opened.label, model: opened.model, how: 'shared' });
}
