#!/usr/bin/env node
// Builds public/ledger.json, the file the public ledger page reads, from the
// accepted measurements in results/. Run it after adding or changing a result:
//
//   node scripts/build-ledger.mjs
//
// The output is committed, so the ledger works on plain static hosting.

import path from 'node:path';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith } from './result-schema.mjs';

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
  ['An NVIDIA graphics card', /nvidia|geforce|rtx|gtx|quadro/i, 'gpu'],
  ['An AMD graphics card', /radeon|\brx ?\d{3,4}/i, 'gpu'],
  ['An Intel graphics chip', /intel.*(arc|iris|uhd|graphics)|\barc a\d/i, 'gpu'],
  ['An Intel processor', /intel|core i\d|xeon/i, 'cpu'],
  ['A Qualcomm Snapdragon chip', /snapdragon|adreno|qualcomm/i, null],
  ['A phone', /pixel|galaxy|iphone|android|ios/i, null],
];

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
  const wanted = WANTED.filter(([, pattern, kind]) => !rows.some((row) => pattern.test(`${row.label} ${row.os}`) && (!kind || row.kind === kind))).map(([name]) => name);
  // The newest measurement's date, so rebuilding without changes gives the same file.
  const generatedAt = rows.map((row) => row.measuredAt).sort().at(-1) ?? null;
  return { generatedAt, tests: TESTS, wanted, rows };
}

export const ledgerText = () => `${JSON.stringify(buildLedger(), null, 1)}\n`;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeFileSync(path.join(root, 'public', 'ledger.json'), ledgerText());
  const ledger = buildLedger();
  console.log(`ledger.json: ${ledger.rows.length} rows; still wanted: ${ledger.wanted.join(', ') || 'nothing'}`);
}
