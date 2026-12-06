// Polls the coordinator once a second and redraws. Node labels come from
// untrusted browsers, so everything is written with textContent.

const $ = (id) => document.getElementById(id);

function cell(text, className) {
  const td = document.createElement('td');
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

function tagCell(text) {
  const td = document.createElement('td');
  const tag = document.createElement('span');
  tag.className = `tag ${text}`;
  tag.textContent = text;
  td.append(tag);
  return td;
}

function progressCell(job) {
  const td = document.createElement('td');
  const bar = document.createElement('span');
  bar.className = 'bar';
  const fill = document.createElement('i');
  fill.style.width = `${(100 * job.verified) / job.tasks}%`;
  bar.append(fill);
  td.append(bar, `${job.verified} of ${job.tasks} tasks`);
  return td;
}

function jobCell(job) {
  const td = document.createElement('td');
  td.textContent = job.name;
  if (job.description) td.title = job.description;
  return td;
}

function downloadCell(job) {
  const td = document.createElement('td');
  if (job.status !== 'complete') return td;
  const link = document.createElement('a');
  link.href = `/api/jobs/${encodeURIComponent(job.id)}/download`;
  link.textContent = 'Download';
  td.append(link);
  return td;
}

function draw(state) {
  const { totals } = state;
  $('summary').textContent =
    `Model ${state.model}. Each task of ${state.config.chunkSize} texts goes to ${state.config.replication} nodes, ` +
    `and counts only when their answers match. Every job and its results are public. ` +
    (totals.trustedOnline
      ? `A trusted node is online and re-checking work${totals.unchecked ? `: ${totals.unchecked} tasks to go` : ''}.`
      : 'No trusted node is online, so results are only cross-checked between volunteers.');
  $('nodes').textContent = totals.nodesOnline;
  $('speed').textContent = totals.textsPerSecond >= 10 ? totals.textsPerSecond.toFixed(0) : totals.textsPerSecond.toFixed(1);
  $('texts').textContent = totals.textsVerified.toLocaleString();
  $('open').textContent = totals.openTasks.toLocaleString();
  $('checks').textContent = totals.checksPassed.toLocaleString();
  $('strikes').textContent = totals.strikes;

  const order = { computing: 0, idle: 1, banned: 2, offline: 3 };
  const workers = [...state.workers].sort((a, b) => order[a.state] - order[b.state] || a.joinedAt - b.joinedAt);
  $('workers').replaceChildren(
    ...workers.map((worker) => {
      const row = document.createElement('tr');
      row.append(
        cell(`${worker.label} ${worker.id}${worker.trusted ? ' (trusted)' : ''}`),
        cell(worker.device),
        tagCell(worker.state),
        cell(worker.done, 'num'),
        cell(worker.agreed, 'num'),
        cell(worker.trusted ? '-' : worker.checks, 'num'),
        cell(worker.strikes, 'num'),
      );
      return row;
    }),
  );
  $('no-workers').hidden = workers.length > 0;

  $('jobs').replaceChildren(
    ...state.jobs.map((job) => {
      const row = document.createElement('tr');
      const took = ((job.completedAt ?? state.now) - job.createdAt) / 1000;
      row.append(
        jobCell(job),
        cell(job.owner),
        tagCell(job.status),
        progressCell(job),
        cell(`${job.checked} of ${job.tasks}${job.corrected ? `, ${job.corrected} corrected` : ''}`),
        cell(job.texts.toLocaleString(), 'num'),
        cell(`${took.toFixed(1)} s`, 'num'),
        downloadCell(job),
      );
      return row;
    }),
  );
  $('no-jobs').hidden = state.jobs.length > 0;

  $('donors').replaceChildren(
    ...state.donors.map((donor) => {
      const row = document.createElement('tr');
      row.append(cell(donor.name), cell(donor.earned.toLocaleString(), 'num'));
      return row;
    }),
  );
  $('no-donors').hidden = state.donors.length > 0;
}

async function tick() {
  try {
    draw(await fetch('/api/state').then((r) => r.json()));
  } catch {
    $('summary').textContent = 'Lost contact with the coordinator.';
  }
}

// A few hundred distinct, harmless sentences to embed.
function demoTexts(count) {
  const subjects = ['A lighthouse keeper', 'The night train', 'An old telescope', 'A street musician', 'The river ferry', 'A mountain guide', 'The city library', 'A weather balloon'];
  const verbs = ['watches', 'remembers', 'follows', 'carries', 'maps', 'outlasts', 'waits for', 'drifts past'];
  const objects = ['the first snow', 'a forgotten harbour', 'the morning fog', 'a field of sunflowers', 'the last bus home', 'a distant thunderstorm', 'the winter market', 'an empty stadium'];
  const texts = [];
  for (let i = 0; i < count; i++) {
    const s = subjects[i % subjects.length];
    const v = verbs[Math.floor(i / subjects.length) % verbs.length];
    const o = objects[Math.floor(i / (subjects.length * verbs.length)) % objects.length];
    texts.push(`${s} ${v} ${o}.`);
  }
  return texts;
}

$('demo').addEventListener('click', async () => {
  $('demo').disabled = true;
  const response = await fetch('/api/jobs', {
    method: 'POST',
    body: JSON.stringify({ name: 'demo sentences', texts: demoTexts(320) }),
  }).catch(() => null);
  $('demo-note').textContent = response?.ok
    ? ''
    : 'Free demo jobs can only be seeded from the machine running the coordinator. Anyone else queues jobs with credits.';
  $('demo').disabled = false;
  tick();
});

tick();
setInterval(tick, 1000);
