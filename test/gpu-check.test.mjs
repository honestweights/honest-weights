// The native app's graphics-card check: the part that reads a failed child's
// output and explains it. The check itself needs a real card and model, so it
// is exercised by hand (see native/gpu-check.mjs).

import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, explainFailure } from '../native/gpu-check.mjs';

// What node-llama-cpp 3.22.4 printed on a Colab Tesla T4, driver 580.82.07.
const COLAB_T4 = `/home/runner/work/node-llama-cpp/node-llama-cpp/llama/llama.cpp/ggml/src/ggml-cuda/ggml-cuda.cu:113: CUDA error
[node-llama-cpp] CUDA error: the provided PTX was compiled with an unsupported toolchain.
[node-llama-cpp]   current device: 0, in function ggml_cuda_kernel_can_use_pdl`;

test('an old NVIDIA driver is recognised and explained', () => {
  assert.equal(classifyFailure(COLAB_T4), 'driver-too-old');
  const lines = explainFailure('driver-too-old', COLAB_T4);
  assert.match(lines.join('\n'), /driver is older/);
  assert.match(lines.join('\n'), /source download --gpu cuda/);
  assert.match(lines.at(-1), /processor instead/);
  assert.match(lines.join('\n'), /unsupported toolchain/, 'quotes the library');
});

test('running out of graphics memory is recognised', () => {
  assert.equal(classifyFailure('ggml_backend_cuda_buffer_type_alloc_buffer: allocating 2048 MiB: cudaMalloc failed: out of memory'), 'out-of-memory');
});

test('anything else is called a crash, never guessed at', () => {
  assert.equal(classifyFailure('Segmentation fault'), 'crashed');
  assert.equal(classifyFailure(''), 'crashed');
  assert.match(explainFailure('crashed').join('\n'), /does not recognise/);
});
