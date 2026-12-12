// Asks the coordinator for the state of the swarm now and then, and redraws.
// Node labels come from untrusted browsers, so everything is written with
// textContent.

import { api } from './api.js';
import { BOARD_EVERY_MS, BOARD_LOCAL_EVERY_MS, pollWhileVisible } from './polling.js';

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
  const about = [job.instruction && `Instruction: ${job.instruction}`, job.description].filter(Boolean).join(' | ');
  if (about) td.title = about;
  return td;
}

function downloadCell(job) {
  const td = document.createElement('td');
  if (job.status !== 'complete') return td;
  const link = document.createElement('a');
  link.href = `api/jobs/${encodeURIComponent(job.id)}/download`;
  link.textContent = 'Download';
  td.append(link);
  return td;
}

function draw(state) {
  const { totals } = state;
  $('summary').textContent =
    `One computer writes each answer and ${state.config.replication} others check it before it counts. Jobs and results are public. ` +
    (totals.trustedOnline
      ? `The operator's checker is online and re-checking work${totals.unchecked ? `: ${totals.unchecked} tasks to go` : ''}.`
      : "The operator's checker is not online, so results are only cross-checked between lenders.");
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
        cell(worker.kinds.map((kind) => (kind === 'embed' ? 'embeddings' : (state.models.find((model) => model.id === kind)?.name ?? kind))).join(', ')),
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
        cell(job.kind === 'generate' ? (state.models.find((model) => model.id === job.model)?.name ?? 'language model') : 'embedding'),
        cell(job.owner),
        tagCell(job.status),
        progressCell(job),
        cell(`${Math.min(job.checked, job.tasks)} of ${job.tasks}${job.corrected ? `, ${job.corrected} corrected` : ''}`),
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

// When contact is lost the last figures stay on the page, so they are marked
// as old and the page says when they were read.
let lastRead = null;

async function tick() {
  try {
    draw(await fetch(api('api/state')).then((r) => r.json()));
    lastRead = new Date();
    $('main').classList.remove('stale');
  } catch {
    $('main').classList.add('stale');
    $('summary').textContent = lastRead
      ? `Lost contact with this swarm. The figures below were read at ${lastRead.toLocaleTimeString()} and may be out of date.`
      : 'Cannot reach this swarm.';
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

// Eight short passages for the language model to summarise.
const DEMO_PASSAGES = [
  'The city council voted on Tuesday to close the old river bridge for repairs after engineers found cracks in two of its supports. Traffic will be sent over the northern bridge for at least six months.',
  'A bakery on the high street has started giving away its unsold bread every evening. The owner says throwing food out never sat right with her, and a local shelter now collects about forty loaves a day.',
  'Researchers tracking swifts found that the birds can stay in the air for ten months without landing. They eat, sleep and mate on the wing, coming down only to nest.',
  'The school replaced its paper timetables with a phone app this term. Parents welcomed the reminders, but several teachers said pupils without phones were being left out.',
  'After three dry winters the reservoir has fallen to a third of its capacity. The water company has banned hosepipes and asked farmers to cut irrigation by a fifth.',
  'A small museum reopened this week after volunteers spent two years restoring its roof. The first exhibition shows photographs of the town taken a century ago.',
  'The bus company will run electric buses on its two busiest routes from March. It expects fuel savings to repay the higher purchase price within seven years.',
  'An amateur astronomer spotted a comet that professional surveys had missed. It will be brightest in late spring and visible with binoculars just after sunset.',
];

async function seed(button, job) {
  $(button).disabled = true;
  const response = await fetch(api('api/jobs'), { method: 'POST', body: JSON.stringify(job) }).catch(() => null);
  $('demo-note').textContent = response?.ok
    ? ''
    : 'Free demo jobs can only be seeded from the machine running the coordinator. Anyone else queues jobs with credits.';
  $(button).disabled = false;
  tick();
}

$('demo').addEventListener('click', () => seed('demo', { name: 'demo sentences', texts: demoTexts(320) }));
$('demo-llm').addEventListener('click', () =>
  seed('demo-llm', {
    kind: 'generate',
    name: 'one-line summaries',
    instruction: 'Summarise the text in one short sentence.',
    maxNewTokens: 48,
    texts: DEMO_PASSAGES,
  }),
);

// Every second beside a coordinator that serves these pages itself. A hosted
// coordinator counts each request against a daily allowance, so there it is
// every thirty seconds. Either way nothing is asked while the tab is hidden,
// and the board is read afresh the moment it comes back into view.
const hosted = new URL(api('api/state')).origin !== location.origin;
pollWhileVisible({ run: tick, everyMs: hosted ? BOARD_EVERY_MS : BOARD_LOCAL_EVERY_MS }).start({ now: true });
