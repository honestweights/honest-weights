// Choosing a model that fits this machine, and fetching its weight file.

import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';

// Everything the donor app keeps: model files and the account key.
export const HOME = process.env.GPU_SWARM_HOME ?? path.join(os.homedir(), '.gpu-swarm');

// How much memory a model may use here, in GB. The GPU's own figure is already
// a safe share on machines where it shares memory with everything else (about
// two thirds of the total on Apple silicon), so most of it is ours. With no
// GPU, half of main memory.
export async function usableMemoryGb(llama) {
  const gb = (bytes) => bytes / 1024 ** 3;
  if (!llama.gpu) return gb(os.totalmem()) * 0.5;
  const vram = await llama.getVramState();
  return gb(vram.total) * 0.85;
}

// The largest native model that fits, or the one asked for by id.
export function chooseModel(models, usableGb, wanted = 'auto') {
  const native = models.filter((model) => model.runtime === 'native').sort((a, b) => b.size - a.size);
  if (wanted !== 'auto') {
    const model = native.find((candidate) => candidate.id === wanted);
    if (!model) throw new Error(`this swarm has no native model called "${wanted}". It offers: ${native.map((m) => m.id).join(', ') || 'none'}`);
    return model;
  }
  const model = native.find((candidate) => candidate.memoryGb <= usableGb);
  if (!model) throw new Error(`none of this swarm's models fit in ${usableGb.toFixed(1)} GB: the smallest needs ${native.at(-1)?.memoryGb ?? '?'} GB`);
  return model;
}

function sha256Of(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

// Makes sure the model's weight file is on disk and is exactly the file the
// catalogue names, downloading it (and resuming a broken download) if needed.
// Returns its path. `report(text)` is called with progress lines.
export async function fetchModel(model, report = () => {}) {
  const dir = path.join(HOME, 'models');
  mkdirSync(dir, { recursive: true });
  const { repo, file, sha256 } = model.source;
  const target = path.join(dir, file);
  const checked = `${target}.sha256`; // remembers a file we already verified
  if (existsSync(target) && existsSync(checked) && readFileSync(checked, 'utf8').trim() === sha256) return target;

  if (!existsSync(target)) {
    const partial = `${target}.part`;
    const have = existsSync(partial) ? statSync(partial).size : 0;
    const response = await fetch(`https://huggingface.co/${repo}/resolve/main/${file}`, {
      headers: { 'user-agent': 'gpu-swarm-node', ...(have ? { range: `bytes=${have}-` } : {}) },
    });
    if (!response.ok) throw new Error(`could not download ${file}: HTTP ${response.status}`);
    const resumed = response.status === 206;
    const total = Number(response.headers.get('content-length') ?? 0) + (resumed ? have : 0);
    let done = resumed ? have : 0;
    let lastReport = 0;
    const out = createWriteStream(partial, { flags: resumed ? 'a' : 'w' });
    for await (const chunk of response.body) {
      if (!out.write(chunk)) await new Promise((resolve) => out.once('drain', resolve));
      done += chunk.length;
      if (Date.now() - lastReport > 5000) {
        lastReport = Date.now();
        report(`downloading ${model.name}: ${((100 * done) / total).toFixed(0)}% of ${(total / 1e9).toFixed(1)} GB`);
      }
    }
    await new Promise((resolve, reject) => out.end((error) => (error ? reject(error) : resolve())));
    renameSync(partial, target);
  }

  report(`checking ${file}`);
  const actual = await sha256Of(target);
  if (actual !== sha256) {
    renameSync(target, `${target}.bad`);
    throw new Error(`${file} is not the file this swarm expects (its checksum differs). It was set aside as ${file}.bad; start again to download a fresh copy.`);
  }
  writeFileSync(checked, sha256);
  return target;
}
