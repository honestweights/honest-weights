// The lender's account: a random key the browser keeps. It decides who gets
// the credits for this device's work, and who may spend them.

import { api } from './api.js';

const STORAGE_KEY = 'gpu-swarm-account';

export function savedKey() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null; // storage blocked, for example in a private window
  }
}

export function saveKey(key) {
  try {
    localStorage.setItem(STORAGE_KEY, key);
  } catch {
    // The account then lasts only as long as this page.
  }
}

// The account for `key`, or null if the coordinator does not know it.
export async function fetchAccount(key) {
  const response = await fetch(api('api/accounts/me'), { headers: { 'x-account-key': key } });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`coordinator answered HTTP ${response.status}`);
  return { key, ...(await response.json()) };
}

// The saved account if there is one, without creating anything.
export async function currentAccount() {
  const key = savedKey();
  return key ? fetchAccount(key) : null;
}

// The saved account, or a brand-new one.
export async function ensureAccount() {
  const existing = await currentAccount();
  if (existing) return existing;
  const response = await fetch(api('api/accounts'), { method: 'POST', body: '{}' });
  if (!response.ok) throw new Error(`could not create an account (HTTP ${response.status})`);
  const account = await response.json();
  saveKey(account.key);
  return account;
}

export async function renameAccount(key, name) {
  const response = await fetch(api('api/accounts/me'), {
    method: 'POST',
    headers: { 'x-account-key': key },
    body: JSON.stringify({ name }),
  });
  if (!response.ok) throw new Error(`could not save the name (HTTP ${response.status})`);
  return { key, ...(await response.json()) };
}

// Sign out of this browser: forget its key. The account, its credits and its
// keys on other devices stay.
export function forgetKey() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing was kept.
  }
}

// Stop showing the GitHub username beside this account's work.
export async function unlinkGitHub(key) {
  const response = await fetch(api('api/accounts/me'), {
    method: 'POST',
    headers: { 'x-account-key': key },
    body: JSON.stringify({ github: null }),
  });
  if (!response.ok) throw new Error(`could not change that (HTTP ${response.status})`);
  return { key, ...(await response.json()) };
}
