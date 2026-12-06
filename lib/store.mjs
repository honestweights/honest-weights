// Saves accounts and jobs as plain files, so credits and finished work survive
// a restart. One JSON file per job (details and input texts) plus one binary
// file of float32 embeddings once it is complete.

import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.jobsDir = path.join(dir, 'jobs');
    mkdirSync(this.jobsDir, { recursive: true });
  }

  // Write to a temporary file first so a crash cannot leave half a file.
  writeFile(file, content) {
    writeFileSync(`${file}.tmp`, content);
    renameSync(`${file}.tmp`, file);
  }

  loadAccounts() {
    const file = path.join(this.dir, 'accounts.json');
    if (!existsSync(file)) return [];
    // A file that exists but cannot be read is a reason to stop, not to start
    // from zero and overwrite everyone's credits.
    return JSON.parse(readFileSync(file, 'utf8'));
  }

  saveAccounts(accounts) {
    this.writeFile(path.join(this.dir, 'accounts.json'), JSON.stringify(accounts));
  }

  saveJob(record, texts) {
    this.writeFile(path.join(this.jobsDir, `${record.id}.json`), JSON.stringify({ ...record, inputs: texts }));
  }

  updateJob(record) {
    this.saveJob(record, this.readTexts(record.id));
  }

  saveResult(id, data) {
    this.writeFile(path.join(this.jobsDir, `${id}.f32`), Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  }

  // Every saved job, oldest first, as { record, texts }.
  loadJobs() {
    const jobs = [];
    for (const name of readdirSync(this.jobsDir)) {
      if (!name.endsWith('.json')) continue;
      const { inputs, ...record } = JSON.parse(readFileSync(path.join(this.jobsDir, name), 'utf8'));
      jobs.push({ record, texts: inputs });
    }
    return jobs.sort((a, b) => a.record.createdAt - b.record.createdAt);
  }

  readTexts(id) {
    return JSON.parse(readFileSync(path.join(this.jobsDir, `${id}.json`), 'utf8')).inputs;
  }

  readResult(id) {
    const bytes = readFileSync(path.join(this.jobsDir, `${id}.f32`));
    return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  }
}
