// Donor accounts and credits.
//
// An account is just a random id and secret that the donor's browser keeps;
// there are no emails or passwords. A node earns its account one credit for
// every text in a result that other nodes confirmed. Queuing a job costs
// credits, so the people who give compute are the people who can use it.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SwarmError } from './swarm.mjs';

const hash = (secret) => createHash('sha256').update(String(secret)).digest('hex');
const cleanName = (name) => String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 32);

export class Ledger {
  constructor({ store = null, now = Date.now } = {}) {
    this.store = store;
    this.now = now;
    this.accounts = new Map();
    this.dirty = false;
    for (const account of store?.loadAccounts() ?? []) this.accounts.set(account.id, account);
  }

  create({ name } = {}) {
    const secret = randomBytes(24).toString('base64url');
    const account = {
      id: randomBytes(6).toString('base64url'),
      secretHash: hash(secret),
      name: cleanName(name),
      earned: 0,
      spent: 0,
      revoked: 0,
      createdAt: this.now(),
    };
    this.accounts.set(account.id, account);
    return { account, key: `${account.id}.${secret}` };
  }

  // `key` is "<id>.<secret>", as handed out by create().
  auth(key) {
    const [id, secret] = String(key ?? '').split('.');
    const account = this.accounts.get(id);
    const given = Buffer.from(hash(secret ?? ''));
    const expected = Buffer.from(account?.secretHash ?? hash(''));
    if (!account || !timingSafeEqual(given, expected)) throw new SwarmError(401, 'unknown account key');
    return account;
  }

  // Can go below zero if credits were spent before the work that earned them
  // was found to be fake.
  balance(account) {
    return account.earned - account.spent - (account.revoked ?? 0);
  }

  // Take back credits earned by a node that was caught returning wrong answers.
  revoke(accountId, credits) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.revoked = (account.revoked ?? 0) + credits;
    this.dirty = true;
  }

  earn(accountId, credits) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.earned += credits;
    this.dirty = true;
  }

  spend(account, credits) {
    const balance = this.balance(account);
    if (balance < credits) {
      throw new SwarmError(402, `this job costs ${credits} credits and the account has ${balance}`);
    }
    account.spent += credits;
    this.dirty = true;
  }

  refund(accountId, credits) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.spent -= credits;
    this.dirty = true;
  }

  rename(account, name) {
    account.name = cleanName(name);
    this.dirty = true;
  }

  describe(account) {
    return {
      id: account.id,
      name: account.name,
      balance: this.balance(account),
      earned: account.earned,
      spent: account.spent,
      revoked: account.revoked ?? 0,
    };
  }

  top(limit = 10) {
    return [...this.accounts.values()]
      .map((account) => ({ name: account.name || 'anonymous donor', earned: account.earned - (account.revoked ?? 0) }))
      .filter((donor) => donor.earned > 0)
      .sort((a, b) => b.earned - a.earned)
      .slice(0, limit);
  }

  // Accounts that never earned or spent anything are not worth keeping.
  flush() {
    if (!this.dirty || !this.store) return;
    this.dirty = false;
    this.store.saveAccounts([...this.accounts.values()].filter((account) => account.earned > 0 || account.spent > 0));
  }
}
