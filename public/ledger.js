// The record on the front page.
//
// The page is written with the first rows already in it, so it reads with
// scripts off and with no ledger file. When ledger.json is there, this script
// redraws the rows, the empty places, the figures at the top and the chart's
// marks from it.
//
// ledger.json: { generatedAt, wanted, rows }. Rows measured with different
// tests cannot be compared with each other, so each test gets its own table.

const $ = (id) => document.getElementById(id);
const fixed = (value, places) => (Number(value) === 0 ? '0' : Number(value).toFixed(places));
const percent = (share) => `${(100 * share).toFixed(1).replace(/\.0$/, '')}%`;
const range = (values, places) => {
  const low = Math.min(...values);
  const high = Math.max(...values);
  return low === high ? fixed(low, places) : `${fixed(low, places)} to ${fixed(high, places)}`;
};
const SCALE = 45; // the chart runs from 0 to 45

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

function machineCell(row) {
  const cell = el('td', {}, row.label);
  cell.setAttribute('role', 'cell');
  const words = SOURCES[row.source?.type];
  if (words) {
    // Only a link to a web page is followed: the file is data, not markup.
    const safe = /^https:\/\//.test(row.source.url ?? '');
    cell.append(el('span', { className: 'whence' }, safe ? el('a', { href: row.source.url, textContent: words }) : words));
  }
  return cell;
}

function measuredRow(row) {
  const tr = el('tr', {}, machineCell(row));
  tr.setAttribute('role', 'row');
  for (const [label, read] of COLUMNS) {
    const cell = el('td', { className: 'num' }, read(row));
    cell.setAttribute('role', 'cell');
    cell.dataset.label = label;
    tr.append(cell);
  }
  return tr;
}

function vacantRow(wanted) {
  const cell = el('td', { colSpan: COLUMNS.length }, 'Nobody yet. ', el('a', { href: 'measure.html', textContent: 'Be the first.' }));
  cell.setAttribute('role', 'cell');
  const name = el('td', {}, typeof wanted === 'string' ? wanted : (wanted.label ?? ''));
  name.setAttribute('role', 'cell');
  const tr = el('tr', { className: 'vacant' }, name, cell);
  tr.setAttribute('role', 'row');
  return tr;
}

const heading = (rows) =>
  `${rows[0].runtime === 'browser' ? 'Measured in a browser tab' : 'Measured from the command line'} · test ${rows[0].test}`;

function draw({ rows, wanted = [] }) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const groups = new Map();
  for (const row of rows) groups.set(row.test, [...(groups.get(row.test) ?? []), row]);
  const [first, ...others] = [...groups.values()];

  // The table already in the page becomes the first test's.
  const firstWrap = $('record-table');
  $('record-heading').textContent = heading(first);
  firstWrap.querySelector('tbody').replaceChildren(...first.map(measuredRow), ...wanted.map(vacantRow));

  // Each further test gets a table like it, placed after the first.
  let after = firstWrap;
  for (const group of others) {
    const wrap = firstWrap.cloneNode(true);
    wrap.removeAttribute('id');
    wrap.setAttribute('aria-label', heading(group));
    wrap.querySelector('tbody').replaceChildren(...group.map(measuredRow));
    const title = el('h3', { className: 'record-heading' }, heading(group));
    after.after(title, wrap);
    after = wrap;
  }

  // The figures at the top, and the chart, describe the first test.
  $('fig-count').textContent = rows.length;
  $('fig-gap').textContent = fixed(Math.max(...first.map((row) => row.largestScoreGap)), 2);
  $('fig-swapped').textContent = range(first.map((row) => row.tamperedMargin), 1);
  $('fig-wanted').textContent = wanted.length === 1 ? '1 kind' : `${wanted.length} kinds`;
  $('chart-honest').textContent = range(first.map((row) => row.worstMargin), 2);
  $('chart-swapped').textContent = range(first.map((row) => row.tamperedMargin), 1);
  const track = $('chart-track');
  for (const mark of track.querySelectorAll('.gap-mark')) mark.remove();
  const place = (value) => `${Math.min(99.6, Math.max(0.4, (100 * value) / SCALE)).toFixed(2)}%`;
  for (const row of first) track.append(el('span', { className: 'gap-mark', style: `left: ${place(row.worstMargin)}` }));
  const swapped = first.reduce((sum, row) => sum + row.tamperedMargin, 0) / first.length;
  track.append(el('span', { className: 'gap-mark swapped', style: `left: ${place(swapped)}` }));
}

try {
  const response = await fetch('ledger.json');
  if (response.ok) draw(await response.json());
} catch {
  // No ledger file here: the rows written into the page stay as they are.
}
