// The record on the front page.
//
// The page is written with the record as it stood when the page was last
// edited, so it reads with scripts off. This script redraws all of it from
// ledger.json, so the figures stay true as measurements arrive: the headline's
// numbers, the figures under it, the chart, the tables and the empty places.
//
// ledger.json: { generatedAt, tests, wanted, rows }. Measurements made with
// different tests cannot be compared, so each test has its own table. The
// headline and the chart describe one test only: the one with the most
// measurements.

const $ = (id) => document.getElementById(id);
// A difference too small to show is said to be small, not rounded to nothing.
const fixed = (value, places) => {
  const number = Number(value);
  if (number === 0) return '0';
  const least = 10 ** -places;
  return Math.abs(number) < least / 2 ? `under ${least.toFixed(places)}` : number.toFixed(places);
};
// An early run did not record this figure for two machines.
const percent = (share) => (share == null ? 'not recorded' : `${(100 * share).toFixed(1).replace(/\.0$/, '')}%`);
const range = (values, places) => {
  const low = fixed(Math.min(...values), places);
  const high = fixed(Math.max(...values), places);
  return low === high ? low : `${low} to ${high}`;
};
const SCALE = 45; // the chart runs from 0 to 45
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const inWords = (count) => WORDS[count] ?? String(count);

const SOURCES = { ci: "one of GitHub's own machines", issue: 'sent in by its owner', maintainer: "the maintainer's machine" };
const COLUMNS = [
  ['Worst honest word', (row) => fixed(row.worstMargin, 2)],
  ['Furthest from reference', (row) => fixed(row.largestScoreGap, 2)],
  ['Same runner-up', (row) => percent(row.sameRival)],
  ['One word changed', (row) => fixed(row.tamperedMargin, 1)],
  ['Wrote the same text', (row) => `${row.identicalDrafts} of ${row.drafts}`],
];

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const withRole = (node, role) => {
  node.setAttribute('role', role);
  return node;
};

// Text in which `backticks` mark a command.
function withCode(text) {
  return String(text)
    .split('`')
    .map((part, index) => (index % 2 ? el('code', {}, part) : part));
}

function machineCell(row) {
  const cell = withRole(el('td', {}, row.label), 'cell');
  const how = [row.kind === 'gpu' ? 'graphics chip' : 'processor', row.os, row.browser].filter(Boolean).join(', ');
  const words = SOURCES[row.source?.type];
  // Only an https address is made a link: the file is data, not markup.
  const safe = /^https:\/\//.test(row.source?.url ?? '');
  const whence = el('span', { className: 'whence' }, how);
  if (words) whence.append(' · ', safe ? el('a', { href: row.source.url, textContent: words }) : words);
  cell.append(whence);
  return cell;
}

function table(rows, name) {
  const head = withRole(el('tr', {}, withRole(el('th', { scope: 'col' }, 'Machine'), 'columnheader')), 'row');
  for (const [label] of COLUMNS) head.append(withRole(el('th', { scope: 'col', className: 'num' }, label), 'columnheader'));
  const body = el('tbody');
  for (const row of rows) {
    const tr = withRole(el('tr', {}, machineCell(row)), 'row');
    for (const [label, read] of COLUMNS) {
      const cell = withRole(el('td', { className: 'num' }, read(row)), 'cell');
      cell.dataset.label = label;
      tr.append(cell);
    }
    body.append(tr);
  }
  const wrap = el('div', { className: 'table-wrap', tabIndex: 0 }, withRole(el('table', { className: 'ledger' }, el('thead', {}, head), body), 'table'));
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', `Measurements: ${name}`);
  return wrap;
}

function draw({ rows, tests = [], wanted = [] }) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const groups = new Map();
  for (const row of rows) groups.set(row.test, [...(groups.get(row.test) ?? []), row]);
  // Most measurements first: that test is the one the headline describes.
  const ordered = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const about = (id) => tests.find((test) => test.id === id) ?? { id, name: `Test ${id}`, model: '' };

  const blocks = [];
  for (const [id, group] of ordered) {
    const test = about(id);
    const name = [test.name, test.model].filter(Boolean).join(' · ');
    const facts = el('p', { className: 'fine' }, `${group.length} ${group.length === 1 ? 'measurement' : 'measurements'}`);
    if (test.drafts) facts.append(` of the same ${test.drafts} passages, ${test.tokens} word pieces`);
    facts.append('.');
    if (test.reference) facts.append(` Reference: ${test.reference}.`);
    if (test.how) facts.append(' To add one: ', ...withCode(test.how));
    blocks.push(el('h3', { className: 'record-heading' }, name), facts, table(group, name));
  }
  $('record-tables').replaceChildren(...blocks);

  $('wanted').replaceChildren(
    ...wanted.map((item) =>
      el('li', {}, el('strong', {}, typeof item === 'string' ? item : (item.label ?? '')), ' Nobody yet. ', el('a', { href: 'measure.html', textContent: 'Be the first.' })),
    ),
  );

  // The headline, the two middle figures and the chart describe one test.
  const [firstId, first] = ordered[0];
  const test = about(firstId);
  const gaps = first.map((row) => row.largestScoreGap);
  const swapped = first.map((row) => row.tamperedMargin);
  $('h1-count').textContent = inWords(first.length);
  $('h1-gap').textContent = Math.max(1, Math.ceil(Math.max(...gaps)));
  $('h1-swapped').textContent = Math.floor(Math.min(...swapped));
  $('fig-count').textContent = rows.length;
  $('fig-gap').textContent = fixed(Math.max(...gaps), 2);
  $('fig-swapped').textContent = range(swapped, 1);
  $('fig-wanted').textContent = wanted.length === 1 ? '1 kind' : `${wanted.length} kinds`;
  $('fig-test').textContent = `${[test.name, test.model].filter(Boolean).join(', ')}: ${first.length} measurements`;
  $('chart-honest').textContent = range(first.map((row) => row.worstMargin), 2);
  $('chart-swapped').textContent = range(swapped, 1);
  const track = $('chart-track');
  for (const mark of track.querySelectorAll('.gap-mark')) mark.remove();
  const place = (value) => `${Math.min(99.6, Math.max(0.4, (100 * value) / SCALE)).toFixed(2)}%`;
  for (const row of first) track.append(el('span', { className: 'gap-mark', style: `left: ${place(row.worstMargin)}` }));
  track.append(el('span', { className: 'gap-mark swapped', style: `left: ${place(swapped.reduce((sum, value) => sum + value, 0) / swapped.length)}` }));
}

try {
  const response = await fetch('ledger.json');
  if (response.ok) draw(await response.json());
} catch {
  // No ledger file here: the record written into the page stays as it is.
}
