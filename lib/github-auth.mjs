// "Sign in with GitHub", so a lender is shown by their GitHub username.
//
// GitHub's OAuth web flow, asking for no scopes: it proves who someone is and
// grants no access to anything of theirs. The coordinator reads the public id
// and username once, then revokes GitHub's token. It keeps the id and the
// username, and nothing else.
//
// Nothing is held on the coordinator between the steps, since a Durable Object
// may sleep at any point; each step carries what the next needs, signed with a
// key derived from the app's client secret.
//
//   1. The page makes a random nonce, keeps it in sessionStorage, and calls
//      POST /api/auth/github { return, nonce } (with its account key, if it
//      has one, so the account it already lends with is the one linked). It
//      gets GitHub's address back, carrying a signed `state`: the page to
//      return to, the account to link, a hash of the nonce, and the time.
//   2. GitHub sends the browser to /api/auth/github/callback?code&state. The
//      coordinator checks the state, swaps the code for a token, reads who
//      the user is, and sends the browser back to the page with a signed
//      one-minute ticket after `#signin=`. Nothing is linked yet. A fragment
//      never reaches any server, so the ticket stays out of logs.
//   3. The page calls POST /api/auth/claim { ticket, nonce }. Only now is the
//      GitHub user linked to the account, and the page gets a fresh account
//      key for this browser. Only the browser holding the nonce can claim, so
//      a ticket that leaks is no use to anyone else. And someone who starts a
//      sign-in from their own account and gets another person to finish it
//      on GitHub (which skips its page for an app already allowed) links
//      nothing: the ticket lands in the other person's browser, which does
//      not hold the nonce.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SwarmError } from './swarm.mjs';

const STATE_MS = 10 * 60_000; // time to get through GitHub's page
const TICKET_MS = 60_000; // time for the page to claim its key
const AUTHORIZE = 'https://github.com/login/oauth/authorize';
const TOKEN = 'https://github.com/login/oauth/access_token';
const API = 'https://api.github.com';

const sha = (text) => createHash('sha256').update(String(text)).digest('base64url');
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

export function createGitHubAuth({ clientId = '', clientSecret = '', ledger, returnOrigins = [], fetch = globalThis.fetch, now = Date.now, userAgent = 'honest-weights' }) {
  const enabled = Boolean(clientId && clientSecret);
  const key = enabled ? createHmac('sha256', clientSecret).update('honest-weights sign-in').digest() : null;

  const sign = (payload) => {
    const body = b64(payload);
    return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`;
  };

  // The payload of a token this coordinator signed, if it is of `kind` and not
  // older than `maxAge`; otherwise null.
  function verify(token, kind, maxAge) {
    const [body, mac] = String(token ?? '').split('.');
    if (!body || !mac) return null;
    const expected = Buffer.from(createHmac('sha256', key).update(body).digest('base64url'));
    const given = Buffer.from(mac);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    } catch {
      return null;
    }
    if (payload?.k !== kind || typeof payload.t !== 'number' || now() - payload.t > maxAge || payload.t > now() + 60_000) return null;
    return payload;
  }

  // Only pages on the coordinator's own origin or the listed ones may be
  // returned to, so the flow cannot be used to send someone elsewhere.
  function returnUrl(address, ownOrigin) {
    let url;
    try {
      url = new URL(String(address ?? ''));
    } catch {
      throw new SwarmError(400, '`return` must be the address of the page to come back to');
    }
    const allowed = new Set([ownOrigin, ...returnOrigins].filter(Boolean));
    if (!/^https?:$/.test(url.protocol) || !allowed.has(url.origin)) throw new SwarmError(400, 'that page may not use sign-in');
    url.hash = '';
    return url.href;
  }

  // Each sign-in link and each ticket works once. They are remembered here
  // until they would have expired anyway.
  const used = new Map(); // signature -> when it may be forgotten
  function useOnce(token, lifetime) {
    const t = now();
    for (const [mac, until] of used) if (until < t) used.delete(mac);
    const mac = String(token).split('.')[1];
    if (used.has(mac)) return false;
    used.set(mac, t + lifetime + 60_000);
    return true;
  }

  const requireEnabled = () => {
    if (!enabled) throw new SwarmError(503, 'sign-in with GitHub is not set up on this swarm');
  };

  // Step 1: where to send the browser.
  function start({ account, returnTo, nonce, callback, ownOrigin }) {
    requireEnabled();
    if (typeof nonce !== 'string' || nonce.length < 16 || nonce.length > 128) throw new SwarmError(400, '`nonce` must be a random string of 16 to 128 characters');
    // The state is bound to the address GitHub will send the browser back to,
    // which is this coordinator's own. A state asked for under any other
    // address (a forged Host header, say) is refused when it comes back.
    const state = sign({ k: 's', a: account?.id ?? null, r: returnUrl(returnTo, ownOrigin), c: callback, n: sha(nonce), t: now(), x: randomBytes(6).toString('base64url') });
    const url = new URL(AUTHORIZE);
    url.search = new URLSearchParams({ client_id: clientId, redirect_uri: callback, state, allow_signup: 'true' }).toString();
    return url.href;
  }

  async function github(path, init) {
    const response = await fetch(path, { ...init, headers: { accept: 'application/json', 'user-agent': userAgent, ...init?.headers } });
    if (!response.ok) throw new SwarmError(502, `GitHub answered HTTP ${response.status}`);
    return response.status === 204 ? null : response.json();
  }

  // Who the code belongs to. GitHub's token is revoked straight after, so
  // nothing on the coordinator can act for the user later.
  async function identify(code, callback) {
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: String(code ?? ''), redirect_uri: callback });
    const token = await github(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: body.toString() });
    if (!token?.access_token) throw new SwarmError(400, 'GitHub did not accept the sign-in');
    try {
      const user = await github(`${API}/user`, { headers: { authorization: `Bearer ${token.access_token}`, 'x-github-api-version': '2022-11-28' } });
      if (!Number.isSafeInteger(user?.id) || typeof user.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(user.login)) {
        throw new SwarmError(502, 'GitHub sent an account this page cannot read');
      }
      return { id: user.id, login: user.login };
    } finally {
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
      await github(`${API}/applications/${clientId}/token`, {
        method: 'DELETE',
        headers: { authorization: `Basic ${basic}`, 'content-type': 'application/json' },
        body: JSON.stringify({ access_token: token.access_token }),
      }).catch(() => {}); // it expires anyway; revoking is a courtesy
    }
  }

  // Step 2: GitHub sends the browser back here. Returns where to send it on:
  // the page, with a ticket or a short reason it did not work. Nothing is
  // linked until the ticket is claimed.
  async function callback({ code, state, error, callback: callbackUrl }) {
    requireEnabled();
    const payload = verify(state, 's', STATE_MS);
    if (!payload || payload.c !== callbackUrl || !useOnce(state, STATE_MS)) throw new SwarmError(400, 'this sign-in link has expired or was not made here; start again from the page');
    const back = (fragment) => ({ location: `${payload.r}#${fragment}` });
    if (error) return back(`signin-error=${error === 'access_denied' ? 'cancelled' : 'github'}`);
    let user;
    try {
      user = await identify(code, callbackUrl);
    } catch {
      return back('signin-error=github');
    }
    const ticket = sign({ k: 't', a: payload.a, g: user.id, l: user.login, n: payload.n, t: now() });
    return back(`signin=${ticket}`);
  }

  // Step 3: the page that holds the nonce swaps its ticket for a key, and
  // the GitHub user is linked. Returns the account, the new key, and, when
  // the browser's own account was merged into another, the id that went.
  function claim({ ticket, nonce }) {
    requireEnabled();
    const payload = verify(ticket, 't', TICKET_MS);
    if (!payload || typeof nonce !== 'string' || sha(nonce) !== payload.n || !useOnce(ticket, TICKET_MS)) throw new SwarmError(401, 'this sign-in has expired; start again');
    const { account, mergedFrom } = ledger.signInWithGitHub({ id: payload.g, login: payload.l }, payload.a);
    return { account, key: ledger.addKey(account), mergedFrom: mergedFrom ?? null };
  }

  return { enabled, start, callback, claim };
}
