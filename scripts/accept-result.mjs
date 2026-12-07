#!/usr/bin/env node
// Adds a submitted measurement to the ledger. A person runs this after reading
// the issue, so nothing a stranger types reaches the public page unreviewed.
//
//   node scripts/accept-result.mjs <issue number> [--label "Hardware name"] [--by username] --proof-checked
//
// The row credits the issue's author by GitHub username. When the result was
// posted in a comment by someone else, name them with --by.
//
// A browser result's proof must be re-scored on public/verify.html first;
// --proof-checked says that was done and it held. --no-proof "reason" is for
// results made before proofs existed, and for command-line results.
//
// It reads the issue with the GitHub command-line tool, checks the result
// against the schema, writes results/issue-<number>.json and rebuilds
// everything generated from the record (the ledger, the pages, the CSV files,
// the README and the card). Commit the changes afterwards. A hardware name
// that is not hardware (a person's name, say) is replaced with --label.

import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith, proofProblem, rowFromBrowserResult } from './result-schema.mjs';
import { writeRecord } from './build-ledger.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPOSITORY = 'honestweights/honest-weights';

// The issue form's answers arrive as "### Heading" sections in the body.
export function readIssueBody(body) {
  const section = (heading) => body.split(/^### /m).find((part) => part.startsWith(heading))?.slice(heading.length).trim() ?? '';
  const hardware = section('Hardware').split('\n')[0].trim();
  const resultText = section('Result').replace(/^```\w*\n?/, '').replace(/\n?```\s*$/, '').replace(/^RESULT\s+/, '').trim();
  return { hardware, result: JSON.parse(resultText) };
}

// The native cross-check prints a differently shaped result; bring it into line.
function rowFromNativeResult(result, label, { id, source }) {
  const [identical, drafts] = String(result.identicalDrafts).split('/').map(Number);
  const [gpu, , system = ''] = String(result.machine).split(', ');
  const os = /darwin/.test(system) ? 'macOS' : /win32/.test(system) ? 'Windows' : /linux/.test(system) ? 'Linux' : 'unknown system';
  return {
    id,
    test: 'qwen3-4b-q4-native-1',
    label,
    kind: gpu === 'cpu' ? 'cpu' : 'gpu',
    runtime: 'native',
    os,
    worstMargin: result.worstMargin,
    largestScoreGap: result.largestScoreGap,
    sameRival: result.sameRival ?? null,
    identicalDrafts: identical,
    drafts,
    tamperedMargin: result.tamperedMargin,
    withinLimits: result.withinTolerance,
    measuredAt: new Date().toISOString().slice(0, 10),
    source,
  };
}

// `by` is the GitHub username credited on the record: the issue's author, or
// whoever posted the result in a comment.
export function rowFromIssue(number, body, labelOverride, by) {
  const { hardware, result } = readIssueBody(body);
  const label = (labelOverride ?? hardware).trim();
  const about = { id: `issue-${number}`, source: { type: 'issue', url: `https://github.com/${REPOSITORY}/issues/${number}` } };
  const row = result.runtime === 'browser' ? rowFromBrowserResult(result, label, about) : rowFromNativeResult(result, label, about);
  return by ? { ...row, by } : row;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const number = Number(args.find((arg) => /^\d+$/.test(arg)));
  const labelOverride = args.includes('--label') ? args[args.indexOf('--label') + 1] : undefined;
  const proofChecked = args.includes('--proof-checked');
  const noProof = args.includes('--no-proof') ? args[args.indexOf('--no-proof') + 1] : null;
  if (!number) {
    console.error('Usage: node scripts/accept-result.mjs <issue number> [--label "Hardware name"]');
    process.exit(1);
  }
  const issue = JSON.parse(execFileSync('gh', ['issue', 'view', String(number), '--repo', REPOSITORY, '--json', 'body,author'], { encoding: 'utf8' }));
  const body = issue.body;
  const by = args.includes('--by') ? args[args.indexOf('--by') + 1] : issue.author.login;
  const blocked = proofProblem(readIssueBody(body).result, { proofChecked, noProof });
  if (blocked) {
    console.error(`Not accepted yet: ${blocked}.`);
    process.exit(1);
  }
  const row = rowFromIssue(number, body, labelOverride, by);
  const problems = problemsWith(row);
  if (problems.length) {
    console.error(`Not accepted: ${problems.join('; ')}`);
    process.exit(1);
  }
  writeFileSync(path.join(root, 'results', `${row.id}.json`), `${JSON.stringify(row, null, 2)}\n`);
  const changed = writeRecord();
  console.log(`Added "${row.label}" (${row.kind}, ${row.runtime}, ${row.os}) as results/${row.id}.json, sent in by @${row.by}.`);
  console.log(`Credit them on the pull request too: "Sent in by @${row.by}" in its description, and a Co-authored-by line in the commit.`);
  console.log(`Rebuilt: ${changed.join(', ') || 'nothing else changed'}.`);
  console.log(row.withinLimits ? 'It agrees with the reference.' : 'Note: it does NOT agree with the reference at the current limits. That is a finding worth looking at.');
}
