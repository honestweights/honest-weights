// What lib/store.mjs does with files, done in a Durable Object's SQLite
// database: accounts, the operator's treasury, grants, and each job with its
// texts and results. The swarm's running state stays in memory, as it does in
// the Node coordinator.
//
// SQLite in a Durable Object holds at most 2 MB in one value, and a job's
// texts or embeddings can be bigger, so large values are split into parts.
//
// The free plan allows 100,000 rows written a day, so nothing is written that
// has not changed: an account is only saved again when its numbers moved.

const PART_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class SqlStore {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS grants (at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, record TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS blobs (name TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (name, part));
    `);
    this.savedAccounts = new Map(); // id -> the JSON last written, to skip unchanged rows
  }

  // ---- values too big for one row ----

  writeBlob(name, bytes) {
    this.sql.exec('DELETE FROM blobs WHERE name = ?', name);
    for (let part = 0, at = 0; at < bytes.byteLength || part === 0; part++, at += PART_BYTES) {
      const slice = bytes.slice(at, at + PART_BYTES);
      this.sql.exec('INSERT INTO blobs (name, part, data) VALUES (?, ?, ?)', name, part, slice.buffer);
    }
  }

  readBlob(name) {
    const parts = this.sql.exec('SELECT data FROM blobs WHERE name = ? ORDER BY part', name).toArray();
    if (!parts.length) throw new Error(`nothing saved as ${name}`);
    const total = parts.reduce((sum, row) => sum + row.data.byteLength, 0);
    const bytes = new Uint8Array(total);
    let at = 0;
    for (const row of parts) {
      bytes.set(new Uint8Array(row.data), at);
      at += row.data.byteLength;
    }
    return bytes;
  }

  writeJson(name, value) {
    this.writeBlob(name, encoder.encode(JSON.stringify(value)));
  }

  readJson(name) {
    return JSON.parse(decoder.decode(this.readBlob(name)));
  }

  // ---- what the ledger saves ----

  loadAccounts() {
    return this.sql.exec('SELECT id, data FROM accounts').toArray().map(({ id, data }) => {
      this.savedAccounts.set(id, data);
      return JSON.parse(data);
    });
  }

  // `accounts` is every account worth keeping, as with the file store: one
  // missing from it (merged into another at sign-in) is removed.
  saveAccounts(accounts) {
    this.storage.transactionSync(() => {
      const keep = new Set(accounts.map((account) => account.id));
      for (const id of [...this.savedAccounts.keys()]) {
        if (keep.has(id)) continue;
        this.sql.exec('DELETE FROM accounts WHERE id = ?', id);
        this.savedAccounts.delete(id);
      }
      for (const account of accounts) {
        const data = JSON.stringify(account);
        if (this.savedAccounts.get(account.id) === data) continue;
        this.sql.exec('INSERT OR REPLACE INTO accounts (id, data) VALUES (?, ?)', account.id, data);
        this.savedAccounts.set(account.id, data);
      }
    });
  }

  meta(key) {
    const row = this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return row ? JSON.parse(row.value) : null;
  }

  setMeta(key, value) {
    this.sql.exec('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', key, JSON.stringify(value));
  }

  loadTreasury() {
    return this.meta('treasury');
  }

  saveTreasury(treasury) {
    const data = JSON.stringify(treasury);
    if (data === this.savedTreasury) return;
    this.setMeta('treasury', treasury);
    this.savedTreasury = data;
  }

  appendGrant(entry) {
    this.sql.exec('INSERT INTO grants (at, data) VALUES (?, ?)', entry.at, JSON.stringify(entry));
  }

  // Small values kept by name: the front page's feed and counters.
  loadValue(key) {
    return this.meta(`value:${key}`);
  }

  saveValue(key, value) {
    this.setMeta(`value:${key}`, value);
  }

  // The board's running totals, so they survive the object going to sleep.
  loadStats() {
    return this.meta('stats');
  }

  saveStats(stats) {
    this.setMeta('stats', stats);
  }

  // ---- jobs ----

  saveJob(record, texts) {
    this.storage.transactionSync(() => {
      this.sql.exec('INSERT OR REPLACE INTO jobs (id, created_at, record) VALUES (?, ?, ?)', record.id, record.createdAt, JSON.stringify(record));
      this.writeJson(`texts:${record.id}`, texts);
    });
  }

  // Only the record changes once a job is saved; its texts stay as they were.
  updateJob(record) {
    this.sql.exec('UPDATE jobs SET record = ? WHERE id = ?', JSON.stringify(record), record.id);
  }

  saveResult(id, data) {
    this.writeBlob(`result:${id}`, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }

  saveOutputs(id, outputs) {
    this.writeJson(`outputs:${id}`, outputs);
  }

  readOutputs(id) {
    return this.readJson(`outputs:${id}`);
  }

  loadJobs() {
    return this.sql
      .exec('SELECT id, record FROM jobs ORDER BY created_at')
      .toArray()
      .map(({ id, record }) => {
        const parsed = JSON.parse(record);
        // Finished jobs only need their texts when someone asks for them.
        return { record: parsed, texts: parsed.status === 'running' ? this.readTexts(id) : null };
      });
  }

  readTexts(id) {
    return this.readJson(`texts:${id}`);
  }

  readResult(id) {
    const bytes = this.readBlob(`result:${id}`);
    return new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  }
}
