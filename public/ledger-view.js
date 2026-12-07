// The record, turned from data into what the front page shows.
//
// This file touches no page: it takes the contents of ledger.json and returns
// strings. Two things use it, so that they can never disagree:
//
//   ledger.js      in the browser, to redraw the record when the page loads
//   a build step   to write the same record into index.html itself, so the
//                  page reads with scripts off: applyToPage(html, ledger)
//
// Measurements made with different tests cannot be compared, so each test has
// its own table. The headline and the chart describe one test only: the one
// run with the native app, which uses the larger model.

const SCALE = 45; // the chart runs from 0 to 45
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const SOURCES = { ci: "one of GitHub's own machines", issue: 'sent in by its owner', maintainer: "the maintainer's machine" };

const escape = (text) =>
  String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// A difference too small to show is said to be small, not rounded to nothing.
export function fixed(value, places) {
  const number = Number(value);
  if (number === 0) return '0';
  const least = 10 ** -places;
  return Math.abs(number) < least / 2 ? `under ${least.toFixed(places)}` : number.toFixed(places);
}

// An early run did not record this figure for two machines.
export const percent = (share) => (share == null ? 'not recorded' : `${(100 * share).toFixed(1).replace(/\.0$/, '')}%`);

function range(values, places) {
  const low = fixed(Math.min(...values), places);
  const high = fixed(Math.max(...values), places);
  return low === high ? low : `${low} to ${high}`;
}

const COLUMNS = [
  ['Worst honest word', (row) => fixed(row.worstMargin, 2)],
  ['Furthest from reference', (row) => fixed(row.largestScoreGap, 2)],
  ['Same runner-up', (row) => percent(row.sameRival)],
  ['One word changed', (row) => fixed(row.tamperedMargin, 1)],
  ['Wrote the same text', (row) => `${row.identicalDrafts} of ${row.drafts}`],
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
    `<div class="table-wrap" tabindex="0" role="region" aria-label="Measurements: ${escape(name)}">`,
    '  <table class="ledger" role="table">',
    '    <thead>',
    '      <tr role="row">',
    '        <th scope="col" role="columnheader">Machine</th>',
    ...COLUMNS.map(([label]) => `        <th scope="col" role="columnheader" class="num">${label}</th>`),
    '      </tr>',
    '    </thead>',
    '    <tbody>',
  ];
  for (const row of rows) {
    lines.push('      <tr role="row">', `        ${machineCell(row)}`);
    for (const [label, read] of COLUMNS) lines.push(`        <td role="cell" class="num" data-label="${label}">${escape(read(row))}</td>`);
    lines.push('      </tr>');
  }
  lines.push('    </tbody>', '  </table>', '</div>');
  return lines.map((line) => pad + line);
}

// Everything the page shows that comes from the record.
//   text    what to write inside the element with each id
//   blocks  markup for the three larger parts of the page
//   rows    the measurements the headline and the chart describe
export function recordView({ rows = [], tests = [], wanted = [] }, pad = '            ') {
  const groups = new Map();
  for (const row of rows) groups.set(row.test, [...(groups.get(row.test) ?? []), row]);
  const about = (id) => tests.find((test) => test.id === id) ?? { id, name: `Test ${id}`, model: '' };
  const nameOf = (id, joiner) => [about(id).name, about(id).model].filter(Boolean).join(joiner);

  // The headline's test: the native one, or failing that the one with most rows.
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
    tables.push(`${pad}<h3 class="record-heading">${escape(nameOf(id, ' · '))}</h3>`, `${pad}<p class="fine">${facts}</p>`, ...table(group, nameOf(id, ' · '), pad));
  }

  const gaps = first.map((row) => row.largestScoreGap);
  const swapped = first.map((row) => row.tamperedMargin);
  const place = (value) => `${Math.min(99.6, Math.max(0.4, (100 * value) / SCALE)).toFixed(2)}%`;
  const kinds = new Set(rows.map((row) => row.label)).size;

  return {
    rows: first,
    text: {
      'h1-count': WORDS[first.length] ?? String(first.length),
      'h1-gap': String(Math.max(1, Math.ceil(Math.max(...gaps)))),
      'h1-swapped': String(Math.floor(Math.min(...swapped))),
      'fig-count': String(rows.length),
      'fig-kinds': String(kinds),
      'fig-gap': fixed(Math.max(...gaps), 2),
      'fig-swapped': range(swapped, 1),
      'fig-wanted': String(wanted.length),
      'fig-test': `${nameOf(firstId, ', ')}: ${first.length} measurements`,
      'chart-honest': range(first.map((row) => row.worstMargin), 2),
      'chart-swapped': range(swapped, 1),
    },
    blocks: {
      tables: tables.join('\n'),
      wanted: wanted
        .map((item) => `${pad}<li><strong>${escape(typeof item === 'string' ? item : item.label)}</strong> Nobody yet. <a href="measure.html">Be the first.</a></li>`)
        .join('\n'),
      marks: [
        ...first.map((row) => `${pad}<span class="gap-mark" style="left: ${place(row.worstMargin)}"></span>`),
        `${pad}<span class="gap-mark swapped" style="left: ${place(swapped.reduce((sum, value) => sum + value, 0) / swapped.length)}"></span>`,
      ].join('\n'),
    },
  };
}

// Writes the record into the text of index.html and returns the new text.
// The page marks each larger part with a pair of comments, and each figure
// with an id:
//
//   <!-- ledger:tables --> ... <!-- /ledger:tables -->     also wanted, marks
//   <dd id="fig-count">12</dd>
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
