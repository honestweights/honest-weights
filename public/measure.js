// The "Measure this machine" page: everything a person sees, and nothing that
// measures. A measuring engine imports `ui` from this file and drives it.
//
//   import { ui } from './measure.js';
//   ui.setCost({ download: '310 MB', time: 'About 2 minutes' });
//   ui.setDevice('Apple M4, graphics card found', true);   // or (reason, false)
//   ui.setState('ready');
//   document.addEventListener('measure:start', run);        // the person pressed Start
//   document.addEventListener('measure:stop', stop);        // the person pressed Stop
//   ui.setState('downloading', 'Downloading the model.');
//   ui.setProgress(0.4);
//   ui.showSlip(result, { issueUrl, line });                // result as crosscheck.mjs prints it
//
// States: soon, checking, unsupported, ready, downloading, measuring, done,
// failed, stopped. With no engine attached the page stays at "soon" and says
// that measuring in a tab is not built yet.

const $ = (id) => document.getElementById(id);
const panel = $('in-tab');
const WORKING = ['downloading', 'measuring'];
const WORDS = {
  checking: 'Checking this computer.',
  ready: 'Not started.',
  downloading: 'Downloading the model.',
  measuring: 'Measuring.',
  done: 'Finished. Your slip is below.',
  failed: 'It did not finish.',
  stopped: 'Stopped. Nothing was sent.',
};

let state = panel.dataset.state;
let deviceOk = false;

function refresh() {
  const working = WORKING.includes(state);
  $('start').disabled = !deviceOk || !$('consent').checked || working || state === 'checking';
  $('start').textContent = state === 'done' || state === 'failed' || state === 'stopped' ? 'Measure again' : 'Start measuring';
  $('stop').disabled = !working;
  $('consent').disabled = working;
  $('measure-dot').className = `dot ${working ? 'live' : state === 'failed' ? 'bad' : ''}`.trim();
  if (!working) $('measure-progress').hidden = true;
}

export const ui = {
  // What the measurement will cost, shown before anything starts.
  setCost({ download, time }) {
    if (download) $('cost-download').textContent = download;
    if (time) {
      $('cost-time').textContent = time;
      $('cost-time-note').textContent = ' of your graphics card at full effort, after the download.';
    }
  },

  // What was found when the computer was checked, and whether it can run.
  setDevice(text, ok) {
    $('device').textContent = text;
    deviceOk = Boolean(ok);
    refresh();
  },

  // `words` replaces the usual sentence for that state. For "failed", say
  // what happened and what the person can try.
  setState(next, words) {
    state = next;
    panel.dataset.state = next;
    if (next === 'unsupported' && words) $('unsupported-why').textContent = words;
    $('measure-status').textContent = words ?? WORDS[next] ?? '';
    refresh();
  },

  // A number from 0 to 1, or nothing while the amount of work is unknown.
  setProgress(fraction) {
    const bar = $('measure-progress');
    bar.hidden = false;
    if (fraction == null) bar.removeAttribute('value');
    else bar.value = Math.round(fraction * 100);
  },

  // The slip. `result` has the fields crosscheck.mjs puts on its RESULT line.
  showSlip(result, { issueUrl, line, modelName, example = false } = {}) {
    const limits = { margin: 3, score: 4, rival: 0.8, ...result.limits };
    const [same, of] = String(result.identicalDrafts).split('/');
    $('slip-kind').textContent = example ? 'Measuring slip · example' : 'Measuring slip';
    $('slip-intro').textContent = example
      ? 'A slip like this one. This example is the second row of the record, not your machine.'
      : 'This is your machine.';
    $('slip-heading').textContent = example ? 'What you get back.' : 'Your slip.';
    $('slip-machine').textContent = result.machine;
    $('slip-model').textContent = modelName ?? result.model;
    $('slip-worst').textContent = Number(result.worstMargin).toFixed(2);
    $('slip-gap').textContent = Number(result.largestScoreGap).toFixed(2);
    $('slip-rival').textContent = `${(100 * result.sameRival).toFixed(1)}%`;
    $('slip-swapped').textContent = Number(result.tamperedMargin).toFixed(1);
    $('slip-same').textContent = `${same} of ${of}`;
    const verdict = $('slip-verdict');
    verdict.className = `tag ${result.withinTolerance ? 'complete' : 'outside'}`;
    verdict.textContent = result.withinTolerance ? 'Within the limits' : 'Outside the limits';
    $('slip-note').textContent = result.withinTolerance
      ? "Within the limits means the other machines would accept this one's work, and it would accept theirs."
      : `Outside the limits of ${limits.margin}, ${limits.score} and ${Math.round(limits.rival * 100)}%. That is a finding, not a fault: it is exactly what the record needs.`;
    $('slip-actions').hidden = example;
    if (issueUrl) $('slip-send').href = issueUrl;
    $('slip-copy').onclick = async () => {
      await navigator.clipboard?.writeText(line ?? `RESULT ${JSON.stringify(result)}`).catch(() => {});
      $('slip-copied').textContent = 'Copied. Paste it into the issue.';
    };
    if (!example) $('slip').scrollIntoView({ block: 'nearest' });
  },
};

$('consent').addEventListener('change', refresh);
$('start').addEventListener('click', () => document.dispatchEvent(new CustomEvent('measure:start')));
$('stop').addEventListener('click', () => document.dispatchEvent(new CustomEvent('measure:stop')));
refresh();

// For looking at each state while designing: measure.html?preview=measuring.
// The slip it shows is a real row of the record, marked as someone else's.
const preview = new URLSearchParams(location.search).get('preview');
if (preview) {
  const recorded = {
    machine: 'Apple M4, processor only',
    model: 'qwen3-4b',
    worstMargin: 0.9,
    largestScoreGap: 0.72,
    sameRival: 0.969,
    tamperedMargin: 40.6,
    identicalDrafts: '6/8',
    withinTolerance: true,
  };
  if (preview === 'unsupported') ui.setState('unsupported');
  else {
    ui.setDevice('Graphics card found', true);
    $('consent').checked = ['downloading', 'measuring', 'done', 'failed', 'stopped'].includes(preview);
    ui.setState(preview, preview === 'failed' ? 'It did not finish: the graphics card ran out of memory. Close other tabs and try again, or use the command line.' : undefined);
    if (preview === 'downloading') ui.setProgress(0.4);
    if (preview === 'measuring') ui.setProgress(0.75);
    if (preview === 'done') ui.showSlip(recorded, { modelName: 'Qwen3 4B' });
    if (preview === 'outside') {
      ui.setState('done');
      ui.showSlip({ ...recorded, withinTolerance: false }, { modelName: 'Qwen3 4B' });
    }
    if (preview === 'done' || preview === 'outside') {
      // Never let a design preview pass for a measurement.
      $('slip-kind').textContent = 'Design preview · not a real result';
      $('slip-intro').textContent = 'A preview of how a finished slip looks. Nothing was measured on this machine.';
    }
  }
}
