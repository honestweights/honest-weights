#!/usr/bin/env node
// Do the swarm's limits hold on every maker's graphics? Reads the record's rows
// for the swarm model's test (qwen3.5-2b-q4-web-1) and compares each machine
// with the limits the live swarm checks strangers by (lib/catalogue.mjs).
//
//   node scripts/check-limits.mjs [--test qwen3.5-2b-q4-web-1]
//
// For every graphics row it prints how far the machine got from each limit,
// then which makers are covered. Exits 1 if an honest machine broke a limit,
// which means the limits need widening before strangers are checked by them,
// or if NVIDIA, AMD or Intel graphics have not run the test yet.

import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Catalogue } from '../lib/catalogue.mjs';
import { GRAPHICS } from '../public/ledger-view.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SWARM_TESTS = { 'qwen3.5-2b-q4-web-1': { model: 'qwen3.5-2b-web', reference: 'crosscheck-reference-qwen3.5-2b.json' } };
const NEEDED = ['NVIDIA', 'AMD', 'Intel'];
// A machine this close to a limit passes, but is worth a second look.
const CLOSE = 0.75;

export const makerOf = (label) => Object.keys(GRAPHICS).find((maker) => GRAPHICS[maker].test(label)) ?? null;

// Each row against the limits: { row, maker, checks: [{ name, value, limit, ok, close }] }.
export function checkRows(rows, limits) {
  return rows.map((row) => {
    const checks = [
      { name: 'worst word below the top choice', value: row.worstMargin, limit: limits.marginTolerance, ok: row.worstMargin <= limits.marginTolerance },
      { name: 'largest score gap', value: row.largestScoreGap, limit: limits.scoreTolerance, ok: row.largestScoreGap <= limits.scoreTolerance },
      { name: 'same runner-up words', value: row.sameRival, limit: limits.rivalAgreement, ok: row.sameRival >= limits.rivalAgreement },
      { name: 'a changed word stands out', value: row.tamperedMargin, limit: limits.marginBan, ok: row.tamperedMargin > limits.marginBan },
    ];
    for (const check of checks) {
      check.close = check.ok && (check.name === 'same runner-up words' ? check.value < 1 - (1 - check.limit) * CLOSE : check.name === 'a changed word stands out' ? check.value < check.limit / CLOSE : check.value > check.limit * CLOSE);
    }
    return { row, maker: makerOf(row.label), checks };
  });
}

export function verdict(checked) {
  const broken = checked.filter((each) => each.checks.some((check) => !check.ok));
  const covered = NEEDED.filter((maker) => checked.some((each) => each.maker === maker));
  const missing = NEEDED.filter((maker) => !covered.includes(maker));
  return { holds: broken.length === 0 && missing.length === 0, broken, covered, missing };
}

function main() {
  const args = process.argv.slice(2);
  const test = args.includes('--test') ? args[args.indexOf('--test') + 1] : 'qwen3.5-2b-q4-web-1';
  const spec = SWARM_TESTS[test];
  if (!spec) throw new Error(`no swarm model is measured by ${test}`);
  const model = new Catalogue().get(spec.model);
  const reference = JSON.parse(readFileSync(path.join(root, 'public', spec.reference), 'utf8'));
  // The measuring page and the swarm must judge by the same limits.
  for (const name of ['marginTolerance', 'scoreTolerance', 'rivalAgreement']) {
    if (reference.limits[name] !== model[name]) throw new Error(`${name} is ${reference.limits[name]} on the measuring page but ${model[name]} in the swarm`);
  }
  const ledger = JSON.parse(readFileSync(path.join(root, 'public', 'ledger.json'), 'utf8'));
  const rows = ledger.rows.filter((row) => row.test === test && row.kind === 'gpu');
  const checked = checkRows(rows, model);
  console.log(`${model.name}: ${rows.length} graphics ${rows.length === 1 ? 'row' : 'rows'} on test ${test}`);
  for (const { row, maker, checks } of checked) {
    console.log(`\n${row.label} (${maker ?? 'maker unknown'}, ${row.os}${row.browser ? `, ${row.browser}` : ''})`);
    for (const check of checks) {
      const mark = !check.ok ? 'BROKEN' : check.close ? 'close ' : 'ok    ';
      console.log(`  ${mark} ${check.name}: ${check.value} (limit ${check.limit})`);
    }
  }
  const result = verdict(checked);
  console.log('');
  if (result.broken.length) console.log(`Limits broken by honest machines: ${result.broken.map((each) => each.row.label).join(', ')}. Widen them before strangers are checked by them.`);
  if (result.missing.length) console.log(`Not measured yet on this test: ${result.missing.join(', ')} graphics.`);
  if (result.holds) console.log(`The limits hold on NVIDIA, AMD and Intel graphics${checked.some((each) => each.maker === 'Apple') ? ', and Apple' : ''}.`);
  process.exit(result.holds ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
