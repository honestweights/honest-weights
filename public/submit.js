// The page where a donor spends credits to queue a public job.

import { currentAccount } from '/account.js';

const $ = (id) => document.getElementById(id);
const state = { account: null, price: 2 };

const lines = () => $('texts').value.split('\n').map((line) => line.trim()).filter(Boolean);

function refresh() {
  const count = lines().length;
  const cost = count * state.price;
  $('count').textContent = count.toLocaleString();
  $('cost').textContent = cost.toLocaleString();
  $('balance').textContent = state.account ? state.account.balance.toLocaleString() : '-';
  $('no-account').hidden = Boolean(state.account);

  let problem = '';
  if (!state.account) problem = 'You need an account with credits first.';
  else if (count === 0) problem = '';
  else if (cost > state.account.balance) {
    problem = `You are ${(cost - state.account.balance).toLocaleString()} credits short. Donate a little longer, or queue fewer texts.`;
  }
  $('problem').textContent = problem;
  $('send').disabled = !state.account || count === 0 || cost > state.account.balance || !$('public').checked;
}

async function load() {
  const config = await fetch('/api/config').then((r) => r.json());
  state.price = config.creditsPerText;
  state.account = await currentAccount().catch(() => null);
  refresh();
}

$('texts').addEventListener('input', refresh);
$('public').addEventListener('change', refresh);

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
  const response = await fetch('/api/jobs', {
    method: 'POST',
    headers: { 'x-account-key': state.account.key },
    body: JSON.stringify({
      name: $('name').value,
      description: $('description').value,
      texts: lines(),
      public: $('public').checked,
    }),
  }).catch(() => null);
  const body = await response?.json().catch(() => ({}));
  if (!response?.ok) {
    $('note').textContent = `The job was not queued: ${body?.error ?? 'the coordinator did not answer'}.`;
    await load();
    return;
  }
  $('texts').value = '';
  $('public').checked = false;
  await load();
  $('note').replaceChildren(
    `Queued "${body.name}" for ${body.cost.toLocaleString()} credits. `,
    Object.assign(document.createElement('a'), { href: '/dashboard', textContent: 'Watch it on the job board' }),
  );
});

load();
// Credits keep arriving while a donate tab is open, so keep the balance current.
setInterval(async () => {
  state.account = (await currentAccount().catch(() => null)) ?? state.account;
  refresh();
}, 3000);
