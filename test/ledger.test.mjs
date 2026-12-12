// Tests for the public ledger: the measurements in results/, the file the
// ledger page reads, and the checks that guard what strangers can submit.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { problemsWith } from '../scripts/result-schema.mjs';
import { buildLedger, ledgerText, noteFirsts, recordFiles, stillWanted, withName } from '../scripts/build-ledger.mjs';
import { applyToPage, askFor, coverage, recordView, rungOneWords, shareText } from '../public/ledger-view.js';
import { NAME } from '../brand/name.mjs';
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
  source: { type: 'issue', url: 'https://github.com/honestweights/honest-weights/issues/12' },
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
  // What is still wanted must follow from the rows, never be written by hand.
  const hasNvidia = ledger.rows.some((row) => row.kind === 'gpu' && /nvidia/i.test(row.label));
  assert.equal(ledger.wanted.includes('An NVIDIA graphics card'), !hasNvidia, 'the NVIDIA gap should close exactly when an NVIDIA row exists');
  for (const row of ledger.rows) assert.ok(ledger.tests.some((t) => t.id === row.test), `${row.id} belongs to a known test`);
});

test('the record written into the front page, and the social card, match the results', () => {
  // If any of these fails, run: node scripts/build-ledger.mjs
  // The front page, each test's CSV, the README's quoted figures and the card.
  for (const [name, text] of Object.entries(recordFiles())) assert.equal(read(name), text, `${name} is out of date`);
  // The chart's caption describes the native test, whatever else is in the record.
  const native = buildLedger().rows.filter((row) => row.runtime === 'native');
  assert.match(read('public/index.html'), new RegExp(`id="cap-honest">${Math.max(...native.map((row) => row.worstMargin)).toFixed(2)}<`));
});

test('the reference drafts of every browser test are complete', async () => {
  const { TESTS } = await import('../public/crosscheck-engine.js');
  const ledgerTests = buildLedger().tests.map((test) => test.id);
  for (const [id, file] of Object.entries(TESTS)) {
    const reference = JSON.parse(read(`public/${file}`));
    assert.equal(reference.test, id, `${file} belongs to test ${id}`);
    assert.ok(ledgerTests.includes(id), `the record knows test ${id}`);
    const count = reference.texts.length;
    assert.ok(count >= 8, file);
    for (const key of ['drafts', 'written', 'scores', 'margins', 'rivals']) assert.equal(reference[key].length, count, `${file}: ${key}`);
    reference.drafts.forEach((draft, i) => {
      assert.ok(draft.length > 0, `${file}: draft ${i} is empty`);
      assert.equal(reference.scores[i].length, draft.length);
      assert.equal(reference.margins[i].length, draft.length);
      assert.equal(reference.rivals[i].length, draft.length);
    });
    assert.match(reference.model.revision, /^[0-9a-f]{40}$/, `${file}: the model is pinned to an exact revision`);
    assert.ok(reference.recordedOn, file);
    // The record's description of the test matches its reference file.
    const described = buildLedger().tests.find((test) => test.id === id);
    assert.equal(described.drafts, count, `${id}: the record says how many texts`);
    assert.equal(described.tokens, reference.drafts.flat().length, `${id}: the record says how many word pieces`);
  }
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
  bad({ source: { type: 'issue', url: 'https://github.com/a/b/issues/1' }, by: '<script>' }, 'by');
  bad({ source: { type: 'issue', url: 'https://github.com/a/b/issues/1' }, by: 'has space' }, 'by');
  bad({ source: { type: 'issue', url: 'https://github.com/a/b/issues/1' }, by: '-leading-hyphen' }, 'by');
  bad({ source: { type: 'ci' }, by: 'LynksMD' }, 'by');
  assert.deepEqual(problemsWith({ ...goodRow(), source: { type: 'issue', url: 'https://github.com/a/b/issues/1' }, by: 'Lynks-MD2' }), []);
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
  assert.equal(row.source.url, 'https://github.com/honestweights/honest-weights/issues/41');
  // The adapter details and timings are not kept: the ledger holds only what it shows.
  assert.equal(row.adapter, undefined);
  // Whoever sent it in is credited by GitHub username, and only when known.
  assert.equal(row.by, undefined);
  const credited = rowFromIssue(41, body, undefined, 'ada');
  assert.equal(credited.by, 'ada');
  assert.deepEqual(problemsWith(credited), []);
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

// ---- the coverage panel, the text to share, and the name ------------------------

test('the coverage panel on both pages says what the record covers, and nothing about what it lacks', () => {
  const ledger = buildLedger();
  const panel = coverage(ledger, '          ');
  // Both pages hold exactly what the ledger builds to. (The staleness test
  // above compares whole files; this one says which part, if it fails.)
  for (const page of ['public/index.html', 'public/measure.html']) {
    const html = read(page);
    const held = html.slice(html.indexOf('<!-- ledger:coverage -->'), html.indexOf('<!-- /ledger:coverage -->'));
    assert.ok(held.includes(panel), `${page} is out of date: run "node scripts/build-ledger.mjs"`);
  }
  // Every label in the record is named as present; what is missing is not published.
  for (const row of ledger.rows) assert.ok(panel.includes(row.label.replace(/&/g, '&amp;')), `present: ${row.label}`);
  for (const kind of ledger.wanted) assert.ok(!panel.includes(kind.charAt(0).toLowerCase() + kind.slice(1)), `names a missing kind: ${kind}`);
  assert.ok(!/not on the record|yet/i.test(panel));
  // The panel never claims a kind is missing when a row covers it.
  for (const kind of ledger.wanted) assert.ok(!ledger.rows.some((row) => row.firstOf === kind));
});

test('the coverage panel updates itself when a missing kind arrives', () => {
  // Start from the real record with any NVIDIA graphics taken out, so the
  // test keeps working whatever the record holds.
  const real = buildLedger();
  const without = noteFirsts(real.rows.filter((row) => !(row.kind === 'gpu' && /nvidia/i.test(row.label))).map((row) => ({ ...row })));
  const before = { ...real, rows: without, wanted: stillWanted(without) };
  assert.ok(before.wanted.includes('An NVIDIA graphics card'));
  const first = { ...goodRow(), id: 'issue-12', measuredAt: '2027-01-02', source: { type: 'issue', url: 'https://github.com/honestweights/honest-weights/issues/12' } };
  const second = { ...goodRow(), id: 'issue-30', label: 'NVIDIA RTX 3060', measuredAt: '2027-02-01', source: { type: 'issue', url: 'https://github.com/honestweights/honest-weights/issues/30' } };
  // Given in the wrong order, to show that the note goes by date and not by position.
  const rows = noteFirsts([second, first, ...before.rows.map((row) => ({ ...row }))]);
  const after = { ...before, rows, wanted: stillWanted(rows) };

  assert.ok(!after.wanted.includes('An NVIDIA graphics card'));
  assert.equal(first.firstOf, 'An NVIDIA graphics card');
  assert.equal(second.firstOf, undefined, 'only the first row of a kind keeps the note');
  const have = coverage(after);
  assert.ok(have.includes('NVIDIA RTX 4070') && have.includes('NVIDIA RTX 3060'));
  // After measuring, the page asks for the first kind still missing, whatever the record holds.
  const next = after.wanted[0];
  assert.equal(askFor(after), `Know someone with ${next.charAt(0).toLowerCase() + next.slice(1)}? Send them this page.`);

  // The note is written beside the first row in the table, once, and the name
  // of whoever sent it in is shown only when the row carries one.
  const tables = recordView({ ...after, rows: rows.map((row) => (row === first ? { ...row, by: 'Ada <b>' } : row)) }).blocks.tables;
  assert.equal(tables.split('The first NVIDIA graphics card on the record.').length - 1, 1);
  assert.ok(tables.includes('sent in by <a href="https://github.com/Ada%20%3Cb%3E">@Ada &lt;b&gt;</a>'), 'a name is shown as text, never as markup');
  assert.ok(!tables.includes('Ada <b>'));

  // With nothing missing, there is nothing to ask for.
  assert.equal(askFor({ wanted: [] }), '');
});

test('a page that lacks a part it is meant to hold is refused', () => {
  assert.throws(() => applyToPage('<p>no parts here</p>', buildLedger(), ['coverage']), /ledger:coverage/);
});

test('a result copied as text names the machine and draws where it landed', () => {
  const result = { worstMargin: 0.8966, tamperedMargin: 40.63, withinLimits: true };
  const lines = shareText({ label: 'Apple M4', result, url: 'https://example.org/measure.html' }).split('\n');
  assert.equal(lines[0], 'Apple M4 agrees with the others.');
  // One line from 0 to 45: the machine at 1, the changed word at 41.
  assert.equal(lines[1].length, 46);
  assert.equal(lines[1].indexOf('O'), 1);
  assert.equal(lines[1].indexOf('X'), 41);
  assert.equal(lines[1].replace(/[OX]/g, '-'), '-'.repeat(46));
  // The scale's numbers sit under the columns they name.
  for (const mark of [0, 3, 10, 20, 30, 40]) assert.equal(lines[2].indexOf(String(mark)), mark);
  assert.ok(lines[3].includes('0.90') && lines[3].includes('40.6'));
  assert.equal(lines.at(-1), 'https://example.org/measure.html');

  // Outside the limits it says so, a far result stays on the line, and no
  // address means no last line.
  const far = shareText({ label: '', result: { worstMargin: 80, tamperedMargin: 12, withinLimits: false } }).split('\n');
  assert.equal(far[0], 'My machine lands outside the honest cluster.');
  assert.equal(far[1].indexOf('O'), 45);
  assert.equal(far[1].length, 46);
  assert.ok(!far.some((line) => line.startsWith('http')));
  // It is short enough to paste anywhere, and makes no claim of rank.
  const whole = far.join('\n');
  assert.ok(whole.length < 400);
  assert.ok(!/rank|percentile|top \d|better than/i.test(whole));
});

test('the display name is decided in one place', () => {
  // Every file that shows the name gets it from brand/name.mjs, through the build script.
  assert.ok(read('public/style.css').includes(`--name: '${NAME}';`));
  assert.ok(read('README.md').startsWith(`# <!-- name -->${NAME}<!-- /name -->`));
  assert.ok(read('brand/social-card.svg').includes(`>${NAME}</text>`));
  // Changing the one constant changes them all...
  const renamed = withName(read('README.md') + read('public/style.css'), 'Another Name');
  assert.ok(!renamed.includes(NAME) && renamed.includes("--name: 'Another Name';"));
  // ...and nothing else in the pages, scripts or brand files spells the name out.
  const folders = ['public', 'brand', 'scripts', '.github/ISSUE_TEMPLATE'];
  const spelled = folders.flatMap((folder) =>
    readdirSync(path.join(root, folder))
      .filter((name) => /\.(html|js|mjs|css|svg|md|yml)$/.test(name))
      .map((name) => `${folder}/${name}`)
      // A name between "name" comments is written by the build script, so it does not count.
      .filter((file) => !['brand/name.mjs', 'public/style.css', 'brand/social-card.svg'].includes(file) && read(file).replace(/<!-- name -->[^<]*<!-- \/name -->/g, '').includes(NAME)),
  );
  assert.deepEqual(spelled, []);
});

test('the measuring page names every field a result contains and every host it contacts', () => {
  const page = read('public/measure.html');
  const section = page.slice(page.indexOf('<section id="records">'), page.indexOf('</section>', page.indexOf('<section id="records">')));
  // The fields are read from the measuring code itself, so a field added there
  // without being named on the page fails here.
  const engine = read('public/crosscheck-engine.js');
  const from = engine.indexOf('return {', engine.indexOf('export async function measure('));
  const fields = [...engine.slice(from, engine.indexOf('};', from)).matchAll(/^\s+(\w+)[:,]/gm)].map((match) => match[1]);
  assert.ok(fields.length >= 20 && fields.includes('renderer') && fields.includes('writeMs'), 'the result fields could not be read from the engine');
  for (const field of fields) assert.ok(section.includes(`<code>${field}</code>`), `"${field}" is in a result but not named on the page`);

  // Every outside address in the pages and their scripts belongs to a host the page names.
  // raw.githubusercontent.com serves the link-preview picture. Only preview
  // robots fetch it; no page loads it, so it is not on the contacted list.
  // arxiv.org is linked from the method, as prior art to read; no page loads anything from it.
  // The swarm's coordinator is named in the head of the front, lending, board
  // and job pages. The measuring page never contacts it.
  // x.com is where the front page's "Post it on X" link goes when an asker
  // presses it; no page loads anything from it. honestweights.github.io is
  // this site's own address, put into what an asker shares and what a phone
  // passes on from the lending page.
  const coordinator = 'honest-weights.widgetworks.workers.dev';
  const named = ['cdn.jsdelivr.net', 'huggingface.co', 'github.com', 'localscore.ai', 'raw.githubusercontent.com', 'arxiv.org', 'x.com', 'honestweights.github.io', coordinator];
  assert.ok(!read('public/measure.html').includes(coordinator) && !read('public/measure.js').includes(coordinator), 'the measuring page must not contact the coordinator');
  for (const host of ['cdn.jsdelivr.net', 'huggingface.co', 'hf.co']) assert.ok(section.includes(`<code>${host}</code>`), `${host} is not listed`);
  const files = readdirSync(path.join(root, 'public')).filter((name) => /\.(html|js)$/.test(name));
  for (const file of files) {
    for (const [, host] of read(`public/${file}`).matchAll(/https:\/\/([a-z0-9.-]+)/g)) {
      assert.ok(named.includes(host), `public/${file} mentions ${host}, which the measuring page does not account for`);
    }
  }
});

test('a link to the front or measuring page previews with the social card', () => {
  for (const file of ['public/index.html', 'public/measure.html']) {
    const page = read(file);
    const meta = (key) => page.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1];
    for (const key of ['og:title', 'og:description', 'og:image', 'og:image:alt']) assert.ok(meta(key), `${file} has no ${key}`);
    assert.equal(meta('twitter:card'), 'summary_large_image', file);
    // The picture is the repository's own card, so it exists and is the size the tags say.
    const image = meta('og:image').match(/^https:\/\/raw\.githubusercontent\.com\/honestweights\/honest-weights\/main\/(.+)$/)?.[1];
    assert.ok(image && existsSync(path.join(root, image)), `${file}: og:image is not a file in this repository`);
    assert.equal(`${meta('og:image:width')}x${meta('og:image:height')}`, '1280x640', file);
    // No figure in a preview: it would go stale when the record grows.
    assert.ok(!/\d/.test(meta('og:image:alt') + meta('og:description')), `${file}: a figure in the preview text`);
  }
});

test('the pages and the README say who made this, and what adding a row needs', () => {
  const credit = 'Built with heavy help from Claude, an AI model.';
  assert.ok(read('README.md').includes(credit));
  assert.ok(read('public/index.html').includes(credit));
  for (const file of ['README.md', 'public/index.html', 'public/measure.html']) {
    assert.ok(read(file).includes('Measuring needs no account. Adding a row needs a GitHub account.'), file);
  }
  for (const file of ['README.md', 'public/index.html']) {
    assert.ok(read(file).includes('abhijitramesh/webgpu-bench') && read(file).includes('localscore.ai'), file);
  }
  for (const file of ['public/measure.html', '.github/ISSUE_TEMPLATE/measurement.yml', 'README.md']) {
    assert.ok(/aim to do that\s+within 48 hours/.test(read(file)), file);
  }
});

test('the vision page says where rung 1 stands from the record, never by hand', () => {
  // Whatever the record holds today, the page and the README say exactly what
  // the record builds to.
  const now = rungOneWords(buildLedger());
  assert.match(now, /^(In progress|Done)\. On the record: graphics from /);
  assert.ok(read('public/vision.html').includes(now.replace(/^In progress\./, '<strong class="state now">In progress.</strong>')));
  assert.ok(read('README.md').includes(`<!-- ledger:ladder -->${now}<!-- /ledger:ladder -->`));

  const gpu = (label, type) => ({ label, kind: 'gpu', os: 'Windows', source: { type } });
  // Apple only, measured by the maintainer.
  assert.equal(rungOneWords({ rows: [gpu('Apple M4', 'maintainer')] }), 'In progress. On the record: graphics from one of the four makers (Apple).');
  // Apple and NVIDIA, both by the maintainer: two of four.
  assert.match(rungOneWords({ rows: [gpu('Apple M4', 'maintainer'), gpu('NVIDIA Tesla T4', 'maintainer')] }), /graphics from two of the four makers \(NVIDIA and Apple\)\.$/);
  // A server processor from AMD is not AMD graphics.
  assert.match(rungOneWords({ rows: [{ label: 'AMD EPYC 9V74', kind: 'cpu', os: 'Linux', source: { type: 'issue' } }] }), /graphics from none of the four makers\. Rows sent in by people outside the project: one, with graphics from none of the four makers\.$/);
  // What is missing is never spelled out.
  assert.ok(!/Not yet|none yet/.test(rungOneWords({ rows: [gpu('Apple M4', 'maintainer')] })));
  // All four on the record, but not all from outside the project: still in progress.
  const four = [gpu('NVIDIA GeForce RTX 4090', 'issue'), gpu('AMD Radeon RX 7900 XTX', 'issue'), gpu('Intel Arc A770', 'issue'), gpu('Apple M3', 'maintainer')];
  assert.match(rungOneWords({ rows: four }), /^In progress\. On the record: graphics from all four makers\. Rows sent in by people outside the project: three, with graphics from NVIDIA, AMD and Intel\.$/);
  // Done only when each maker's graphics came from outside the project.
  assert.match(rungOneWords({ rows: [...four, gpu('Apple M2', 'issue')] }), /^Done\./);
});

test('every page links to where this is going, and the vision keeps its tone', () => {
  const pages = readdirSync(path.join(root, 'public')).filter((name) => name.endsWith('.html'));
  for (const file of pages) {
    const page = read(`public/${file}`);
    const footer = page.slice(page.indexOf('<footer'));
    assert.ok(/<a href="vision\.html"[^>]*>Where this is going<\/a>/.test(footer), `public/${file}: no link to the vision page in its footer`);
  }
  // VISION.md: an ambitious goal with honest status. Never "we are building…", no waitlist, no countdown, no token.
  for (const file of ['public/vision.html', 'README.md']) {
    assert.ok(!/we('| a)re building|waitlist|wait list|countdown|sign up for early/i.test(read(file)), `${file} breaks the vision's tone rule`);
  }
  const vision = read('public/vision.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(!/(?<!no )token/i.test(vision), 'the vision page mentions a token other than to say there is none');
  assert.ok(vision.includes('The goal: every idle graphics card in the world'), 'the goal sentence is not on the vision page');
});

test('the method credits its prior art, and the public pages carry no list of gaps or untested things', () => {
  for (const file of ['README.md', 'public/index.html']) {
    const text = read(file);
    // Prior art: the scoring is a known technique.
    assert.ok(text.includes('Token-DiFR') && text.includes('TOPLOC'), `${file} does not credit Token-DiFR and TOPLOC`);
    // Overstatements the technical-frontier study found, which must not come back.
    for (const claim of [/small amount of steering/, /cannot (?:be done|guess)[^.]*without running|cannot guess it/, /No (?:node|machine) is trusted/]) {
      assert.ok(!claim.test(text), `${file} still says ${claim}`);
    }
  }
  // What is not done, tested or measured yet is kept for the maintainers, not published.
  for (const file of ['README.md', 'public/index.html', 'public/measure.html', 'public/vision.html', 'public/donate.html', 'docs/technical.md', 'docs/devices.md']) {
    const text = read(file).replace(/<!--[\s\S]*?-->/g, '');
    for (const phrase of [/not yet tested/i, /not tried yet/i, /limits to know/i, /known (?:gaps|limits)/i, /not on the record yet/i, /nobody has measured yet/i, /early days/i, /public preview/i, /built by one person/i]) {
      assert.ok(!phrase.test(text), `${file} says ${phrase}`);
    }
  }
});

test('the suggested machine name names the part that runs the test', async () => {
  const { labelFor } = await import('../public/crosscheck-engine.js');
  // Safari on a Mac with no WebGPU: it reports "Apple GPU" but runs on the processor.
  assert.equal(labelFor({ renderer: 'Apple GPU', adapter: null, system: 'macOS' }, true), 'Apple silicon processor');
  assert.equal(labelFor({ renderer: 'Apple M4', adapter: { vendor: 'apple', architecture: 'metal-3' }, system: 'macOS' }, false), 'Apple M4');
  assert.equal(labelFor({ renderer: 'NVIDIA GeForce RTX 4070', system: 'Windows' }, true), 'Windows processor');
  assert.equal(labelFor({ renderer: 'NVIDIA GeForce RTX 4070', system: 'Windows' }, false), 'NVIDIA GeForce RTX 4070');
  assert.equal(labelFor({ adapter: { vendor: 'amd', architecture: 'rdna-3' }, system: 'Linux' }, false), 'amd rdna-3');
  assert.equal(labelFor({ system: 'Linux' }, true), 'Linux processor');
});

test('a graphics chip built into the processor is recognised, so the page can explain how to use a separate card', async () => {
  const { looksBuiltIn } = await import('../public/crosscheck-engine.js');
  for (const name of ['AMD Radeon(TM) Graphics', 'AMD Radeon Graphics', 'Intel(R) UHD Graphics 620', 'Intel(R) Iris(R) Xe Graphics', 'Intel(R) HD Graphics 530']) assert.ok(looksBuiltIn(name), name);
  for (const name of ['AMD Radeon RX 7900 XTX', 'NVIDIA GeForce RTX 4070', 'Intel(R) Arc(TM) A770 Graphics', 'Apple M4', '']) assert.ok(!looksBuiltIn(name), name);
});

test('iPhones are told before anything downloads that the test does not fit yet, and iPads are let through', async () => {
  const { isIPhone } = await import('../public/crosscheck-engine.js');
  assert.ok(isIPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1'));
  assert.ok(isIPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/142.0 Mobile/15E148 Safari/604.1'), 'Chrome on an iPhone uses the same engine');
  // An iPad Air (M2) finished and agreed on 7 December 2026.
  assert.ok(!isIPhone('Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.7 Mobile/15E148 Safari/604.1'));
  assert.ok(!isIPhone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.7 Safari/605.1.15'), 'an iPad presenting itself as a Mac, or a Mac');
  assert.ok(!isIPhone('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36'), 'Android is not ruled out: it has not been tried');
});

test('a result link becomes a checked row, and a link without a result is refused', async () => {
  const { readLink, rowFromLink } = await import('../scripts/add-from-link.mjs');
  // The owner's iPad Air (M2), as its "Copy a link" produced it on 7 December 2026.
  const link = 'https://honestweights.github.io/honest-weights/measure.html?r=eyJsYWJlbCI6IkFwcGxlIHNpbGljb24gcHJvY2Vzc29yIiwibW9kZWwiOiJTbW9sTE0yLTEzNU0tSW5zdHJ1Y3QiLCJyZXN1bHQiOnsidGVzdCI6InNtb2xsbTItMTM1bS1xNC13ZWItMSIsInJ1bnRpbWUiOiJicm93c2VyIiwiZGV2aWNlIjoid2FzbSIsIndvcnN0TWFyZ2luIjowLCJsYXJnZXN0U2NvcmVHYXAiOjAuMDAwMSwic2FtZVJpdmFsIjoxLCJpZGVudGljYWxEcmFmdHMiOjgsImRyYWZ0cyI6OCwidGFtcGVyZWRNYXJnaW4iOjE1LjcxLCJ3aXRoaW5MaW1pdHMiOnRydWUsIm1lYXN1cmVkQXQiOiIyMDI2LTEyLTA3In19';
  assert.equal(readLink(link).label, 'Apple silicon processor');
  const row = rowFromLink(link, { os: 'iPadOS', label: 'iPad Air 11-inch (M2)', browser: 'Safari 18' });
  assert.deepEqual(problemsWith(row), []);
  assert.equal(row.kind, 'cpu');
  assert.equal(row.largestScoreGap, 0.0001);
  assert.equal(row.source.type, 'maintainer');
  assert.equal(row.id, 'maintainer-ipad-air-11-inch-m2-2026-12-07');
  // The same figures as the row already on the record.
  const onRecord = JSON.parse(read('results/maintainer-ipad-air-m2.json'));
  for (const key of ['worstMargin', 'largestScoreGap', 'sameRival', 'identicalDrafts', 'drafts', 'tamperedMargin', 'withinLimits', 'measuredAt']) assert.equal(row[key], onRecord[key], key);
  // Without an operating system the row is refused by the schema.
  assert.ok(problemsWith(rowFromLink(link, {})).length > 0);
  assert.throws(() => readLink('https://honestweights.github.io/honest-weights/measure.html'), /no result/);
  // Whoever sent the link is credited by GitHub username, and only a real-looking one.
  const credited = rowFromLink(link, { os: 'iPadOS', by: 'LynksMD' });
  assert.deepEqual(problemsWith(credited), []);
  assert.equal(credited.by, 'LynksMD');
  assert.ok(problemsWith(rowFromLink(link, { os: 'iPadOS', by: 'not a username!' })).length > 0);
  assert.ok(problemsWith({ ...credited, source: { type: 'ci' } }).length > 0);
});

test('a chip name a browser has hidden is treated as unknown, not offered as the machine name', async () => {
  const { maskedName, labelFor } = await import('../public/crosscheck-engine.js');
  // Brave on Windows reported just "Brave" (stage A, 7 December 2026).
  for (const name of ['Brave', 'brave', 'WebKit WebGL', '']) assert.ok(maskedName(name), name);
  for (const name of ['AMD Radeon(TM) Graphics', 'Apple M4', 'NVIDIA GeForce RTX 3060']) assert.ok(!maskedName(name), name);
  // With no real name, a graphics run falls back to the adapter, then a plain description.
  assert.equal(labelFor({ renderer: null, adapter: { vendor: 'amd', architecture: 'gcn-5' }, system: 'Windows' }, false), 'amd gcn-5');
});

test('graphics built into an AMD processor count as AMD graphics, not as a separate AMD card', () => {
  const gpu = (label) => ({ label, kind: 'gpu', os: 'Windows' });
  assert.ok(!stillWanted([gpu('AMD Radeon Vega 8 Graphics')]).includes('AMD graphics'));
  assert.ok(stillWanted([gpu('AMD Radeon Vega 8 Graphics')]).includes('A separate AMD graphics card'));
  assert.ok(stillWanted([gpu('AMD Radeon(TM) Graphics')]).includes('A separate AMD graphics card'));
  for (const card of ['AMD Radeon RX 580', 'AMD Radeon R9 200 Series', 'AMD Radeon HD 7850', 'Radeon RX 7900 XTX']) {
    assert.ok(!stillWanted([gpu(card)]).includes('A separate AMD graphics card'), card);
  }
});

test('a browser result joins the record only after its proof has been checked', async () => {
  const { proofProblem } = await import('../scripts/result-schema.mjs');
  const proof = { challenge: 'apple river stone cloud lamp garden window seven bread music north quiet orange table winter prism', tokens: [1, 2, 3, 4], rivals: [5, 6, 7, 8] };
  assert.match(proofProblem({ runtime: 'browser' }), /no proof/);
  assert.match(proofProblem({ runtime: 'browser', proof }), /verify\.html/);
  assert.equal(proofProblem({ runtime: 'browser', proof }, { proofChecked: true }), null);
  assert.equal(proofProblem({ runtime: 'browser' }, { noProof: 'made before proofs existed' }), null);
  assert.equal(proofProblem({ runtime: 'native' }), null, 'the command-line test has no proof yet');
});

test('the proof challenge is sixteen words from a fixed list, and anything else is refused', async () => {
  const { challengeFrom, validChallenge } = await import('../public/crosscheck-engine.js');
  const challenge = challengeFrom(Uint8Array.from({ length: 16 }, (_, i) => i * 16 + 3));
  assert.equal(challenge.split(' ').length, 16);
  assert.ok(validChallenge(challenge));
  assert.ok(!validChallenge('the quick brown fox'));
  assert.ok(!validChallenge(`${challenge} extra`));
  assert.ok(!validChallenge(challenge.replace(/^\w+/, 'notaword')));
  // 128 different words, so every byte maps to a word and none is blank.
  const all = new Set(challengeFrom(Uint8Array.from({ length: 16 }, (_, i) => i)).split(' '));
  assert.equal(all.size, 16);
});

test('a lender measures the very model they lend with, so measuring downloads nothing more', async () => {
  const { DEFAULT_CATALOGUE } = await import('../lib/catalogue.mjs');
  const lent = DEFAULT_CATALOGUE.find((model) => model.runtime === 'browser');
  const test = read('public/donate.html').match(/measure\.html\?test=([\w.-]+)/)?.[1];
  assert.ok(test, 'the lending page offers a measuring test');
  assert.equal(test, read('public/crosscheck-engine.js').match(/SWARM_TEST = '([^']+)'/)?.[1]);
  const reference = JSON.parse(read('public/crosscheck-reference-qwen3.5-2b.json'));
  assert.equal(reference.model.repo, lent.source.repo);
  assert.equal(reference.model.revision, lent.source.revision);
  assert.deepEqual(reference.model.dtype, lent.source.dtype);
});
