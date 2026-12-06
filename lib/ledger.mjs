// Donor accounts and credits.
//
// An account is just a random id and secret that the donor's browser keeps;
// there are no emails or passwords. Credits come from two places: a node
// earns them for work that other nodes confirmed, and the operator can grant
// them, which is the hook for selling credits. Queuing a job spends them.
//
// The operator keeps a fee on every paid job. That fee, and the sale of
// credits, are how running a swarm can pay for itself.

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
    // What the operator has taken in: fees kept from jobs, and credits handed
    // out against payment.
    this.treasury = { fees: 0, granted: 0, ...(store?.loadTreasury() ?? {}) };
  }

  create({ name } = {}) {
    const secret = randomBytes(24).toString('base64url');
    const account = {
      id: randomBytes(6).toString('base64url'),
      secretHash: hash(secret),
      name: cleanName(name),
      earned: 0,
      purchased: 0,
      spent: 0,
      purchasedSpent: 0, // the part of `spent` that came out of purchased credits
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
    return account.earned + (account.purchased ?? 0) - account.spent - (account.revoked ?? 0);
  }

  // Purchased credits not yet spent. Only these pay for unlisted jobs.
  paidBalance(account) {
    return (account.purchased ?? 0) - (account.purchasedSpent ?? 0);
  }

  earn(accountId, credits) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.earned += credits;
    this.dirty = true;
  }

  // Take back credits earned by a node that was caught returning wrong answers.
  revoke(accountId, credits) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.revoked = (account.revoked ?? 0) + credits;
    this.dirty = true;
  }

  // Credits the operator hands out, normally because someone paid for them.
  // A payment provider's webhook would end up calling this.
  grant(accountId, credits, note = '') {
    const account = this.accounts.get(accountId);
    if (!account) throw new SwarmError(404, 'no such account');
    if (!Number.isInteger(credits) || credits <= 0) throw new SwarmError(400, '`credits` must be a positive whole number');
    account.purchased = (account.purchased ?? 0) + credits;
    this.treasury.granted += credits;
    this.dirty = true;
    this.store?.appendGrant({ at: this.now(), accountId, credits, note: String(note).slice(0, 200) });
    return account;
  }

  // Throws unless the account can pay `credits`.
  check(account, credits, { paidOnly = false } = {}) {
    const balance = this.balance(account);
    if (balance < credits) {
      throw new SwarmError(402, `this job costs ${credits} credits and the account has ${balance}`);
    }
    const paid = this.paidBalance(account);
    if (paidOnly && paid < credits) {
      throw new SwarmError(402, `an unlisted job is paid for with purchased credits: it costs ${credits} and the account has ${paid} purchased`);
    }
  }

  // Spends `credits` and returns how many of them came out of purchased
  // credits. Earned credits go first, unless `paidOnly` is set.
  spend(account, credits, { paidOnly = false } = {}) {
    this.check(account, credits, { paidOnly });
    const balance = this.balance(account);
    const paid = this.paidBalance(account);
    const fromEarned = paidOnly ? 0 : Math.max(0, Math.min(credits, balance - paid));
    const fromPaid = credits - fromEarned;
    account.spent += credits;
    account.purchasedSpent = (account.purchasedSpent ?? 0) + fromPaid;
    this.dirty = true;
    return fromPaid;
  }

  refund(accountId, credits, fromPaid = 0) {
    const account = this.accounts.get(accountId);
    if (!account) return;
    account.spent -= credits;
    account.purchasedSpent = (account.purchasedSpent ?? 0) - fromPaid;
    this.dirty = true;
  }

  // The operator's cut of a job. Negative to give it back on a refund.
  keepFee(credits) {
    this.treasury.fees += credits;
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
      purchasedBalance: this.paidBalance(account),
      earned: account.earned,
      purchased: account.purchased ?? 0,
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

  // Accounts that never earned, bought or spent anything are not worth keeping.
  flush() {
    if (!this.dirty || !this.store) return;
    this.dirty = false;
    const worthKeeping = (account) => account.earned > 0 || account.spent > 0 || (account.purchased ?? 0) > 0;
    this.store.saveAccounts([...this.accounts.values()].filter(worthKeeping));
    this.store.saveTreasury(this.treasury);
  }
}
