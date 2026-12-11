// The "Measure this machine" page. It shows what a person sees and leaves the
// measuring to crosscheck-engine.js. If that cannot be loaded the page says
// so, and the command-line steps below it still work.
//
// The panel shows one group at a time, chosen by its state:
// checking, unsupported, ready, downloading, measuring, done, failed, stopped.
//
// While it works, the page lists the real steps as they happen: checking the
// computer, downloading the model, loading it, scoring each summary, writing
// its own. Nothing is slowed down or sped up for show.
//
// A finished result is said in plain words first, then drawn as an open ring
// landing among the others in the record. It can be copied as a few lines of
// text, saved as a picture, or copied as a link that shows the same result to
// someone else. A shared link is only what its sender's browser said: the
// page says so, because nobody has checked it.

import { POWER_CLASSES, energyOfMeasurement, guessPowerClass } from './cost.js';
import { CHARTS, askFor, chartMarkup, coverage, csvName, fixed, inWords, percent, placeDots, shareText } from './ledger-view.js';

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
// Whether the browser already holds the model, and whether a run was begun
// here and never finished. Together they change one line and one button.
let stored = false;
let unfinished = false;
// The texts being scored, as the reference machine wrote them, to show each
// one while it is scored. Empty if they cannot be read: the step then says
// only which one it is on.
let written = [];

// Which test this page runs: the swarm's own model, which is the one the
// record needs, whenever the browser can use a graphics chip (WebGPU); the
// small model, which runs on any computer, otherwise or when asked for with
// ?test=smollm2-135m-q4-web-1. What is scored is called by its name in that
// test: summaries in one, answers in the other.
const SWARM_TEST = 'qwen3.5-2b-q4-web-1';
const SMALL_TEST = 'smollm2-135m-q4-web-1';
const askedFor = params.get('test');
const chosenTest = askedFor === SWARM_TEST || (askedFor !== SMALL_TEST && 'gpu' in navigator) ? SWARM_TEST : undefined;
const items = () => reference?.items ?? { one: 'summary', many: 'summaries' };
const aOne = () => `${/^[aeiou]/i.test(items().one) ? 'an' : 'a'} ${items().one}`;
const swarmModel = Boolean(chosenTest);
$('lede-small').hidden = swarmModel;
$('lede-swarm').hidden = !swarmModel;
$('to-swarm').hidden = swarmModel;
$('to-small').hidden = !swarmModel;

// What this browser remembers between visits: that a run was begun, and what
// was sent to the record. Nothing else, and nothing leaves the browser.
const memory = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Storage can be switched off. The page works without it.
    }
  },
  drop(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // As above.
    }
  },
};
const BEGUN = 'measure:begun';
const SENT = 'measure:sent';

function refresh() {
  const working = WORKING.includes(state);
  const resume = unfinished && stored && !working && state !== 'done';
  $('start').disabled = !canRun || !$('consent').checked || working || state === 'checking';
  $('start').textContent = resume ? 'Finish your run' : ['done', 'failed', 'stopped'].includes(state) ? 'Measure again' : 'Start measuring';
  $('resume').hidden = !resume;
  // One filled button on the screen: once there is a result, it is the one that sends it.
  $('start').classList.toggle('quiet', state === 'done');
  $('stop').disabled = !working;
  $('consent').disabled = working;
  $('use-cpu').disabled = working;
  $('label').disabled = working;
  $('measure-dot').className = `dot ${working ? 'live' : state === 'failed' ? 'bad' : ''}`.trim();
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

// ---- the steps ----------------------------------------------------------------

const STAGES = ['check', 'download', 'load', 'score', 'write', 'change'];

// Marks the steps before `name` as finished and `name` as under way. With
// `waiting`, `name` is the next step and nothing is under way. 'end' finishes all.
function setStage(name, { waiting = false } = {}) {
  const at = name === 'end' ? STAGES.length : STAGES.indexOf(name);
  STAGES.forEach((stage, index) => {
    const item = $(`stage-${stage}`);
    const now = index === at && !waiting;
    item.className = index < at ? 'done' : now ? 'now' : '';
    if (now) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
}

function stageText(stage, text) {
  const place = $(`stage-${stage}`).firstElementChild;
  if (place.textContent !== text) place.textContent = text;
}

const megabytes = (count) => (count >= 1000 ? `${(count / 1000).toFixed(1)} GB` : `${Math.round(count)} MB`);

// The steps as they stand before a run: what will be done, and how much of it.
function stagesBefore({ downloadMb, summaries }) {
  stageText('check', 'Checked this computer');
  stageText('download', stored ? 'The model is already downloaded' : `Download the model: ${megabytes(downloadMb)}`);
  stageText('load', 'Load it');
  const { many } = items();
  stageText('score', `Score ${inWords(summaries)} ${many}, one word at a time`);
  // One of them, so that it is plain what will be scored.
  $('stage-score-words').textContent = written[0] ? `One of the ${many}: \u201c${written[0]}\u201d` : '';
  stageText('write', `Write ${inWords(summaries)} ${many} of its own, to compare`);
  stageText('change', `Change one word in ${aOne()}, to see how far that lands`);
  setStage(stored ? 'load' : 'download', { waiting: true });
}

// Whether this browser already holds the model's weights. It only looks at
// what the browser has kept; it asks nothing of the network.
async function modelStored(repo) {
  try {
    for (const name of await caches.keys()) {
      const kept = await (await caches.open(name)).keys();
      if (kept.some((request) => request.url.includes(repo) && request.url.includes('.onnx'))) return true;
    }
  } catch {
    // No access to the browser's storage: treat it as not downloaded.
  }
  return false;
}

// The record, for the dots, the coverage panel and the ask. Nothing if it
// cannot be read: a result is then drawn on its own.
let ledgerOnce = null;
function readLedger() {
  ledgerOnce ??= fetch('ledger.json')
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null);
  return ledgerOnce;
}

const othersIn = async (test) => ((await readLedger())?.rows ?? []).filter((row) => row.test === test);

// Draws a chart at both of its widths.
function draw(id, rows, yours, swapped = null) {
  $(id).innerHTML = chartMarkup(rows, yours, '', swapped, CHARTS.wide);
  $(`${id}-narrow`).innerHTML = chartMarkup(rows, yours, '', swapped, CHARTS.narrow);
}

// The chart as it stands before a result: the record's dots for this test,
// and a dashed ring for this computer, not yet placed anywhere on the line.
async function showWaiting(test) {
  const others = await othersIn(test);
  draw('waiting-dots', others, { waiting: true });
  $('waiting-caption').textContent =
    'The dashed ring is this computer. It lands on the line when the run finishes. ' +
    (others.length
      ? `The ${inWords(others.length)} filled ${others.length === 1 ? 'dot is the result' : 'dots are the results'} of this test already in the record, and the one far away is what one changed word looks like.`
      : 'No result of this test is in the record yet.');
}

// The parts of the page that come from the record: what it covers, and a
// thank-you if a result sent from this browser has since been accepted.
async function showRecord() {
  const ledger = await readLedger();
  if (!ledger) return;
  $('coverage').innerHTML = coverage(ledger, '');
  const sent = memory.get(SENT);
  const row = sent && ledger.rows.find((entry) => entry.test === sent.test && entry.label === sent.label && entry.source?.type === 'issue');
  if (row) {
    $('accepted').textContent = `Your result is in the record now${row.by ? `. Thank you, ${row.by}.` : '. Thank you.'}`;
    $('accepted').hidden = false;
  }
}

// ---- the result ---------------------------------------------------------------

function ranIn(result) {
  if (result.runtime !== 'browser') return 'The command line';
  return /gpu/i.test(result.device ?? '') ? 'A browser tab, on the graphics chip' : 'A browser tab, on the processor';
}

// The finding in plain words. It is said before any number.
// A shared result is named by the label its link carries.
function verdict(result, others, mine, name = '') {
  const who = mine ? 'Your machine' : name || 'This machine';
  if (!result.withinLimits) return `${who} lands outside the honest cluster.`;
  return others.length ? `${who} agrees with the others.` : `${who} agrees with the reference machine.`;
}

// `how` says where the result came from: 'run' here, 'shared' by link, or
// 'preview' while designing.
async function showResult(result, { label, model, how = 'run' }) {
  const within = Boolean(result.withinLimits);
  const others = await othersIn(result.test);
  $('result-heading').textContent = how === 'run' ? 'Your result' : how === 'shared' ? 'A shared result' : 'A design preview';
  $('result-verdict').textContent = verdict(result, others, how === 'run', how === 'shared' ? label : '');
  $('result-verdict').classList.toggle('off', !within);
  $('result-words').textContent =
    `Its least likely word sat ${fixed(result.worstMargin)} points below the model's own first choice. Up to ${LIMITS.margin} points is accepted as honest. ` +
    (within ? 'The other machines would accept its work, and it would accept theirs.' : 'That is a finding, not a fault, and exactly what the record needs.');
  $('result-note').textContent =
    how === 'run'
      ? 'Nothing has been sent.'
      : how === 'shared'
        ? "This is what someone's browser reported. It is not in the record, and nobody has checked it."
        : 'A preview of how a result looks. Nothing was measured on this machine.';
  draw('result-dots', others, { worstMargin: result.worstMargin, off: !within }, result.tamperedMargin);
  // Like with like: only results of the same test, and how many there are.
  $('result-caption').textContent =
    (others.length
      ? `The open ring is this machine. The ${inWords(others.length)} filled ${others.length === 1 ? 'dot is the other result' : 'dots are the other results'} in the record of the same test: the same model and the same texts. `
      : 'The open ring is this machine. No other result of this test is in the record yet. ') +
    `One changed word lands at about ${Number(result.tamperedMargin).toFixed(1)}.`;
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
  // ...and the person it was sent to gets one next step instead: their own.
  $('result-yours').hidden = how !== 'shared';
  $('result-copied').textContent = '';
  // One ask, made from what the record lacks today. None if it lacks nothing.
  const ask = how === 'shared' ? '' : askFor((await readLedger()) ?? {});
  $('result-ask').textContent = ask;
  $('result-ask').hidden = !ask;
  $('result').hidden = false;
  return others;
}

// Brings the result into view and moves focus to its heading, so that a
// screen reader announces it and the keyboard carries on from there.
function showFirst() {
  $('result').scrollIntoView({ block: 'start' });
  $('result-heading').focus({ preventScroll: true });
}

// A link that shows this result to someone else. Everything is in the link
// itself: nothing is stored anywhere.
const SHARED = ['test', 'runtime', 'device', 'worstMargin', 'largestScoreGap', 'sameRival', 'identicalDrafts', 'drafts', 'tamperedMargin', 'withinLimits', 'measuredAt', 'proof'];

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

// The result as a picture, drawn in this browser and saved as a file. Nothing
// is uploaded. It is the same chart: the record's dots, the changed word, and
// this machine's ring. It says that nobody has checked it, because nobody has.
async function savePicture(result, label, others) {
  const style = getComputedStyle(document.documentElement);
  const token = (name) => style.getPropertyValue(name).trim();
  const [bg, ink, muted, rule, accent] = ['--bg', '--text', '--muted', '--rule', '--accent'].map(token);
  const [serif, sans, mono] = ['--serif', '--sans', '--mono'].map(token);
  const name = token('--name').replace(/^['"]|['"]$/g, '').replace(/\\(.)/g, '$1');
  await Promise.all([`500 68px ${serif}`, `600 30px ${sans}`, `400 22px ${mono}`].map((font) => document.fonts.load(font).catch(() => null)));

  const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 630 });
  const pen = canvas.getContext('2d');
  const disc = (x, y, radius, fill, stroke) => {
    pen.beginPath();
    pen.arc(x, y, radius, 0, 2 * Math.PI);
    if (fill) pen.fillStyle = fill;
    if (fill) pen.fill();
    if (stroke) pen.strokeStyle = stroke;
    if (stroke) pen.stroke();
  };
  pen.fillStyle = bg;
  pen.fillRect(0, 0, 1200, 630);

  // The mark and the name.
  [84, 110].forEach((x) => disc(x, 78, 9, ink));
  disc(158, 78, 9, accent);
  pen.fillStyle = ink;
  pen.font = `600 30px ${sans}`;
  pen.fillText(name, 188, 88);

  // The finding, in the machine's own name, wrapped to the width.
  const within = Boolean(result.withinLimits);
  const sentence = `${label || 'This machine'} ${within ? 'agrees with the others.' : 'lands outside the honest cluster.'}`;
  pen.font = `500 68px ${serif}`;
  pen.fillStyle = within ? ink : accent;
  const lines = [''];
  for (const word of sentence.split(/\s+/)) {
    const longer = `${lines.at(-1)} ${word}`.trim();
    if (pen.measureText(longer).width <= 1040 || !lines.at(-1)) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  lines.slice(0, 3).forEach((line, index) => pen.fillText(line, 80, 200 + 76 * index));

  // The chart.
  const shape = { left: 92, right: 1108, line: 462, radius: 8 };
  const across = (value) => placeDots([value], shape)[0].x;
  pen.lineWidth = 2;
  pen.strokeStyle = rule;
  pen.beginPath();
  pen.moveTo(80, shape.line);
  pen.lineTo(1120, shape.line);
  pen.stroke();
  const placed = placeDots([...others.map((row) => row.worstMargin), result.worstMargin], shape);
  const mine = placed.pop();
  placed.forEach((dot) => disc(dot.x, dot.y, shape.radius, ink));
  disc(across(result.tamperedMargin), shape.line, shape.radius, accent);
  pen.lineWidth = 3.5;
  disc(mine.x, mine.y, shape.radius + 1, bg, within ? ink : accent);
  pen.font = `400 22px ${mono}`;
  if ('fontStretch' in pen) pen.fontStretch = 'semi-condensed';
  pen.fillStyle = muted;
  pen.textAlign = 'center';
  [0, 10, 20, 30, 40].forEach((value) => pen.fillText(String(value), across(value), shape.line + 50));

  // What the picture shows, and that nobody has checked it.
  pen.textAlign = 'left';
  if ('fontStretch' in pen) pen.fontStretch = 'normal';
  pen.font = `400 24px ${sans}`;
  const count = others.length;
  pen.fillText(
    `The ring is this machine, at ${fixed(result.worstMargin)}. ${count ? `The ${inWords(count)} filled ${count === 1 ? 'dot is' : 'dots are'} the record. ` : ''}One changed word lands at ${Number(result.tamperedMargin).toFixed(1)}.`,
    80,
    566,
  );
  pen.fillText('As reported by the browser that measured it. Nobody has checked it.', 80, 600);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('no picture');
  const link = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `${String(label || 'result').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'result'}-result.png`,
  });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

// What can be done with a result once it is on the page.
function offer(result, label, model, others) {
  // The text carries the link to this exact result, not just to the page, so
  // whoever receives it sees the result, and a friend who sends it back has
  // sent every figure the record needs (first found in stage A, 7 Dec 2026).
  $('result-copy').onclick = () => {
    const url = location.protocol === 'https:' ? linkFor(result, label, model) : '';
    copy(
      shareText({ label, result, url }),
      url ? 'Copied as text: the machine, where it landed, and a link to this result.' : 'Copied as text: the machine and where it landed.',
    );
  };
  $('result-link').onclick = () => copy(linkFor(result, label, model), 'Link copied. It shows this result to whoever opens it.');
  $('result-picture').onclick = () =>
    savePicture(result, label, others).then(
      () => ($('result-copied').textContent = 'Picture saved to your downloads. It was drawn in this browser; nothing was uploaded.'),
      () => ($('result-copied').textContent = 'Could not make a picture in this browser.'),
    );
  // The device's own share menu, where there is one: the same text, with a
  // link that opens this result. Closing the menu is not an error.
  $('result-share').hidden = typeof navigator.share !== 'function';
  $('result-share').onclick = () =>
    navigator.share({ text: shareText({ label, result }), url: linkFor(result, label, model) }).then(
      () => ($('result-copied').textContent = ''),
      (error) => ($('result-copied').textContent = error?.name === 'AbortError' ? '' : 'Could not open this device\'s share menu.'),
    );
}

// ---- with the engine ----------------------------------------------------------

const labelNow = () => $('label').value.trim() || device?.suggestedLabel || 'This machine';

function describeTime({ low, high }) {
  if (high < 90) return `About ${Math.round(low)} to ${Math.round(high)} seconds`;
  const minutes = (seconds) => Math.max(1, Math.round(seconds / 60));
  return minutes(low) === minutes(high) ? `About ${minutes(high)} minutes` : `About ${minutes(low)} to ${minutes(high)} minutes`;
}

// "HuggingFaceTB/SmolLM2-135M-Instruct" is shown as "SmolLM2-135M-Instruct".
const modelName = () => reference.model.name ?? reference.model.repo.split('/').pop();

// The processor is used when there is no graphics card the browser can use,
// or when the person asks for it.
const onProcessor = () => !device.webgpu || $('use-cpu').checked;

// What it will cost, shown before anything is asked for. It depends on
// whether the graphics card or the processor does the work.
function showCost() {
  const megabytes = reference.model.downloadMb;
  $('cost-download').textContent = megabytes >= 1000 ? `${(megabytes / 1000).toFixed(1)} GB` : `${megabytes} MB`;
  const estimate = engine.estimateSeconds(onProcessor() ? 'wasm' : 'webgpu', reference.test);
  $('cost-time').textContent = describeTime(estimate);
  const powerClass = guessPowerClass(device.renderer, { mobile: device.mobile });
  const { wattHours } = energyOfMeasurement({ powerClass, seconds: estimate.high });
  const kind = POWER_CLASSES.find((entry) => entry.id === powerClass).name;
  $('cost-energy').textContent = `at most about ${wattHours.high} watt-hours`;
  $('cost-energy-note').textContent =
    `, if this is ${kind.charAt(0).toLowerCase()}${kind.slice(1)}. A rough guide from published power figures, not a measurement of your machine. Expect the fans to spin up.`;
}

// Progress arrives many times a second. Each step's own line follows it
// closely. The sentence read aloud by a screen reader changes far less often,
// so it does not trip over itself.
let sawDownload = false;
function onProgress({ phase, percent: done }) {
  const total = reference.model.downloadMb;
  const summaries = reference.drafts;
  // Scoring and writing report how many are finished; the next one is under way.
  const current = Math.min(summaries, Math.floor(((done ?? 0) * summaries) / 100 + 1e-6) + 1);
  if (phase === 'download') {
    sawDownload = true;
    setStage('download');
    if (stored) {
      stageText('download', "Reading the model from this browser's storage");
      setState('downloading', 'Reading the model from storage.');
    } else {
      stageText('download', done == null ? 'Downloading the model' : `Downloading the model: ${Math.round((done * total) / 100)} of ${megabytes(total)}`);
      setState('downloading', done == null ? 'Downloading the model.' : `Downloading the model: ${Math.floor(done / 10) * 10}%.`);
    }
  } else if (phase === 'load') {
    stageText('download', stored ? 'The model was already downloaded' : sawDownload ? `Downloaded the model: ${megabytes(total)}` : 'The model was ready');
    stageText('load', 'Loading it');
    setStage('load');
    setState('measuring', 'Loading the model.');
  } else if (phase === 'check' && done >= 100) {
    // The last summary is scored, and the machine goes straight on to writing.
    onProgress({ phase: 'write', percent: 0 });
  } else if (phase === 'write' && done >= 100) {
    stageText('write', `Wrote ${inWords(summaries)} ${items().many} of its own`);
    stageText('change', `Changing one word in ${aOne()}, to see how far that lands`);
    setStage('change');
  } else if (phase === 'check') {
    stageText('load', 'Loaded it');
    stageText('score', `Scoring ${items().one} ${current} of ${summaries}`);
    // The words being scored at this moment, as the reference machine wrote them.
    const words = written[current - 1] ? `Scoring now: \u201c${written[current - 1]}\u201d` : '';
    if ($('stage-score-words').textContent !== words) $('stage-score-words').textContent = words;
    setStage('score');
    setState('measuring', `Scoring the ${items().many}.`);
  } else if (phase === 'write') {
    stageText('score', `Scored ${inWords(summaries)} ${items().many}`);
    $('stage-score-words').textContent = '';
    stageText('write', `Writing its own ${items().one} ${current} of ${summaries}`);
    setStage('write');
    setState('measuring', `Writing its own ${items().many}, to compare.`);
  }
}

async function run() {
  sawDownload = false;
  setState('downloading', 'Starting.');
  stagesBefore({ downloadMb: reference.model.downloadMb, summaries: reference.drafts });
  setStage('download');
  stageText('download', stored ? "Reading the model from this browser's storage" : 'Downloading the model');
  $('result').hidden = true;
  // Remembered until it finishes, so that coming back can offer to finish it.
  memory.set(BEGUN, { test: reference.test });
  try {
    const result = await engine.measure({ test: reference.test, forceCpu: onProcessor(), onProgress });
    const label = labelNow();
    memory.drop(BEGUN);
    unfinished = false;
    stored = true;
    stageText('change', `Changed one word in ${aOne()} and scored it`);
    $('stage-score-words').textContent = '';
    setStage('end');
    setState('done');
    const others = await showResult(result, { label, model: modelName() });
    $('result-send').href = engine.submissionUrl(result, label);
    // Remembered so that a later visit can say when the row has been accepted.
    $('result-send').onclick = () => memory.set(SENT, { test: result.test, label });
    offer(result, label, modelName(), others);
    showFirst();
  } catch (error) {
    // The engine's message is already written for a person to read.
    const what = String(error.message).replace(/[.\s]*$/, '.');
    memory.drop(BEGUN);
    unfinished = false;
    stored = await modelStored(reference.model.repo);
    stagesBefore({ downloadMb: reference.model.downloadMb, summaries: reference.drafts });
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
    [device, reference] = await Promise.all([engine.describeDevice(), engine.loadReference(chosenTest)]);
  } catch (error) {
    setState('unsupported', `The measuring part of this page could not be loaded: ${String(error.message).replace(/[.\s]*$/, '.')}`);
    return;
  }
  // ?try=1 lets a tester run it anyway, to find out whether a device that is
  // held back (so far only iPhones) really cannot cope.
  if (device.iphone && !params.has('try')) {
    setState(
      'unsupported',
      'This test does not fit on an iPhone yet. In testing, the browser closed the page while it was scoring, because it ran out of memory. Nothing was harmed and nothing was sent. An iPad, laptop or desktop computer can run it.',
    );
    return;
  }
  // The swarm's model needs a graphics chip: there is no processor version of it in a browser.
  if (reference.graphicsOnly && !device.webgpu) {
    setState(
      'unsupported',
      "The swarm's model needs a graphics chip this browser can use, and none was found. The small model runs on any computer: use the link above.",
    );
    return;
  }
  stored = await modelStored(reference.model.repo);
  // Shown as plain words: the swarm's model writes Markdown, such as **bold**.
  written = reference.written.map((text) => text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim());
  unfinished = memory.get(BEGUN)?.test === reference.test;
  showCost();
  stagesBefore({ downloadMb: reference.model.downloadMb, summaries: reference.drafts });
  showWaiting(reference.test);
  $('use-cpu-row').hidden = !device.webgpu || reference.graphicsOnly;
  // Suggest a name for the part that will do the work, and follow the
  // "use the processor" switch unless the person has typed their own name.
  let suggested = engine.labelFor(device, onProcessor());
  $('label').value = suggested;
  $('use-cpu').addEventListener('change', () => {
    showCost();
    if ($('label').value.trim() === suggested) $('label').value = suggested = engine.labelFor(device, onProcessor());
  });
  $('device').textContent = device.webgpu
    ? `${device.renderer ?? device.suggestedLabel ?? 'a graphics card'}, which this page can use`
    : 'no graphics card this browser can use, so it will run on the processor, more slowly';
  const builtIn = device.webgpu && device.system === 'Windows' && engine.looksBuiltIn(device.renderer ?? '');
  $('device-note').textContent = device.mobile
    ? 'This looks like a phone or tablet. It may run out of memory before it finishes. Nothing is harmed if it does.'
    : builtIn
      ? 'That is the graphics built into the processor. If this computer also has a separate graphics card, a web page cannot choose it. You can try Windows Settings, then System, Display, Graphics: set your browser to High performance, restart it and reload this page. On a desktop, check the screen is plugged into the graphics card, not the motherboard. On some computers even that does not change it. This built-in chip is worth measuring too.'
      : '';
  canRun = true;
  setState(params.has('stopped') ? 'stopped' : 'ready');
  $('start').addEventListener('click', run);
  $('stop').addEventListener('click', stop);
}

$('consent').addEventListener('change', refresh);
refresh();

// ---- looking at each state while designing ------------------------------------
//
// measure.html?preview=measuring shows that state with no engine, by handing
// the page the same progress messages a real run sends. The result it shows is
// a real row of the record, and is marked as a preview so that it can never
// pass for a measurement. preview=returning shows the page as someone finds it
// who left a run unfinished.

const preview = params.get('preview');
const shared = params.get('r');
showRecord();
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
    // The same file the engine reads, in the shape the engine hands to this page.
    const file = await fetch('crosscheck-reference.json').then((response) => response.json());
    reference = { test: file.test, model: file.model, drafts: file.drafts.length };
    written = file.written ?? [];
    canRun = true;
    $('device').textContent = 'a graphics card, which this page can use';
    $('label').value = 'Apple M4';
    $('consent').checked = !['ready', 'returning'].includes(preview);
    const done = preview === 'done' || preview === 'outside';
    if (preview === 'returning') stored = unfinished = true;
    stagesBefore({ downloadMb: reference.model.downloadMb, summaries: reference.drafts });
    showWaiting(reference.test);
    setState(
      done ? 'done' : preview === 'returning' ? 'ready' : preview,
      preview === 'failed' ? 'The measurement could not finish: the graphics card ran out of memory. Nothing was sent. You can try again, or use the command line below.' : undefined,
    );
    if (preview === 'downloading') onProgress({ phase: 'download', percent: 34.6 });
    if (preview === 'measuring') [['download', 100], ['load'], ['check', 25]].forEach(([phase, percent]) => onProgress({ phase, percent }));
    if (done) {
      const outside = preview === 'outside';
      const result = { ...recorded, withinLimits: !outside, worstMargin: outside ? 6.2 : recorded.worstMargin };
      $('stage-score-words').textContent = '';
      setStage('end');
      showResult(result, { label: 'Apple M4, processor', model: 'Qwen3 4B', how: 'preview' }).then((others) => {
        offer(result, 'Apple M4, processor', 'Qwen3 4B', others);
        showFirst();
      });
    }
  }
} else {
  attach();
  const opened = shared && fromLink(shared);
  // Someone sent this link to show a result, so that is what the page opens on.
  if (opened) showResult(opened.result, { label: opened.label, model: opened.model, how: 'shared' }).then(showFirst);
}
