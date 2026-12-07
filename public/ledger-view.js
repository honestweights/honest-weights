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
const SOURCES = { ci: "one of GitHub's own machines", issue: 'sent in through an issue', maintainer: "the maintainer's machine" };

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

// Two drawings of the same chart: one for a wide screen and one for a phone,
// so the dots are the same size on both. Each leaves 1.25% clear at the ends,
// which is where the page places the axis labels.
export const CHARTS = {
  wide: { width: 640, height: 72, line: 36, left: 8, right: 632, radius: 3.6 },
  narrow: { width: 320, height: 72, line: 36, left: 4, right: 316, radius: 3.6 },
};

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

const acrossOn = (chart) => (value) => placeDots([value], chart)[0].x;

// The drawing itself, as the inside of an <svg> whose viewBox is the chart's
// width and height.
//   rows     measurements of one test
//   yours    optionally, a result to show among them: { worstMargin, off },
//            where off means outside the limits; or { waiting: true } for the
//            dashed ring shown before there is a result
//   swapped  a changed-word figure to draw when there are no rows to take it from
export function chartMarkup(rows, yours = null, pad = '', swapped = null, chart = CHARTS.wide) {
  const across = acrossOn(chart);
  const lines = [`<line class="line" x1="0" y1="${chart.line}" x2="${chart.width}" y2="${chart.line}"/>`];
  // Your dot takes its place among the others, so it is placed with them.
  const landed = yours && !yours.waiting;
  const values = rows.map((row) => row.worstMargin);
  if (landed) values.push(yours.worstMargin);
  const placed = placeDots(values, chart);
  const mine = landed ? placed.findIndex((dot) => Math.abs(dot.x - across(yours.worstMargin)) < 0.05) : -1;
  placed.forEach((dot, index) => {
    if (index !== mine) lines.push(`<circle class="ink" cx="${dot.x.toFixed(1)}" cy="${dot.y.toFixed(1)}" r="${chart.radius}"/>`);
  });
  const changed = rows.length ? rows.reduce((sum, row) => sum + row.tamperedMargin, 0) / rows.length : swapped;
  if (changed != null) lines.push(`<circle class="off" cx="${across(changed).toFixed(1)}" cy="${chart.line}" r="${chart.radius}"/>`);
  if (mine >= 0) {
    const dot = placed[mine];
    lines.push(`<circle class="yours${yours.off ? ' off' : ''}" cx="${dot.x.toFixed(1)}" cy="${dot.y.toFixed(1)}" r="${(chart.radius + 0.4).toFixed(1)}"/>`);
  }
  // Before there is a result, a dashed ring waits above the line. It is not
  // placed at any value, because nothing has been measured yet.
  if (yours?.waiting) lines.push(`<circle class="waiting" cx="${(chart.width / 2).toFixed(1)}" cy="${(chart.line - 22).toFixed(1)}" r="${(chart.radius + 0.4).toFixed(1)}"/>`);
  return lines.map((line) => pad + line).join('\n');
}

// ---- where it came from, and the data itself -----------------------------------

const newest = (rows) => rows.map((row) => row.measuredAt).filter(Boolean).sort().at(-1) ?? 'not dated';
const kindsIn = (rows) => new Set(rows.map((row) => row.label)).size;
// Not "data/": the repository ignores folders of that name, which hold a coordinator's saved state.
export const csvName = (testId) => `records/${String(testId).replace(/[^a-z0-9.-]/gi, '-')}.csv`;

// One line under every chart and table: the test, the model, how many rows
// and how recent, the licence, the data and the method.
function sourceLine(test, rows, pad, method = '#how') {
  const parts = [`Source: test ${escape(test.id)}`, test.model ? escape(test.model) : null].filter(Boolean).join(', ');
  return (
    `${pad}<p class="fine">${parts}; ${rows.length} ${rows.length === 1 ? 'measurement' : 'measurements'}, the latest on ${escape(newest(rows))}. ` +
    `Licence: AGPL version 3. <a href="${csvName(test.id)}">CSV</a> · <a href="${method}">Method</a></p>`
  );
}

// The same rows as a spreadsheet can read them.
const CSV_FIELDS = ['id', 'test', 'label', 'kind', 'runtime', 'os', 'browser', 'worstMargin', 'largestScoreGap', 'sameRival', 'identicalDrafts', 'drafts', 'tamperedMargin', 'withinLimits', 'measuredAt', 'by'];

export function csvFor(rows) {
  const cell = (value) => {
    const text = value == null ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [[...CSV_FIELDS, 'source'].join(',')];
  for (const row of rows) lines.push([...CSV_FIELDS.map((field) => cell(row[field])), cell(row.source?.url || row.source?.type)].join(','));
  return `${lines.join('\n')}\n`;
}

// The cluster and the outlier in plain characters, for a README or a terminal:
// one "o" for each honest measurement, stacked over the whole number nearest
// its value, and an "X" where the same answers land with one word changed.
export function textSpread(rows) {
  const columns = new Map();
  for (const row of rows) {
    const column = Math.min(SCALE, Math.round(row.worstMargin));
    columns.set(column, (columns.get(column) ?? 0) + 1);
  }
  const swapped = Math.min(SCALE, Math.round(rows.reduce((sum, row) => sum + row.tamperedMargin, 0) / rows.length));
  const height = Math.max(...columns.values());
  const lines = [];
  for (let level = height; level >= 1; level--) {
    let line = '';
    for (let column = 0; column <= SCALE; column++) {
      line += (columns.get(column) ?? 0) >= level ? 'o' : level === 1 && column === swapped ? 'X' : ' ';
    }
    lines.push(line.trimEnd());
  }
  lines.push('+--+------+---------+---------+---------+----', '0  3      10        20        30        40');
  return lines.join('\n');
}

// "An NVIDIA graphics card" inside a sentence: only the article loses its capital.
// Lower-cases the first letter for use mid-sentence, but leaves a name in capitals (AMD, NVIDIA) alone.
const lowerFirst = (text) => (/^An? /.test(text) ? text.replace(/^A/, 'a') : /^[A-Z]{2}/.test(text) ? text : text.charAt(0).toLowerCase() + text.slice(1));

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
  const linked = /^https:\/\//.test(url);
  // A row sent in through an issue credits its sender by GitHub username, linked to their profile.
  const credited = row.source?.type === 'issue' && row.by;
  const issue = linked ? `<a href="${escape(url)}">issue ${escape(url.split('/').pop())}</a>` : '';
  const source = credited
    ? ` · sent in by <a href="https://github.com/${encodeURIComponent(row.by)}">@${escape(row.by)}</a>${issue ? ` on ${issue}` : ''}`
    : !words ? '' : ` · ${linked ? `<a href="${escape(url)}">${words}</a>` : words}`;
  // The first accepted row for a kind of hardware nobody had measured keeps that note for good.
  const first = row.firstOf ? `<span class="whence first">The first ${escape(lowerFirst(String(row.firstOf)).replace(/^an? /, ''))} on the record.</span>` : '';
  return `<td role="cell">${escape(row.label)}<span class="whence">${escape(how)}${source}</span>${first}</td>`;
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
    const kinds = kindsIn(group);
    let facts = `${group.length} ${group.length === 1 ? 'measurement' : 'measurements'} on ${inWords(kinds)} ${kinds === 1 ? 'kind' : 'kinds'} of hardware`;
    if (test.drafts) facts += `, of the same ${test.drafts} passages (${test.tokens} word pieces)`;
    facts += '. A machine measured two ways counts twice.';
    if (test.reference) facts += ` Reference: ${escape(test.reference)}.`;
    if (test.how) facts += ` To add one: ${withCode(test.how)}`;
    tables.push(`${pad}<h3>${escape(nameOf(id))}</h3>`, `${pad}<p class="fine">${facts}</p>`, ...table(group, nameOf(id), pad), sourceLine(test, group, pad));
  }

  const swapped = first.reduce((sum, row) => sum + row.tamperedMargin, 0) / first.length;
  // The status line names the two kinds of card people most expect to see.
  const missing = ['NVIDIA', 'AMD'].filter((maker) => wanted.some((item) => String(item.label ?? item).includes(`${maker} graphics card`)));

  return {
    rows: first,
    text: {
      'cap-count': inWords(first.length),
      'cap-honest': fixed(Math.max(...first.map((row) => row.worstMargin))),
      'cap-swapped': swapped.toFixed(1),
      // One count on the screen: the status line uses the chart's.
      'status-count': inWords(first.length),
      'status-missing': missing.length ? `, none of them on an ${missing.join(' or ')} card` : '',
    },
    blocks: {
      chart: chartMarkup(first, null, pad, null, CHARTS.wide),
      'chart-narrow': chartMarkup(first, null, pad, null, CHARTS.narrow),
      'chart-source': sourceLine(about(firstId), first, pad.slice(2)),
      tables: tables.join('\n'),
      coverage: coverage({ rows, wanted }, pad.slice(2)),
      // Only the vision page has this part.
      'rung-one': rungOneMarkup({ rows }, pad),
    },
    // For the README and the data files.
    groups: ordered.map(([id, group]) => ({ test: about(id), rows: group })),
    wanted: wanted.map((item) => lowerFirst(String(item.label ?? item))),
  };
}

// The part of the README that quotes the record: the spread drawn in text,
// the figures in words, and where they came from. Markdown.
export function readmeBlock(ledger) {
  const { rows, text, groups, wanted } = recordView(ledger);
  const [main, ...others] = groups;
  const elsewhere = others.reduce((sum, group) => sum + group.rows.length, 0);
  return [
    '```text',
    textSpread(rows),
    '```',
    '',
    `Each \`o\` is one honest measurement, and \`X\` is the same answers with one word changed. The scale is how far the least likely word in an answer sat below the model's own first choice, in points of the model's own score. The ${text['cap-count']} honest measurements landed between 0 and ${text['cap-honest']}. The changed word landed at about ${text['cap-swapped']}. Anything up to 3 is accepted as honest.`,
    '',
    `Source: test ${main.test.id}, ${main.test.model}; ${main.rows.length} measurements, the latest on ${newest(main.rows)}. [CSV](public/${csvName(main.test.id)}) · [every row](public/ledger.json) · [method](#how-it-works)` +
      (elsewhere ? `\n\n${elsewhere === 1 ? 'One more measurement was' : `${inWords(elsewhere).replace(/^./, (c) => c.toUpperCase())} more measurements were`} made in a browser tab with a much smaller model. They are kept apart, because the two tests cannot be compared.` : ''),
    '',
    wanted.length ? `Nobody has measured yet: ${wanted.join(', ')}.` : 'Every kind of hardware on the list has been measured at least once.',
  ].join('\n');
}

// Writes the record into the README's text, between its two marker comments,
// and rung 1's status into the line between its "ledger:ladder" comments.
export function applyToReadme(readme, ledger) {
  const region = /(<!-- ledger:record -->)[\s\S]*?(<!-- \/ledger:record -->)/;
  if (!region.test(readme)) throw new Error('README.md has no "ledger:record" part to fill');
  const ladder = /(<!-- ledger:ladder -->)[^\n]*?(<!-- \/ledger:ladder -->)/;
  if (!ladder.test(readme)) throw new Error('README.md has no "ledger:ladder" part to fill');
  return readme
    .replace(region, (_, open, close) => `${open}\n${readmeBlock(ledger)}\n${close}`)
    .replace(ladder, (_, open, close) => `${open}${rungOneWords(ledger)}${close}`);
}

// ---- the first rung of the ladder (vision.html and the README) ----------------
//
// Rung 1 is reached when graphics from all four makers are on the record,
// measured by people outside the project. It is worked out from the rows
// alone, so the page can never say more than the record does. "Outside the
// project" means a row that came in through an issue: not the maintainer's
// machine, and not one of GitHub's.

// How to tell from a row that it measured each maker's graphics. The build
// script asks for the first three by the same patterns.
export const GRAPHICS = {
  NVIDIA: /nvidia|geforce|rtx|gtx|quadro/i,
  AMD: /radeon|\brx ?\d{3,4}/i,
  Intel: /intel.*(arc|iris|uhd|graphics)|\barc a\d/i,
  Apple: /\bapple\b/i,
};

const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

export function rungOne({ rows = [] }) {
  const makers = Object.entries(GRAPHICS).map(([maker, pattern]) => {
    const measured = rows.filter((row) => row.kind === 'gpu' && pattern.test(`${row.label} ${row.os ?? ''}`));
    return { maker, on: measured.length > 0, outside: measured.some((row) => row.source?.type === 'issue') };
  });
  const on = makers.filter((m) => m.on).map((m) => m.maker);
  const missing = makers.filter((m) => !m.on).map((m) => m.maker);
  const outside = makers.filter((m) => m.outside).map((m) => m.maker);
  const sent = rows.filter((row) => row.source?.type === 'issue').length;
  return { done: outside.length === makers.length, of: makers.length, on, missing, outside, sent };
}

// Where rung 1 stands: its status, then the gap, in words.
export function rungOneStatus(ledger) {
  const { done, of, on, missing, outside, sent } = rungOne(ledger);
  const share = on.length === of ? `all ${inWords(of)}` : on.length ? `${inWords(on.length)} of the ${inWords(of)}` : `none of the ${inWords(of)}`;
  const gap = [
    `On the record: graphics from ${share} makers${on.length && missing.length ? ` (${listed(on)})` : ''}.`,
    missing.length ? `Not yet: ${listed(missing)}.` : '',
    `Rows sent in by people outside the project: ${sent ? inWords(sent) : 'none yet'}${sent && !done ? `, with graphics from ${outside.length ? listed(outside) : 'none of the four makers'}` : ''}.`,
  ];
  return { done, state: done ? 'Done' : 'In progress', gap: gap.filter(Boolean).join(' ') };
}

export const rungOneWords = (ledger) => {
  const { state, gap } = rungOneStatus(ledger);
  return `${state}. ${gap}`;
};

function rungOneMarkup(ledger, pad) {
  const { done, state, gap } = rungOneStatus(ledger);
  return `${pad}<p class="stands"><strong class="state ${done ? 'done' : 'now'}">${state}.</strong> ${escape(gap)}</p>`;
}

// What the record covers and what it lacks, in two sentences. Both come from
// the ledger: the kinds of hardware its rows name, and its list of kinds
// nobody has measured yet. Nothing here is typed by hand.
export function coverage({ rows = [], wanted = [] }, pad = '') {
  const have = [...new Set(rows.map((row) => row.label))].sort((a, b) => a.localeCompare(b));
  const lack = wanted.map((item) => lowerFirst(String(item.label ?? item)));
  return [
    `${pad}<p><strong>On the record:</strong> ${have.map(escape).join(', ')}.</p>`,
    lack.length
      ? `${pad}<p><strong>Not on the record yet:</strong> ${lack.map(escape).join(', ')}. The first of each to be accepted keeps a note saying so.</p>`
      : `${pad}<p>Every kind of hardware on the list has been measured at least once.</p>`,
  ].join('\n');
}

// One true ask, made from what the record lacks. Nothing if it lacks nothing.
export function askFor({ wanted = [] }) {
  const first = wanted[0] && lowerFirst(String(wanted[0].label ?? wanted[0]));
  return first ? `Know someone with ${first}? Send them this page.` : '';
}

// A result as a few lines of plain text, to paste anywhere: the machine's
// name, where it landed, and where one changed word lands, on the same line
// from 0 to 45.
export function shareText({ label, result, url }) {
  const column = (value) => Math.min(SCALE, Math.round(value));
  const line = Array.from({ length: SCALE + 1 }, () => '-');
  line[column(result.tamperedMargin)] = 'X';
  line[column(result.worstMargin)] = 'O';
  const within = Boolean(result.withinLimits);
  return [
    `${label || 'My machine'} ${within ? 'agrees with the others.' : 'lands outside the honest cluster.'}`,
    line.join(''),
    '0  3      10        20        30        40',
    `O this machine: ${fixed(result.worstMargin)}   X one word changed: ${Number(result.tamperedMargin).toFixed(1)}`,
    'The same AI model, scored on different computers. Where does yours land?',
    url,
  ]
    .filter(Boolean)
    .join('\n');
}

// Writes the record into the text of index.html and returns the new text.
// The page marks each larger part with a pair of comments, and each figure
// with an id:
//
//   <!-- ledger:chart --> ... <!-- /ledger:chart -->       also tables
//   <span id="record-count">12</span>
//
// If the result equals the file already on disk, the page is up to date.
// `only` names the parts a page has, for a page that holds just some of them.
export function applyToPage(html, ledger, only = null) {
  const { text, blocks } = recordView(ledger);
  let page = html;
  for (const [name, markup] of Object.entries(blocks)) {
    if (only && !only.includes(name)) continue;
    const region = new RegExp(`(<!-- ledger:${name} -->)[\\s\\S]*?(\\n[ \\t]*<!-- /ledger:${name} -->)`);
    if (!region.test(page)) throw new Error(`the page has no "ledger:${name}" part to fill`);
    page = page.replace(region, (_, open, close) => `${open}\n${markup}${close}`);
  }
  for (const [id, words] of Object.entries(text)) {
    if (only && !only.includes(id)) continue;
    const element = new RegExp(`(<[a-z0-9]+[^>]*\\sid="${id}"[^>]*>)[^<]*(<)`);
    if (!element.test(page)) throw new Error(`the page has no element with the id "${id}"`);
    page = page.replace(element, (_, open, close) => `${open}${escape(words)}${close}`);
  }
  return page;
}
