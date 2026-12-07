// The page where credits are spent: queue a language-model or embedding job.

import { currentAccount } from '/account.js';

const $ = (id) => document.getElementById(id);
const state = { account: null, config: null };

const lines = () => $('texts').value.split('\n').map((line) => line.trim()).filter(Boolean);
const kind = () => document.querySelector('input[name="kind"]:checked').value;

// The model the job would run on: the one picked, or the swarm's current best.
function model() {
  const picked = $('model').value;
  return state.config.models.find((candidate) => candidate.id === (picked === 'best' ? state.config.best : picked));
}

// The same sum the coordinator does: what the nodes are paid, plus its fee.
function costOf(count) {
  const { replication, fee } = state.config;
  const perText = kind() === 'generate' ? model().credits.write + replication * model().credits.check : replication;
  return Math.ceil(count * perText * (1 + fee));
}

function fillModels() {
  const picked = $('model').value || 'best';
  const describe = (m) => `${m.name}: ${m.price} credits per text, ${m.nodes} ${m.nodes === 1 ? 'node' : 'nodes'} online`;
  const best = state.config.models.find((m) => m.id === state.config.best);
  const options = [['best', `Best available now (${best.name}, ${best.price} credits per text)`], ...state.config.models.map((m) => [m.id, describe(m)])];
  $('model').replaceChildren(...options.map(([value, text]) => Object.assign(document.createElement('option'), { value, textContent: text })));
  $('model').value = options.some(([value]) => value === picked) ? picked : 'best';
}

function refresh() {
  if (!state.config) return;
  const count = lines().length;
  const cost = costOf(count);
  const generating = kind() === 'generate';
  const unlisted = $('unlisted').checked;
  const account = state.account;
  $('count').textContent = count.toLocaleString();
  $('cost').textContent = cost.toLocaleString();
  $('balance').textContent = account ? account.balance.toLocaleString() : '-';
  $('purchased').textContent = account ? account.purchasedBalance.toLocaleString() : '0';
  $('account-id').textContent = account ? account.id : '(open the donate page once to get one)';
  $('no-account').hidden = Boolean(account);
  $('generate-fields').hidden = !generating;
  $('public').disabled = unlisted;
  $('rate').textContent =
    `${generating ? `A job on ${model().name}` : 'An embedding job'} costs ${generating ? model().price : state.config.price.embed} credits per text` +
    (state.config.fee ? `, which includes the operator's ${Math.round(state.config.fee * 100)}% fee.` : '.');

  const available = account ? (unlisted ? account.purchasedBalance : account.balance) : 0;
  let problem = '';
  if (!account) problem = 'You need an account with credits first.';
  else if (count > 0 && cost > available) {
    problem = unlisted
      ? `An unlisted job needs ${cost.toLocaleString()} purchased credits and you have ${available.toLocaleString()}.`
      : `You are ${(cost - available).toLocaleString()} credits short. Donate a little longer, buy credits, or queue fewer texts.`;
  } else if (count > 0 && generating && !$('instruction').value.trim()) {
    problem = 'Say what the language model should do with each text.';
  }
  $('problem').textContent = problem;
  $('send').disabled = !account || count === 0 || Boolean(problem) || !(unlisted || $('public').checked);
}

function resultsCell(job) {
  const td = document.createElement('td');
  if (job.status !== 'complete') return td;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'quiet';
  button.textContent = 'Download';
  // An unlisted job can only be fetched with the account key, so this cannot be a plain link.
  button.addEventListener('click', async () => {
    const response = await fetch(`/api/jobs/${encodeURIComponent(job.id)}/download`, { headers: { 'x-account-key': state.account.key } });
    if (!response.ok) return;
    const link = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(await response.blob()),
      download: `${job.id}.jsonl`,
    });
    link.click();
    URL.revokeObjectURL(link.href);
  });
  td.append(button);
  return td;
}

function cell(text, className) {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

async function loadMine() {
  if (!state.account) return;
  const response = await fetch('/api/accounts/me/jobs', { headers: { 'x-account-key': state.account.key } }).catch(() => null);
  if (!response?.ok) return;
  const jobs = await response.json();
  $('mine').replaceChildren(
    ...jobs.map((job) => {
      const row = document.createElement('tr');
      const status = cell('');
      const tag = Object.assign(document.createElement('span'), { className: `tag ${job.status}`, textContent: job.status });
      status.append(tag);
      row.append(
        cell(job.name + (job.unlisted ? ' (unlisted)' : '')),
        cell(job.kind === 'generate' ? 'language model' : 'embedding'),
        status,
        cell(job.cost.toLocaleString(), 'num'),
        resultsCell(job),
      );
      return row;
    }),
  );
  $('no-mine').hidden = jobs.length > 0;
}

async function load() {
  const config = await fetch('/api/config').then((r) => r.json()).catch(() => null);
  if (!config && !state.config) {
    // Nothing to price a job with: say so instead of leaving a blank form.
    $('problem').textContent = 'Cannot reach this swarm. Check that it is running, then reload this page.';
    return;
  }
  state.config = config ?? state.config;
  state.account = (await currentAccount().catch(() => null)) ?? state.account;
  fillModels();
  refresh();
  loadMine();
}

for (const id of ['texts', 'instruction']) $(id).addEventListener('input', refresh);
for (const id of ['public', 'unlisted', 'model']) $(id).addEventListener('change', refresh);
for (const radio of document.querySelectorAll('input[name="kind"]')) radio.addEventListener('change', refresh);

$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  if (!file) return;
  $('texts').value = await file.text();
  if (!$('name').value) $('name').value = file.name;
  refresh();
});

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('send').disabled = true;
  const unlisted = $('unlisted').checked;
  const response = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'x-account-key': state.account.key },
    body: JSON.stringify({
      kind: kind(),
      model: $('model').value,
      instruction: $('instruction').value,
      maxNewTokens: Number($('max-tokens').value),
      name: $('name').value,
      description: $('description').value,
      texts: lines(),
      public: $('public').checked,
      unlisted,
    }),
  }).catch(() => null);
  const body = await response?.json().catch(() => ({}));
  if (!response?.ok) {
    $('note').textContent = `The job was not queued: ${body?.error ?? 'this swarm did not answer'}.`;
    await load();
    return;
  }
  $('texts').value = '';
  $('public').checked = false;
  await load();
  const where = unlisted
    ? 'It is unlisted, so follow it under "Your jobs" below.'
    : Object.assign(document.createElement('a'), { href: '/dashboard', textContent: 'Watch it on the job board' });
  $('note').replaceChildren(`Queued "${body.name}" for ${body.cost.toLocaleString()} credits. `, where);
});

load();
// Credits keep arriving while a donate tab is open, and jobs finish: stay current.
setInterval(async () => {
  state.account = (await currentAccount().catch(() => null)) ?? state.account;
  state.config = (await fetch('/api/config').then((r) => r.json()).catch(() => null)) ?? state.config;
  fillModels(); // node counts and the best model change as nodes come and go
  refresh();
  loadMine();
}, 3000);
