#!/usr/bin/env node
// Builds everything that shows the record, from the accepted measurements in
// results/. Run it after adding or changing a result:
//
//   node scripts/build-ledger.mjs
//
// It writes these files, and a test fails if any of them is out of date:
//
//   public/ledger.json     the record as data, which the front page reads
//   public/index.html      the same record written into the page itself, so
//                          that it reads with scripts off
//   public/records/*.csv      each test's rows, for a spreadsheet
//   public/measure.html    the panel saying what the record covers and lacks
//   public/vision.html     where rung 1 of the ladder stands
//   README.md              the parts between its "ledger:record" and "ledger:ladder" comments
//   brand/social-card.svg  the card, which quotes the record's headline figures
//
// It also writes the display name, from brand/name.mjs, into public/style.css
// and between the "name" comments in the README and the front page.
//
// The output is committed, so the site works on plain static hosting.

import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith } from './result-schema.mjs';
import { GRAPHICS, applyToPage, applyToReadme, csvFor, csvName, recordView } from '../public/ledger-view.js';
import { cardSvg } from '../brand/social-card.mjs';
import { NAME } from '../brand/name.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The tests that rows can belong to. Rows from different tests are not
// comparable with each other: the model, the runtime and the reference differ.
const TESTS = [
  {
    id: 'smollm2-135m-q4-web-1',
    name: 'In a browser tab',
    model: 'SmolLM2 135M, 4-bit',
    drafts: 8,
    tokens: 214,
    reference: "Apple M4 graphics chip, in a browser",
    how: 'Open the measuring page and press the button.',
  },
  {
    // The model the swarm runs in a browser tab. Graphics chips only.
    id: 'qwen3.5-2b-q4-web-1',
    name: "The swarm's model, in a browser tab",
    model: 'Qwen3.5-2B, 4-bit',
    drafts: 8,
    tokens: 482,
    reference: 'Apple M4 graphics chip, in a browser',
    how: 'Open the measuring page with a graphics card and choose the swarm\'s model.',
  },
  {
    id: 'qwen3-4b-q4-native-1',
    name: 'With the native app',
    model: 'Qwen3 4B, 4-bit',
    drafts: 8,
    tokens: 225,
    reference: "Apple M4 graphics chip",
    how: 'Run `node native/crosscheck.mjs` and submit the RESULT line.',
  },
];

// Hardware worth asking for, and how to tell from a row's label that someone
// has measured it. The ledger shows the ones nobody has covered as empty seats.
const WANTED = [
  // The vision page's first rung reads graphics by the same patterns.
  ['An NVIDIA graphics card', GRAPHICS.NVIDIA, 'gpu'],
  // Graphics built into an AMD processor count as AMD graphics, but not as a
  // separate card, which is still wanted on its own (an AMD Radeon Vega 8,
  // built in, was the first AMD graphics on the record, 7 December 2026).
  ['AMD graphics', GRAPHICS.AMD, 'gpu'],
  ['A separate AMD graphics card', /\bradeon\s*(rx|pro|r[579]|hd|vii)\b|\brx ?\d{3,4}\b|\bvega (56|64)\b/i, 'gpu'],
  ['An Intel graphics chip', GRAPHICS.Intel, 'gpu'],
  ['An Intel processor', /intel|core i\d|xeon/i, 'cpu'],
  ['A Qualcomm Snapdragon chip', /snapdragon|adreno|qualcomm/i, null],
  ['A phone', /pixel|galaxy|iphone|android|ios/i, null],
];

const covers = ([, pattern, kind]) => (row) => pattern.test(`${row.label} ${row.os}`) && (!kind || row.kind === kind);

// The kinds of hardware asked for that no row covers yet.
export const stillWanted = (rows) => WANTED.filter((entry) => !rows.some(covers(entry))).map(([name]) => name);

// The first accepted row for each kind of hardware that was asked for keeps a
// note saying so: the earliest measured, then the lowest id. Nothing is typed
// by hand, so the note cannot be given to a row that did not come first.
export function noteFirsts(rows) {
  for (const entry of WANTED) {
    const earliest = rows.filter(covers(entry)).sort((a, b) => String(a.measuredAt).localeCompare(String(b.measuredAt)) || a.id.localeCompare(b.id))[0];
    if (earliest && !earliest.firstOf) earliest.firstOf = entry[0];
  }
  return rows;
}

export function buildLedger() {
  const rows = readdirSync(path.join(root, 'results'))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      const row = JSON.parse(readFileSync(path.join(root, 'results', name), 'utf8'));
      const problems = problemsWith(row);
      if (problems.length) throw new Error(`results/${name}: ${problems.join('; ')}`);
      if (`${row.id}.json` !== name) throw new Error(`results/${name}: the file name must match the row's id`);
      return row;
    });
  const wanted = stillWanted(rows);
  noteFirsts(rows);
  // The newest measurement's date, so rebuilding without changes gives the same file.
  const generatedAt = rows.map((row) => row.measuredAt).sort().at(-1) ?? null;
  return { generatedAt, tests: TESTS, wanted, rows };
}

export const ledgerText = () => `${JSON.stringify(buildLedger(), null, 1)}\n`;

// Parts written into one page only: the vision page's first rung.
const VISION_PARTS = ['rung-one'];

// The front page with the current record written into it: every part but the vision page's.
export const pageText = () => {
  const ledger = buildLedger();
  const { text, blocks } = recordView(ledger);
  const parts = [...Object.keys(text), ...Object.keys(blocks)].filter((part) => !VISION_PARTS.includes(part));
  return withName(applyToPage(readFileSync(path.join(root, 'public', 'index.html'), 'utf8'), ledger, parts));
};

// The vision page, with rung 1's status worked out from the record.
export const visionPageText = () => withName(applyToPage(readFileSync(path.join(root, 'public', 'vision.html'), 'utf8'), buildLedger(), VISION_PARTS));

// The social card drawn from the current record.
export const cardText = () => cardSvg(buildLedger());

// The display name, written wherever a file holds it: between "name" comments
// in the README, and as --name in the stylesheet.
export const withName = (text, name = NAME) =>
  text.replace(/(<!-- name -->)[^<]*(<!-- \/name -->)/g, (_, open, close) => `${open}${name}${close}`).replace(/(--name: ')[^']*(';)/, (_, open, close) => `${open}${name.replace(/['\\]/g, '\\$&')}${close}`);

// The README with the current record and name written into its marked parts.
export const readmeText = () => withName(applyToReadme(readFileSync(path.join(root, 'README.md'), 'utf8'), buildLedger()));

// The measuring page with the coverage panel written into it.
export const measurePageText = () => applyToPage(readFileSync(path.join(root, 'public', 'measure.html'), 'utf8'), buildLedger(), ['coverage']);

// The stylesheet with the display name written into it.
export const styleText = () => withName(readFileSync(path.join(root, 'public', 'style.css'), 'utf8'));

// Each test's rows as CSV, by the file each belongs in.
export const csvTexts = () => Object.fromEntries(recordView(buildLedger()).groups.map(({ test, rows }) => [`public/${csvName(test.id)}`, csvFor(rows)]));

// Everything this script writes, by file name.
export const recordFiles = () => ({
  'public/ledger.json': ledgerText(),
  'public/index.html': pageText(),
  'public/measure.html': measurePageText(),
  'public/vision.html': visionPageText(),
  'public/style.css': styleText(),
  ...csvTexts(),
  'README.md': readmeText(),
  'brand/README.md': withName(readFileSync(path.join(root, 'brand', 'README.md'), 'utf8')),
  'brand/social-card.svg': cardText(),
});

// Writes them. Returns the names of those that changed.
export function writeRecord() {
  const changed = [];
  for (const [name, text] of Object.entries(recordFiles())) {
    const file = path.join(root, name);
    if (existsSync(file) && readFileSync(file, 'utf8') === text) continue;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    changed.push(name);
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const changed = writeRecord();
  const ledger = buildLedger();
  console.log(`${ledger.rows.length} rows; still wanted: ${ledger.wanted.join(', ') || 'nothing'}`);
  console.log(changed.length ? `Rewrote: ${changed.join(', ')}` : 'Everything was already up to date.');
  if (changed.includes('brand/social-card.svg')) console.log('The card changed: make brand/social-card.png again (see "Notes for maintainers" in the README).');
}
