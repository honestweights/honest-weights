// Tests for the public ledger: the measurements in results/, the file the
// ledger page reads, and the checks that guard what strangers can submit.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith } from '../scripts/result-schema.mjs';
import { buildLedger, cardText, ledgerText, pageText } from '../scripts/build-ledger.mjs';
import { readIssueBody, rowFromIssue } from '../scripts/accept-result.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

const goodRow = () => ({
  id: 'issue-12',
  test: 'smollm2-135m-q4-web-1',
  label: 'NVIDIA RTX 4070',
  kind: 'gpu',
  runtime: 'browser',
  os: 'Windows',
  browser: 'Chrome 143',
  worstMargin: 0.4,
  largestScoreGap: 0.9,
  sameRival: 0.95,
  identicalDrafts: 6,
  drafts: 8,
  tamperedMargin: 15.7,
  withinLimits: true,
  measuredAt: '2026-12-08',
  source: { type: 'issue', url: 'https://github.com/patrickballard/gpu-swarm/issues/12' },
});

test('every accepted measurement is well formed', () => {
  const files = readdirSync(path.join(root, 'results')).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 12);
  for (const name of files) {
    const row = JSON.parse(read(`results/${name}`));
    assert.deepEqual(problemsWith(row), [], `results/${name}`);
    assert.equal(`${row.id}.json`, name);
  }
});

test('the committed ledger matches what the results build to', () => {
  // If this fails, run: node scripts/build-ledger.mjs
  assert.equal(read('public/ledger.json'), ledgerText());
  const ledger = buildLedger();
  assert.ok(ledger.wanted.includes('An NVIDIA graphics card'), 'nobody has measured an NVIDIA card yet, and the ledger should say so');
  for (const row of ledger.rows) assert.ok(ledger.tests.some((t) => t.id === row.test), `${row.id} belongs to a known test`);
});

test('the record written into the front page, and the social card, match the results', () => {
  // If either fails, run: node scripts/build-ledger.mjs
  assert.equal(read('public/index.html'), pageText(), 'the record inside public/index.html is out of date');
  assert.equal(read('brand/social-card.svg'), cardText(), 'brand/social-card.svg is out of date');
  // The chart's caption describes the native test, whatever else is in the record.
  const native = buildLedger().rows.filter((row) => row.runtime === 'native');
  assert.match(read('public/index.html'), new RegExp(`id="cap-honest">${Math.max(...native.map((row) => row.worstMargin)).toFixed(2)}<`));
});

test('the reference drafts the measuring page uses are complete', () => {
  const reference = JSON.parse(read('public/crosscheck-reference.json'));
  const count = reference.texts.length;
  assert.ok(count >= 8);
  for (const key of ['drafts', 'written', 'scores', 'margins', 'rivals']) assert.equal(reference[key].length, count, key);
  reference.drafts.forEach((draft, i) => {
    assert.equal(reference.scores[i].length, draft.length);
    assert.equal(reference.margins[i].length, draft.length);
    assert.equal(reference.rivals[i].length, draft.length);
  });
  assert.match(reference.model.revision, /^[0-9a-f]{40}$/, 'the model is pinned to an exact revision');
  assert.ok(reference.recordedOn);
});

test('a well-formed submission is accepted and anything odd is refused', () => {
  assert.deepEqual(problemsWith(goodRow()), []);
  const bad = (change, expected) => {
    const row = { ...goodRow(), ...change };
    const problems = problemsWith(row);
    assert.ok(problems.some((problem) => problem.includes(expected)), `${JSON.stringify(change)} should be refused for "${expected}", got ${JSON.stringify(problems)}`);
  };
  bad({ label: '<img src=x onerror=alert(1)>' }, 'label');
  bad({ label: 'x'.repeat(81) }, 'label');
  bad({ label: 'RTX 4070\nsecond line' }, 'label');
  bad({ os: '<b>Windows</b>' }, 'os');
  bad({ worstMargin: 'none' }, 'worstMargin');
  bad({ worstMargin: -1 }, 'worstMargin');
  bad({ sameRival: 1.5 }, 'sameRival');
  bad({ identicalDrafts: 9 }, 'identicalDrafts');
  bad({ test: 'made-up-test' }, 'test');
  bad({ measuredAt: 'yesterday' }, 'measuredAt');
  bad({ extra: 'field' }, 'unknown field');
  bad({ source: { type: 'issue', url: 'https://example.com/evil' } }, 'source.url');
  bad({ id: '../../etc/passwd' }, 'id');
  assert.deepEqual(problemsWith(null), ['not an object']);
});

test('an issue from the measuring page becomes a ledger row', () => {
  const result = {
    schema: 1, test: 'smollm2-135m-q4-web-1', runtime: 'browser', device: 'webgpu', adapter: { vendor: 'nvidia', architecture: 'lovelace' },
    renderer: 'NVIDIA GeForce RTX 4070', browser: 'Chrome 143', os: 'Windows', worstMargin: 0.31, largestScoreGap: 0.8, sameRival: 0.9626,
    identicalDrafts: 7, drafts: 8, tokens: 214, tamperedMargin: 15.6, checkMs: 400, writeMs: 1500, samePrompt: true, sameText: true,
    withinLimits: true, measuredAt: '2026-12-09',
  };
  const body = `### Hardware\n\nNVIDIA RTX 4070\n\n### Result\n\n\`\`\`json\n${JSON.stringify(result)}\n\`\`\`\n\n### Listing\n\n- [x] I am happy for this result and hardware name to be listed publicly in the ledger.\n`;
  assert.equal(readIssueBody(body).hardware, 'NVIDIA RTX 4070');
  const row = rowFromIssue(41, body);
  assert.deepEqual(problemsWith(row), []);
  assert.equal(row.id, 'issue-41');
  assert.equal(row.kind, 'gpu');
  assert.equal(row.label, 'NVIDIA RTX 4070');
  assert.equal(row.source.url, 'https://github.com/patrickballard/gpu-swarm/issues/41');
  // The adapter details and timings are not kept: the ledger holds only what it shows.
  assert.equal(row.adapter, undefined);
});

test('a pasted RESULT line from the native command becomes a ledger row', () => {
  const line = 'RESULT {"machine":"cuda, AMD Ryzen 7 5800X, linux x64","model":"qwen3-4b","samePrompt":true,"sameText":true,"worstMargin":1.1,"largestScoreGap":1.6,"sameRival":0.94,"averageScoreGap":0.02,"typicalScoreGap":0,"guessGap":0.05,"tamperedMargin":40.5,"identicalDrafts":"5/8","checkSeconds":3,"writeSeconds":6,"withinTolerance":true}';
  const body = `### Hardware\n\nNVIDIA RTX 3060\n\n### Result\n\n\`\`\`json\n${line}\n\`\`\`\n`;
  const row = rowFromIssue(42, body);
  assert.deepEqual(problemsWith(row), []);
  assert.equal(row.test, 'qwen3-4b-q4-native-1');
  assert.equal(row.kind, 'gpu');
  assert.equal(row.os, 'Linux');
  assert.equal(row.identicalDrafts, 5);
  assert.equal(row.drafts, 8);
});

test('a submission with a hostile hardware name is refused', () => {
  const body = '### Hardware\n\n<script>alert(1)</script>\n\n### Result\n\n```json\n{"runtime":"browser","test":"smollm2-135m-q4-web-1","device":"webgpu","os":"Windows","browser":"Chrome 143","worstMargin":0,"largestScoreGap":0,"sameRival":1,"identicalDrafts":8,"drafts":8,"tamperedMargin":15,"withinLimits":true,"measuredAt":"2026-12-09"}\n```\n';
  assert.ok(problemsWith(rowFromIssue(43, body)).some((problem) => problem.includes('label')));
});

// ---- what lending costs ----

test('the cost helper gives honest low and high figures', async () => {
  const { costOfLending, energyOfMeasurement, guessPowerClass, POWER_CLASSES } = await import('../public/cost.js');
  // One hour on a mid-range desktop: 150 to 300 watts is 0.15 to 0.3 units.
  const hour = costOfLending({ powerClass: 'mid-card', hours: 1, pricePerKwh: 0.3 });
  assert.deepEqual(hour.units, { low: 0.15, high: 0.3 });
  assert.deepEqual(hour.cost, { low: 0.05, high: 0.09 });
  // Without a price there is no cost: the page must not invent one.
  assert.equal(costOfLending({ powerClass: 'mid-card', hours: 1 }).cost, undefined);
  // A 30-second measurement uses a few watt-hours at most.
  const measured = energyOfMeasurement({ powerClass: 'big-card', seconds: 30 });
  assert.deepEqual(measured.wattHours, { low: 2.5, high: 5 });
  assert.throws(() => costOfLending({ powerClass: 'nope', hours: 1 }));
  assert.equal(guessPowerClass('Apple M4'), 'built-in');
  assert.equal(guessPowerClass('NVIDIA GeForce RTX 4090'), 'big-card');
  assert.equal(guessPowerClass('NVIDIA GeForce RTX 4070'), 'mid-card');
  assert.equal(guessPowerClass('AMD Radeon RX 7900 XTX'), 'big-card');
  assert.equal(guessPowerClass('Intel(R) Iris(R) Xe Graphics'), 'built-in');
  assert.equal(guessPowerClass(null), 'built-in');
  assert.equal(guessPowerClass('NVIDIA GeForce RTX 4090', { mobile: true }), 'built-in');
  for (const entry of POWER_CLASSES) assert.ok(entry.watts[0] < entry.watts[1]);
});
