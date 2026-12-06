// Runs the embedding model off the main thread so the page stays responsive
// and keeps working when the tab is in the background.

import { pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2';

let extractor = null;

async function load(model, dtype, device) {
  return pipeline('feature-extraction', model, {
    device,
    dtype,
    progress_callback: (event) => {
      if (event.status === 'progress' && event.file?.endsWith('.onnx')) {
        self.postMessage({ type: 'progress', percent: event.progress ?? 0 });
      }
    },
  });
}

async function init({ model, dtype, forceWasm }) {
  let device = 'wasm';
  let adapter = '';
  if (!forceWasm && self.navigator.gpu) {
    const gpu = await self.navigator.gpu.requestAdapter().catch(() => null);
    if (gpu) {
      device = 'webgpu';
      adapter = [gpu.info?.vendor, gpu.info?.architecture].filter(Boolean).join(' ');
    }
  }
  try {
    extractor = await load(model, dtype, device);
  } catch (error) {
    if (device !== 'webgpu') throw error;
    // The GPU path failed (driver, missing feature): fall back to the CPU.
    device = 'wasm';
    adapter = '';
    extractor = await load(model, dtype, device);
  }
  self.postMessage({ type: 'ready', device, adapter });
}

async function embed({ id, texts }) {
  const output = await extractor(texts, { pooling: 'mean', normalize: true });
  const data = new Float32Array(output.data); // copy: the tensor's buffer is reused
  self.postMessage({ type: 'result', id, data }, [data.buffer]);
}

self.onmessage = async ({ data: message }) => {
  try {
    if (message.type === 'init') await init(message);
    else if (message.type === 'embed') await embed(message);
  } catch (error) {
    self.postMessage({ type: 'error', id: message.id, message: String(error?.message ?? error) });
  }
};
