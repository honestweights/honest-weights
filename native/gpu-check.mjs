// Tries the graphics card in a separate process before the real work starts.
//
// Some failures inside the graphics library cannot be caught: the library
// aborts the whole process. The first one seen in the wild was an NVIDIA
// driver older than the tools the ready-made CUDA library was built with
// ("the provided PTX was compiled with an unsupported toolchain"), on a free
// Google Colab Tesla T4, 7 December 2026. Rather than crash in front of a
// donor, run one tiny calculation in a child process first. If that child
// dies, explain why in plain words and carry on with the processor.
//
//   node gpu-check.mjs --child <model file>   (used internally)

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const thisFile = fileURLToPath(import.meta.url);

// Turns the child's output into a known reason, so the message can say what
// to do about it. Kept free of node-llama-cpp so it can be tested anywhere.
export function classifyFailure(output = '') {
  if (/unsupported toolchain|PTX JIT|no kernel image is available/i.test(output)) return 'driver-too-old';
  if (/out of memory|cudaMalloc failed|ErrorOutOfDeviceMemory|failed to allocate/i.test(output)) return 'out-of-memory';
  if (/timed out/i.test(output)) return 'timed-out';
  return 'crashed';
}

const ADVICE = {
  'driver-too-old': [
    "The graphics card stopped on its first calculation: its driver is older than the graphics library this app downloads.",
    'Nothing was harmed. To use the card, either update the graphics driver, or build the library for this driver (20 to 30 minutes):',
    '  npx --no node-llama-cpp source download --gpu cuda',
  ],
  'out-of-memory': [
    'The graphics card ran out of memory loading the model.',
    'Close other programs that use the card, or choose a smaller model with --model.',
  ],
  'timed-out': ['The graphics card took more than two minutes to answer one short calculation.'],
  crashed: ['The graphics card stopped during a test calculation, for a reason this app does not recognise.'],
};

// Plain-language lines for a failure, ending with what happens next.
export function explainFailure(reason, detail = '') {
  const lines = [...(ADVICE[reason] ?? ADVICE.crashed)];
  // Prefer the line that says what the error was ("CUDA error: ...") over one
  // that only says where it happened.
  const lines_ = detail.split('\n');
  const firstError = lines_.find((line) => /error:/i.test(line)) ?? lines_.find((line) => /error/i.test(line));
  if (firstError) lines.push(`(The library said: ${firstError.trim().slice(0, 200)})`);
  lines.push('Carrying on with the processor instead. Results stay valid; it is just slower.');
  return lines;
}

// Runs the check. Returns { ok: true } or { ok: false, reason, detail }.
export function checkGpu(modelPath, { timeoutMs = 120_000 } = {}) {
  const child = spawnSync(process.execPath, [thisFile, '--child', modelPath], { encoding: 'utf8', timeout: timeoutMs });
  if (child.status === 0) return { ok: true };
  const detail = `${child.stdout ?? ''}\n${child.stderr ?? ''}${child.error ? `\n${child.error.message}` : ''}`;
  return { ok: false, reason: child.error?.code === 'ETIMEDOUT' ? 'timed-out' : classifyFailure(detail), detail };
}

// For the command-line tools: check the card, and if it fails, explain and
// run the same command again with --cpu. Returns only if the card works.
export function useGpuOrRestartOnCpu(modelPath, say = console.log) {
  if (process.argv.includes('--cpu') || process.argv.includes('--skip-gpu-check')) return;
  say('checking the graphics card with one short calculation');
  const result = checkGpu(modelPath);
  if (result.ok) return;
  for (const line of explainFailure(result.reason, result.detail)) say(line);
  const again = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1), '--cpu'], { stdio: 'inherit' });
  process.exit(again.status ?? 1);
}

// The child: load the model on the card and ask it for one next-token score,
// the same kind of call the real work makes.
async function child(modelPath) {
  const { loadRuntime } = await import('./engine.mjs');
  const llama = await loadRuntime('auto'); // the same choice of library as the real work
  const model = await llama.loadModel({ modelPath });
  const context = await model.createContext({ contextSize: 256 });
  const sequence = context.getSequence();
  const tokens = model.tokenize('The quick brown fox', false);
  const input = tokens.map((token, i) => (i === tokens.length - 1 ? [token, { generateNext: { logits: { filter: { includeTop: 1 } } } }] : token));
  await sequence.controlledEvaluate(input);
  await context.dispose();
  await model.dispose();
  console.log(`ok ${llama.gpu || 'cpu'}`);
}

if (process.argv[1] && process.argv[1] === thisFile && process.argv[2] === '--child') {
  await child(process.argv[3]);
  process.exit(0);
}
