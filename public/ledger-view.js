// The record, turned from data into what the pages show.
//
// This file touches no page: it takes the contents of ledger.json and returns
// strings. Three things use it, so that they can never disagree:
//
//   ledger.js              in the browser, to redraw the record on the front page
//   measure.js             to draw the chart a result lands in
//   scripts/build-ledger   to write the same record into index.html itself, so
//                          the page reads with scripts off: applyToPage()
//
// Measurements made with different tests cannot be compared, so each test has
// its own table. The chart and its caption describe one test only: the one
// run with the native app, which uses the larger model.

const SCALE = 45; // the chart runs from 0 to 45
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const SOURCES = { ci: "one of GitHub's own machines", issue: 'sent in by its owner', maintainer: "the maintainer's machine" };

const escape = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const inWords = (count) => WORDS[count] ?? String(count);

// A figure to a fixed number of places. A difference too small to show is
// said to be small, not rounded to nothing.
export function fixed(value, places = 2) {
  const number = Number(value);
  const least = 10 ** -places;
  if (number !== 0 && Math.abs(number) < least / 2) return `<${least.toFixed(places)}`;
  return number.toFixed(places);
}

// An early run did not record this figure for two machines.
export const percent = (share) => (share == null ? null : `${(100 * share).toFixed(1)}%`);

// ---- the chart ---------------------------------------------------------------
//
// One dot for each measurement, placed by how far its worst word sat below the
// model's first choice. Dots that would overlap step above and below the line.

const CHART = { width: 640, height: 96, line: 48, left: 8, right: 632, radius: 6 };

// Where each dot goes: across by its value, and stepped above or below the
// line when it would otherwise sit on top of another.
export function placeDots(values, { left, right, line, radius }) {
  const step = radius * 2 + 1.5;
  const placed = [];
  for (const value of [...values].sort((a, b) => a - b)) {
    const x = left + ((right - left) * Math.min(value, SCALE)) / SCALE;
    for (const lane of [0, -1, 1, -2, 2, -3, 3]) {
      const y = line + lane * step;
      if (placed.every((dot) => Math.hypot(dot.x - x, dot.y - y) >= step - 0.5)) {
        placed.push({ x, y });
        break;
      }
    }
  }
  return placed;
}

const across = (value) => placeDots([value], CHART)[0].x;

// The drawing itself, as the inside of an <svg viewBox="0 0 640 96">.
//   rows    measurements of one test
//   yours   optionally, a result to show landing among them:
//           { worstMargin, off } where off means it is outside the limits
//   swapped a changed-word figure to draw when there are no rows to take it from
export function chartMarkup(rows, yours = null, pad = '', swapped = null) {
  const lines = [
    `<line class="line" x1="0" y1="${CHART.line}" x2="${CHART.width}" y2="${CHART.line}"/>`,
    `<line class="limit" x1="${across(3).toFixed(1)}" y1="${CHART.line - 22}" x2="${across(3).toFixed(1)}" y2="${CHART.line + 22}"/>`,
  ];
  // Your dot takes its place among the others, so it is placed with them.
  const values = rows.map((row) => row.worstMargin);
  if (yours) values.push(yours.worstMargin);
  const placed = placeDots(values, CHART);
  const mine = yours ? placed.findIndex((dot) => Math.abs(dot.x - across(yours.worstMargin)) < 0.05) : -1;
  placed.forEach((dot, index) => {
    if (index !== mine) lines.push(`<circle class="ink" cx="${dot.x.toFixed(1)}" cy="${dot.y.toFixed(1)}" r="${CHART.radius}"/>`);
  });
  const changed = rows.length ? rows.reduce((sum, row) => sum + row.tamperedMargin, 0) / rows.length : swapped;
  if (changed != null) lines.push(`<circle class="off" cx="${across(changed).toFixed(1)}" cy="${CHART.line}" r="${CHART.radius}"/>`);
  if (mine >= 0) {
    const dot = placed[mine];
    lines.push(`<circle class="yours${yours.off ? ' off' : ''}" cx="${dot.x.toFixed(1)}" cy="${dot.y.toFixed(1)}" r="${CHART.radius - 1.25}"/>`);
  }
  return lines.map((line) => pad + line).join('\n');
}

// ---- the tables --------------------------------------------------------------

const COLUMNS = [
  ['Worst word', (row) => fixed(row.worstMargin)],
  ['From the reference', (row) => fixed(row.largestScoreGap)],
  ['Same runner-up', (row) => percent(row.sameRival)],
  ['One word changed', (row) => fixed(row.tamperedMargin)],
  ['Same text', (row) => `${row.identicalDrafts} of ${row.drafts}`],
  ['Measured', (row) => row.measuredAt || null],
];

// Text in which `backticks` mark a command.
const withCode = (text) =>
  String(text)
    .split('`')
    .map((part, index) => (index % 2 ? `<code>${escape(part)}</code>` : escape(part)))
    .join('');

function machineCell(row) {
  const how = [row.kind === 'gpu' ? 'graphics chip' : 'processor', row.os, row.browser].filter(Boolean).join(', ');
  const words = SOURCES[row.source?.type];
  // Only an https address is made a link: the file is data, not markup.
  const url = String(row.source?.url ?? '');
  const source = !words ? '' : ` · ${/^https:\/\//.test(url) ? `<a href="${escape(url)}">${words}</a>` : words}`;
  return `<td role="cell">${escape(row.label)}<span class="whence">${escape(how)}${source}</span></td>`;
}

function table(rows, name, pad) {
  const lines = [
    `<div class="table-wrap wide" tabindex="0" role="region" aria-label="Measurements: ${escape(name)}">`,
    '  <table class="ledger" role="table">',
    '    <thead>',
    '      <tr role="row">',
    '        <th scope="col" role="columnheader">Machine</th>',
    ...COLUMNS.map(([label]) => `        <th scope="col" role="columnheader" class="num">${label}</th>`),
    '      </tr>',
    '    </thead>',
    '    <tbody>',
  ];
  // Sorted by what matters: the furthest from the reference first.
  for (const row of [...rows].sort((a, b) => b.largestScoreGap - a.largestScoreGap)) {
    lines.push('      <tr role="row">', `        ${machineCell(row)}`);
    for (const [label, read] of COLUMNS) {
      const value = read(row);
      lines.push(
        value == null
          ? `        <td role="cell" class="num words" data-label="${label}">not recorded</td>`
          : `        <td role="cell" class="num" data-label="${label}">${escape(value)}</td>`,
      );
    }
    lines.push('      </tr>');
  }
  lines.push('    </tbody>', '  </table>', '</div>');
  return lines.map((line) => pad + line);
}

// ---- everything the front page shows that comes from the record ---------------
//
//   rows    the measurements the chart and its caption describe
//   text    what to write inside the element with each id
//   blocks  markup for the larger parts of the page
export function recordView({ rows = [], tests = [], wanted = [] }, pad = '            ') {
  const groups = new Map();
  for (const row of rows) groups.set(row.test, [...(groups.get(row.test) ?? []), row]);
  const about = (id) => tests.find((test) => test.id === id) ?? { id, name: `Test ${id}`, model: '' };
  const nameOf = (id) => [about(id).name, about(id).model].filter(Boolean).join(' · ');

  // The chart's test: the native one, or failing that the one with most rows.
  const bySize = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const [firstId, first] = bySize.find(([, group]) => group.some((row) => row.runtime === 'native')) ?? bySize[0];
  const ordered = [[firstId, first], ...bySize.filter(([id]) => id !== firstId)];

  const tables = [];
  for (const [id, group] of ordered) {
    const test = about(id);
    let facts = `${group.length} ${group.length === 1 ? 'measurement' : 'measurements'}`;
    if (test.drafts) facts += ` of the same ${test.drafts} passages, ${test.tokens} word pieces`;
    facts += '.';
    if (test.reference) facts += ` Reference: ${escape(test.reference)}.`;
    if (test.how) facts += ` To add one: ${withCode(test.how)}`;
    tables.push(`${pad}<h3>${escape(nameOf(id))}</h3>`, `${pad}<p class="fine">${facts}</p>`, ...table(group, nameOf(id), pad));
  }

  const swapped = first.reduce((sum, row) => sum + row.tamperedMargin, 0) / first.length;
  const kinds = new Set(rows.map((row) => row.label)).size;
  // The status line names the two kinds of card people most expect to see.
  const missing = ['NVIDIA', 'AMD'].filter((maker) => wanted.some((item) => String(item.label ?? item).includes(`${maker} graphics card`)));
  const lowerFirst = (text) => (/^An? [A-Z]{2}/.test(text) || /^An? [A-Z][a-z]+ [A-Z]/.test(text) ? text.replace(/^A/, 'a') : text.charAt(0).toLowerCase() + text.slice(1));

  return {
    rows: first,
    text: {
      'cap-count': inWords(first.length),
      'cap-honest': fixed(Math.max(...first.map((row) => row.worstMargin))),
      'cap-swapped': swapped.toFixed(1),
      'status-kinds': inWords(kinds),
      'status-missing': missing.length ? `, none of them an ${missing.join(' or ')} card` : '',
      'record-count': String(rows.length),
      'record-kinds': inWords(kinds),
      'wanted-line': wanted.map((item) => lowerFirst(String(item.label ?? item))).join(', '),
    },
    blocks: {
      chart: chartMarkup(first, null, pad),
      tables: tables.join('\n'),
    },
  };
}

// Writes the record into the text of index.html and returns the new text.
// The page marks each larger part with a pair of comments, and each figure
// with an id:
//
//   <!-- ledger:chart --> ... <!-- /ledger:chart -->       also tables
//   <span id="record-count">12</span>
//
// If the result equals the file already on disk, the page is up to date.
export function applyToPage(html, ledger) {
  const { text, blocks } = recordView(ledger);
  let page = html;
  for (const [name, markup] of Object.entries(blocks)) {
    const region = new RegExp(`(<!-- ledger:${name} -->)[\\s\\S]*?(\\n[ \\t]*<!-- /ledger:${name} -->)`);
    if (!region.test(page)) throw new Error(`index.html has no "ledger:${name}" part to fill`);
    page = page.replace(region, (_, open, close) => `${open}\n${markup}${close}`);
  }
  for (const [id, words] of Object.entries(text)) {
    const element = new RegExp(`(<[a-z0-9]+[^>]*\\sid="${id}"[^>]*>)[^<]*(<)`);
    if (!element.test(page)) throw new Error(`index.html has no element with the id "${id}"`);
    page = page.replace(element, (_, open, close) => `${open}${escape(words)}${close}`);
  }
  return page;
}
