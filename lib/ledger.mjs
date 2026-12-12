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
// A name typed in by hand. It may not start with "@", which is kept for
// GitHub usernames that were proved by signing in, nor look as if it does:
// look-alike characters are folded to plain ones first (a full-width ＠
// becomes @), and invisible and direction-changing characters are dropped.
export const cleanName = (name) =>
  String(name ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/^[\s@]+/u, '')
    .trim()
    .slice(0, 32);

// How many browsers may hold their own key to one account at once. Signing in
// on another adds one; past this, the oldest stops working.
const MAX_KEYS = 10;

// The name an account is shown by: @username if it signed in with GitHub,
// otherwise the name typed in, if any.
export const displayName = (account) => (account?.github ? `@${account.github.login}` : account?.name ?? '');

// An account with a machine lending is kept this long after it last joined,
// even if it has earned nothing. The note of when it joined is rewritten at
// most once a day, so a machine that reconnects often costs no extra writes.
const KEEP_LENDERS_MS = 30 * 24 * 60 * 60_000;
const LENT_NOTE_EVERY_MS = 24 * 60 * 60_000;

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
    if (account.name) this.dirty = true; // a name is worth keeping before anything is earned
    return { account, key: `${account.id}.${secret}` };
  }

  // The account `id` names. An account merged into another at sign-in leaves
  // a note saying where it went, so nodes, jobs, questions and keys that still
  // carry its id keep working for the account it became part of.
  get(id) {
    let account = this.accounts.get(id);
    for (let hops = 0; account?.mergedInto && hops < 8; hops += 1) account = this.accounts.get(account.mergedInto);
    return account?.mergedInto ? null : account ?? null;
  }

  // A machine has joined for this account. The account is kept from now on,
  // before it has earned anything: the coordinator can be put to sleep while
  // the machine is still fetching its model, and credits earned after it
  // wakes must find the account still there.
  lending(account) {
    if (account.lentAt && this.now() - account.lentAt < LENT_NOTE_EVERY_MS) return;
    account.lentAt = this.now();
    this.dirty = true;
  }

  // `key` is "<id>.<secret>", as handed out by create().
  auth(key) {
    const [id, secret] = String(key ?? '').split('.');
    const account = this.get(id);
    const given = Buffer.from(hash(secret ?? ''));
    // Every key the account holds is compared, so the time taken says nothing
    // about which one matched.
    let matched = false;
    for (const each of [account?.secretHash ?? hash(''), ...(account?.keys ?? [])]) {
      if (timingSafeEqual(given, Buffer.from(each))) matched = true;
    }
    if (!account || !matched) throw new SwarmError(401, 'unknown account key');
    return account;
  }

  // A new key to the account, for one more browser. The others keep working.
  addKey(account) {
    const secret = randomBytes(24).toString('base64url');
    account.keys = [...(account.keys ?? []), hash(secret)].slice(-MAX_KEYS);
    this.dirty = true;
    return `${account.id}.${secret}`;
  }

  findGitHub(githubId) {
    for (const account of this.accounts.values()) if (!account.mergedInto && account.github?.id === githubId) return account;
    return null;
  }

  // Someone proved they are GitHub user `user` ({ id, login }) from a browser
  // that lends as account `accountId` (or none yet). Their GitHub account
  // always maps to one account here:
  //   - already linked: that one, and the browser's own account, if it was a
  //     plain one, is merged into it, credits and all;
  //   - not yet linked: the browser's own account is linked, if it was a plain one;
  //   - otherwise a new account is made for them.
  // Returns { account, mergedFrom } where mergedFrom is the id of an account
  // that no longer exists.
  signInWithGitHub(user, accountId = null) {
    const github = { id: user.id, login: user.login };
    const current = accountId ? this.get(accountId) : null;
    let account = this.findGitHub(github.id);
    let mergedFrom = null;
    if (account) {
      if (current && current !== account && !current.github) {
        this.merge(current, account);
        mergedFrom = current.id;
      }
    } else if (current && !current.github) {
      account = current;
    } else {
      account = this.create().account;
    }
    account.github = github; // the username may have changed since last time
    this.dirty = true;
    return { account, mergedFrom };
  }

  // Move everything `from` holds into `into`, keys included, so other
  // browsers lending as `from` carry on as `into`. Only a note of where it
  // went is left in its place.
  merge(from, into) {
    for (const field of ['earned', 'purchased', 'spent', 'purchasedSpent', 'revoked']) {
      into[field] = (into[field] ?? 0) + (from[field] ?? 0);
    }
    if (!into.name && from.name) into.name = from.name;
    into.keys = [...new Set([from.secretHash, ...(from.keys ?? []), ...(into.keys ?? [])])].filter(Boolean).slice(-MAX_KEYS);
    this.accounts.set(from.id, { id: from.id, mergedInto: into.id, createdAt: from.createdAt });
    this.dirty = true;
  }

  // Stop showing the GitHub username. The account and its credits stay.
  unlinkGitHub(account) {
    delete account.github;
    this.dirty = true;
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
    const account = this.get(accountId);
    if (!account) return;
    account.earned += credits;
    this.dirty = true;
  }

  // Take back credits earned by a node that was caught returning wrong answers.
  revoke(accountId, credits) {
    const account = this.get(accountId);
    if (!account) return;
    account.revoked = (account.revoked ?? 0) + credits;
    this.dirty = true;
  }

  // Credits the operator hands out, normally because someone paid for them.
  // A payment provider's webhook would end up calling this.
  grant(accountId, credits, note = '') {
    const account = this.get(accountId);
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
    const account = this.get(accountId);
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
      github: account.github?.login ?? null,
      balance: this.balance(account),
      purchasedBalance: this.paidBalance(account),
      earned: account.earned,
      purchased: account.purchased ?? 0,
      spent: account.spent,
      revoked: account.revoked ?? 0,
    };
  }

  top(limit = 10, nameOf = displayName) {
    return [...this.accounts.values()]
      .filter((account) => !account.mergedInto)
      .map((account) => ({ name: nameOf(account) || 'anonymous donor', earned: account.earned - (account.revoked ?? 0) }))
      .filter((donor) => donor.earned > 0)
      .sort((a, b) => b.earned - a.earned)
      .slice(0, limit);
  }

  // Accounts that never earned, bought or spent anything, have no name, are
  // not someone's GitHub sign-in and have had no machine lending lately, are
  // not worth keeping.
  flush() {
    if (!this.dirty || !this.store) return;
    this.dirty = false;
    const lately = this.now() - KEEP_LENDERS_MS;
    const worthKeeping = (account) => Boolean(account.mergedInto) || account.earned > 0 || account.spent > 0 || (account.purchased ?? 0) > 0 || Boolean(account.github) || Boolean(account.name) || (account.lentAt ?? 0) > lately;
    this.store.saveAccounts([...this.accounts.values()].filter(worthKeeping));
    this.store.saveTreasury(this.treasury);
  }
}
