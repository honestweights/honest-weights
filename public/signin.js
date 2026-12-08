// "Sign in with GitHub" from the lending page. lib/github-auth.mjs on the
// coordinator explains the steps; this is the page's half of them.
//
// The page makes a random nonce and keeps it in sessionStorage, which only
// this tab can read. The coordinator hands back a ticket after GitHub, and the
// ticket is worth nothing without the nonce, so a sign-in only ever lands in
// the tab that started it. The account key never appears in an address.

import { api } from './api.js';
import { saveKey } from './account.js';

const NONCE = 'honest-weights-signin-nonce';
const RESUME = 'honest-weights-signin-resume';

const randomString = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

// Off to GitHub. `accountKey` is the account this browser already lends as,
// if any: it is the one that gets linked, credits and all. `resume` says the
// tab was lending, so it starts again when it comes back.
export async function startSignIn(accountKey, { resume = false } = {}) {
  const nonce = randomString();
  sessionStorage.setItem(NONCE, nonce);
  if (resume) sessionStorage.setItem(RESUME, '1');
  else sessionStorage.removeItem(RESUME);
  const response = await fetch(api('api/auth/github'), {
    method: 'POST',
    headers: accountKey ? { 'x-account-key': accountKey } : {},
    body: JSON.stringify({ return: location.href.split('#')[0], nonce }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? `the coordinator answered HTTP ${response.status}`);
  location.assign(body.url);
}

// Back from GitHub: swap the ticket in the address for this browser's key.
// Returns null if this page load is not the end of a sign-in, otherwise
// { account, resume } or { error }.
export async function finishSignIn() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const ticket = fragment.get('signin');
  const failed = fragment.get('signin-error');
  if (!ticket && !failed) return null;
  // The ticket is used once; it should not stay in the address or the history.
  history.replaceState(history.state, '', location.pathname + location.search);
  const nonce = sessionStorage.getItem(NONCE);
  const resume = sessionStorage.getItem(RESUME) === '1';
  sessionStorage.removeItem(NONCE);
  sessionStorage.removeItem(RESUME);
  if (failed) {
    return { error: failed === 'cancelled' ? 'Sign-in was cancelled on GitHub. Nothing changed.' : 'GitHub could not be reached to sign you in. Try again in a moment.' };
  }
  if (!nonce) return { error: 'That sign-in was started in another tab or window. Start it again from here.' };
  const response = await fetch(api('api/auth/claim'), { method: 'POST', body: JSON.stringify({ ticket, nonce }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) return { error: 'That sign-in took too long to finish. Start it again.' };
  const { key, ...account } = body;
  saveKey(key);
  return { account: { key, ...account }, resume };
}
