#!/usr/bin/env node
// Measures how far this machine's view of a model is from the machine that
// recorded the reference, which is what decides whether honest nodes on
// different hardware will agree with each other.
//
//   node crosscheck.mjs            score the reference drafts here and compare
//   node crosscheck.mjs --cpu      the same, without the GPU
//   (it first tries the GPU in a separate process, and falls back to --cpu
//   with an explanation if the GPU library crashes; --skip-gpu-check skips that)
//   node crosscheck.mjs --record   make this machine the reference
//
// It downloads the model on first use (2.5 GB for the default). If you run it
// on hardware docs/devices.md does not list yet, please open an issue with the
// RESULT line it prints.

import os from 'node:os';
import path from 'node:path';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Catalogue } from '../lib/catalogue.mjs';
import { createEngine, loadRuntime } from './engine.mjs';
import { fetchModel } from './models.mjs';
import { useGpuOrRestartOnCpu } from './gpu-check.mjs';

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const flag = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const referenceFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'crosscheck.json');

const INSTRUCTION = 'Summarise the text in one short sentence.';
const TEXTS = [
  'The city council voted on Tuesday to close the old river bridge for repairs after engineers found cracks in two of its supports. Traffic will be sent over the northern bridge for at least six months.',
  'A bakery on the high street has started giving away its unsold bread every evening. The owner says throwing food out never sat right with her, and a local shelter now collects about forty loaves a day.',
  'Researchers tracking swifts found that the birds can stay in the air for ten months without landing. They eat, sleep and mate on the wing, coming down only to nest.',
  'The school replaced its paper timetables with a phone app this term. Parents welcomed the reminders, but several teachers said pupils without phones were being left out.',
  'After three dry winters the reservoir has fallen to a third of its capacity. The water company has banned hosepipes and asked farmers to cut irrigation by a fifth.',
  'A small museum reopened this week after volunteers spent two years restoring its roof. The first exhibition shows photographs of the town taken a century ago.',
  'The bus company will run electric buses on its two busiest routes from March. It expects fuel savings to repay the higher purchase price within seven years.',
  'An amateur astronomer spotted a comet that professional surveys had missed. It will be brightest in late spring and visible with binoculars just after sunset.',
];
const MAX_NEW_TOKENS = 48;

const say = (text) => console.log(text);
const seconds = (since) => ((Date.now() - since) / 1000).toFixed(1);

const reference = has('record') ? null : JSON.parse(readFileSync(referenceFile, 'utf8'));
const catalogue = new Catalogue();
const model = catalogue.get(flag('model', reference?.model ?? 'qwen3-4b'));
if (!model || model.runtime !== 'native') throw new Error('pick a native model from lib/catalogue.mjs with --model');

const llama = await loadRuntime(has('cpu') ? 'cpu' : 'auto');
const machine = `${llama.gpu || 'cpu'}, ${os.cpus()[0]?.model.trim() ?? 'unknown CPU'}, ${process.platform} ${process.arch}`;
say(`This machine: ${machine}`);
const modelPath = await fetchModel(model, say);
if (llama.gpu) useGpuOrRestartOnCpu(modelPath, say);
let started = Date.now();
const engine = await createEngine({ llama, modelPath, promptTemplate: model.promptTemplate });
say(`Loaded ${model.name} in ${seconds(started)} s`);

if (has('record')) {
  const drafts = await engine.write({ texts: TEXTS, instruction: INSTRUCTION, maxNewTokens: MAX_NEW_TOKENS });
  const scored = await engine.score({ texts: TEXTS, instruction: INSTRUCTION, candidates: drafts.outputs });
  writeFileSync(
    referenceFile,
    `${JSON.stringify(
      {
        model: model.id,
        recordedOn: machine,
        instruction: INSTRUCTION,
        maxNewTokens: MAX_NEW_TOKENS,
        texts: TEXTS,
        promptTokens: engine.promptTokens(INSTRUCTION, TEXTS[0]),
        drafts: drafts.outputs,
        written: drafts.texts,
        scores: scored.scores,
        margins: scored.margins,
        rivals: scored.rivals,
      },
      null,
      1,
    )}\n`,
  );
  say(`Recorded ${drafts.outputs.flat().length} tokens of reference drafts to ${path.basename(referenceFile)}`);
  await engine.dispose();
  process.exit(0);
}

say(`Reference was recorded on: ${reference.recordedOn}`);
const { texts, instruction } = reference;

// 1. Does this machine build the same prompt? If not, nothing else can match.
const samePrompt = JSON.stringify(engine.promptTokens(instruction, texts[0])) === JSON.stringify(reference.promptTokens);

// 2. Score the reference machine's drafts here. This is what a node does when
//    it checks another node's work.
started = Date.now();
const scored = await engine.score({ texts, instruction, candidates: reference.drafts });
const scoreSeconds = seconds(started);
const flat = (lists) => lists.flat();
const worstMargin = Math.max(...flat(scored.margins));
const gaps = flat(scored.scores).map((score, i) => Math.abs(score - flat(reference.scores)[i]));
const largestScoreGap = Math.max(...gaps);
// Honest machines differ a lot on a few near-tie tokens and hardly at all on
// the rest, so the average gap is far smaller than the largest one. A checker
// that guessed its scores would be off everywhere.
const averageScoreGap = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
// The runner-up token at each position: how often does this machine name the
// same one as the reference?
const sameRival = flat(scored.rivals).filter((rival, i) => rival === flat(reference.rivals)[i]).length / gaps.length;
const sorted = [...gaps].sort((a, b) => a - b);
const typicalScoreGap = sorted[Math.floor(sorted.length / 2)];
// What a lazy checker's best constant guess would score: the average distance
// of the real scores from their own middle value.
const real = flat(reference.scores).slice().sort((a, b) => a - b);
const middle = real[Math.floor(real.length / 2)];
const guessGap = real.reduce((sum, score) => sum + Math.abs(score - middle), 0) / real.length;
const sameText = JSON.stringify(scored.texts) === JSON.stringify(reference.written);

// 3. Write the answers here and see whether greedy decoding lands on the same tokens.
started = Date.now();
const own = await engine.write({ texts, instruction, maxNewTokens: reference.maxNewTokens });
const writeSeconds = seconds(started);
const identicalDrafts = own.outputs.filter((draft, i) => JSON.stringify(draft) === JSON.stringify(reference.drafts[i])).length;

// 4. A draft with one token changed must still stand out here.
const tampered = reference.drafts.map((draft) => draft.slice());
tampered[0][Math.min(3, tampered[0].length - 1)] += 1;
const tamperedMargin = Math.max(...flat((await engine.score({ texts, instruction, candidates: tampered })).margins));

const tokens = flat(reference.drafts).length;
const withinTolerance =
  samePrompt &&
  sameText &&
  worstMargin <= model.marginTolerance &&
  largestScoreGap <= model.scoreTolerance &&
  sameRival >= model.rivalAgreement;
say('');
say(`Same prompt tokens:                      ${samePrompt ? 'yes' : 'NO'}`);
say(`Same decoded text:                       ${sameText ? 'yes' : 'NO'}`);
say(`Honest drafts, worst token (limit ${model.marginTolerance}):    ${worstMargin.toFixed(4)} below this machine's top choice`);
say(`Score gap to the reference (limit ${model.scoreTolerance}):  ${largestScoreGap.toFixed(4)} at most, over ${tokens} tokens`);
say(`Same runner-up token (at least ${Math.round(model.rivalAgreement * 100)}%):     ${(100 * sameRival).toFixed(1)}% of tokens`);
say(`Average score gap:                       ${averageScoreGap.toFixed(4)} (half the tokens are within ${typicalScoreGap.toFixed(4)})`);
say(`A checker guessing one number would get: ${guessGap.toFixed(4)} average gap`);
say(`One token swapped:                       ${tamperedMargin.toFixed(2)} below the top choice`);
say(`Drafts written identically here:         ${identicalDrafts} of ${texts.length}`);
say(`Time: ${scoreSeconds} s to check ${texts.length} answers, ${writeSeconds} s to write them`);
// The same picture the record draws: where this machine's honest drafts land,
// and where a draft with one token swapped lands, on a line from 0 to 45.
const along = (value, mark) => `${'-'.repeat(Math.min(45, Math.round(value)))}${mark}`.padEnd(46, '-');
say('');
say('  0  3      10        20        30        40');
say(`  ${along(worstMargin, 'o')}  honest drafts, worst token`);
say(`  ${along(tamperedMargin, 'X')}  one token swapped`);
say('');
say(withinTolerance ? 'This machine would agree with the reference machine.' : 'This machine would NOT agree with the reference machine at the current limits.');

const result = {
  machine,
  model: model.id,
  samePrompt,
  sameText,
  worstMargin: Number(worstMargin.toFixed(4)),
  largestScoreGap: Number(largestScoreGap.toFixed(4)),
  sameRival: Number(sameRival.toFixed(4)),
  averageScoreGap: Number(averageScoreGap.toFixed(4)),
  typicalScoreGap: Number(typicalScoreGap.toFixed(4)),
  guessGap: Number(guessGap.toFixed(4)),
  tamperedMargin: Number(tamperedMargin.toFixed(2)),
  identicalDrafts: `${identicalDrafts}/${texts.length}`,
  checkSeconds: Number(scoreSeconds),
  writeSeconds: Number(writeSeconds),
  withinTolerance,
};
say(`RESULT ${JSON.stringify(result)}`);
// On GitHub's machines, also put the numbers on the run's summary page.
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `### ${machine}\n\n| | |\n| --- | --- |\n| Would agree with the reference | ${withinTolerance ? 'yes' : '**no**'} |\n| Honest drafts, worst token | ${result.worstMargin} (limit ${model.marginTolerance}) |\n| Score gap to the reference | ${result.largestScoreGap} at most (limit ${model.scoreTolerance}), ${result.averageScoreGap} on average |\n| Same runner-up token | ${(100 * result.sameRival).toFixed(1)}% (at least ${Math.round(model.rivalAgreement * 100)}%) |\n| One token swapped | ${result.tamperedMargin} |\n| Drafts written identically | ${result.identicalDrafts} |\n| Check / write time | ${scoreSeconds} s / ${writeSeconds} s |\n\n`,
  );
}
await engine.dispose();
process.exit(withinTolerance ? 0 : 1);
