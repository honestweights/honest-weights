#!/usr/bin/env node
// Adds a result to the record from the link the measuring page makes
// ("Copy a link", or the link at the end of "Copy as text"). For results sent
// by people without a GitHub account: the maintainer adds the row, with the
// person's permission, and the row says it was entered by the maintainer.
//
//   node scripts/add-from-link.mjs "<link>" --os Windows [--label "AMD Radeon RX 580"] [--browser "Chrome 142"] [--id short-name] [--by github-username] --proof-checked
//
// Paste the link into public/verify.html first; --proof-checked says its proof
// held. --no-proof "reason" is only for links made before proofs existed.
//
// --by credits whoever sent the link by their GitHub username, with their
// permission. --os is required: the link does not carry it. --label defaults to the name
// the page suggested. The row is checked against the schema before anything
// is written; then results/<id>.json is written and everything generated from
// the record is rebuilt. Commit the changes afterwards.

import path from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith, proofProblem, rowFromBrowserResult } from './result-schema.mjs';
import { writeRecord } from './build-ledger.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The page packs { label, model, result } as URL-safe base64 in ?r=.
export function readLink(link) {
  const packed = new URL(link).searchParams.get('r');
  if (!packed) throw new Error('the link has no result in it (no ?r=): use "Copy a link" on the result screen');
  const base64 = packed.replace(/-/g, '+').replace(/_/g, '/');
  const text = Buffer.from(base64 + '='.repeat((4 - (base64.length % 4)) % 4), 'base64').toString('utf8');
  const { label, result } = JSON.parse(text);
  return { label: String(label ?? ''), result };
}

const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

export function rowFromLink(link, { os, label, browser, id, by } = {}) {
  const read = readLink(link);
  const name = (label ?? read.label).trim();
  const row = rowFromBrowserResult({ ...read.result, os, browser }, name, {
    id: id ?? `maintainer-${slug(name)}-${read.result.measuredAt ?? 'undated'}`,
    source: { type: 'maintainer' },
  });
  if (row.browser === undefined) delete row.browser;
  if (by) row.by = by;
  return row;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
  const link = args.find((arg) => /^https?:\/\//.test(arg));
  if (!link || !flag('os')) {
    console.error('Usage: node scripts/add-from-link.mjs "<link>" --os Windows [--label "Name"] [--browser "Chrome 142"] [--id short-name] [--by github-username]');
    process.exit(1);
  }
  const blocked = proofProblem({ runtime: 'browser', ...readLink(link).result }, { proofChecked: args.includes('--proof-checked'), noProof: flag('no-proof') ?? null });
  if (blocked) {
    console.error(`Not added yet: ${blocked}.`);
    process.exit(1);
  }
  const row = rowFromLink(link, { os: flag('os'), label: flag('label'), browser: flag('browser'), id: flag('id'), by: flag('by') });
  const problems = problemsWith(row);
  if (problems.length) {
    console.error(`Not added: ${problems.join('; ')}`);
    process.exit(1);
  }
  const file = path.join(root, 'results', `${row.id}.json`);
  if (existsSync(file)) {
    console.error(`Not added: results/${row.id}.json already exists. Pass --id to choose another name.`);
    process.exit(1);
  }
  writeFileSync(file, `${JSON.stringify(row, null, 2)}\n`);
  const changed = writeRecord();
  console.log(`Added "${row.label}" (${row.kind}, ${row.runtime}, ${row.os}) as results/${row.id}.json.`);
  console.log(`Rebuilt: ${changed.join(', ') || 'nothing else changed'}.`);
  console.log(row.withinLimits ? 'It agrees with the reference.' : 'Note: it does NOT agree with the reference at the current limits. That is a finding worth looking at.');
}
