// "Sign in with GitHub" (lib/github-auth.mjs), through the same protocol the
// Node coordinator and the Cloudflare Worker run, against a stand-in for
// GitHub that records what it was asked.
// Run with: node --test

import test from 'node:test';
import assert from 'node:assert/strict';
import { createProtocol } from '../lib/protocol.mjs';
import { Ledger, displayName } from '../lib/ledger.mjs';
import { createGitHubAuth } from '../lib/github-auth.mjs';

const encoder = new TextEncoder();
const ORIGIN = 'http://coordinator';
const PAGE = 'https://honestweights.github.io/honest-weights/donate.html';
const GITHUB = { clientId: 'Iv1.test', clientSecret: 'test-secret' };
const CATALOGUE = [{ id: 'tiny-web', name: 'Tiny (browser)', runtime: 'browser', size: 1, source: { repo: 'test/tiny', dtype: 'q4' }, credits: { write: 4, check: 2 } }];

const request = (method, pathname, { body, headers = {}, address = '10.0.0.1' } = {}) => ({
  method,
  url: new URL(pathname, ORIGIN),
  header: (name) => headers[name],
  body: async () => encoder.encode(body === undefined ? '' : JSON.stringify(body)),
  address,
  local: false,
});
const read = (answer) => JSON.parse(answer.body);

// GitHub, as far as sign-in uses it. `users` maps a code to who it belongs to.
function fakeGitHub(users = {}, { down = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body ?? null });
    if (down) return new Response('', { status: 502 });
    if (url === 'https://github.com/login/oauth/access_token') {
      const code = new URLSearchParams(init.body).get('code');
      return Response.json(users[code] ? { access_token: `token-for-${code}` } : { error: 'bad_verification_code' });
    }
    if (url === 'https://api.github.com/user') {
      const code = init.headers.authorization.replace('Bearer token-for-', '');
      return Response.json(users[code]);
    }
    if (String(url).startsWith('https://api.github.com/applications/')) return new Response(null, { status: 204 });
    return new Response('', { status: 404 });
  };
  return { fetch, calls };
}

function coordinator(github, options = {}) {
  return createProtocol({ catalogue: CATALOGUE, github: GITHUB, returnOrigins: ['https://honestweights.github.io'], githubFetch: github.fetch, ...options });
}

// The whole round trip a page makes: start, GitHub, callback, claim.
async function signIn(protocol, code, { key, nonce = 'n'.repeat(32), page = PAGE } = {}) {
  const started = await protocol.handle(request('POST', '/api/auth/github', { body: { return: page, nonce }, headers: key ? { 'x-account-key': key } : {} }));
  assert.equal(started.status, 200, started.body);
  const to = new URL(read(started).url);
  const back = await protocol.handle(request('GET', `/api/auth/github/callback?code=${code}&state=${encodeURIComponent(to.searchParams.get('state'))}`));
  assert.equal(back.status, 302, back.body);
  const location = new URL(back.headers.location);
  const ticket = new URLSearchParams(location.hash.slice(1)).get('signin');
  const claimed = await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce } }));
  return { to, location, ticket, claimed };
}

const me = async (protocol, key) => read(await protocol.handle(request('GET', '/api/accounts/me', { headers: { 'x-account-key': key } })));

test('sign-in is off until the app is set up, and the page is told', async () => {
  const protocol = createProtocol({ catalogue: CATALOGUE });
  assert.deepEqual(read(await protocol.handle(request('GET', '/api/config'))).signIn, { github: false });
  const started = await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce: 'n'.repeat(32) } }));
  assert.equal(started.status, 503);
  assert.deepEqual(read(await coordinator(fakeGitHub()).handle(request('GET', '/api/config'))).signIn, { github: true });
});

test('signing in links the account a browser lends as, and asks GitHub for nothing but who you are', async () => {
  const github = fakeGitHub({ abc: { id: 101, login: 'Lynks-dev' } });
  const protocol = coordinator(github);
  const account = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: 'old name' } })));
  protocol.ledger.earn(account.id, 7);

  const { to, location, claimed } = await signIn(protocol, 'abc', { key: account.key });
  // To GitHub: this app, back to this coordinator, and no scope at all.
  assert.equal(to.origin + to.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(to.searchParams.get('client_id'), GITHUB.clientId);
  assert.equal(to.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/github/callback`);
  assert.equal(to.searchParams.get('scope'), null);
  // Back to the page, with the ticket only in the fragment.
  assert.equal(location.origin + location.pathname, PAGE);
  assert.equal(location.search, '');
  // GitHub's token was used to read the user, then revoked.
  const revoke = github.calls.find((call) => call.method === 'DELETE');
  assert.equal(revoke.url, `https://api.github.com/applications/${GITHUB.clientId}/token`);
  assert.deepEqual(JSON.parse(revoke.body), { access_token: 'token-for-abc' });

  assert.equal(claimed.status, 200);
  const signedIn = read(claimed);
  assert.equal(signedIn.id, account.id, 'the same account, credits and all');
  assert.equal(signedIn.github, 'Lynks-dev');
  assert.equal(signedIn.earned, 7);
  assert.notEqual(signedIn.key, account.key, 'this browser gets its own key');
  assert.equal((await me(protocol, account.key)).github, 'Lynks-dev', 'the old key still works');
  // Only the id and the username are kept, and no token.
  assert.deepEqual(protocol.ledger.accounts.get(account.id).github, { id: 101, login: 'Lynks-dev' });
  assert.ok(!JSON.stringify([...protocol.ledger.accounts.values()]).includes('token-for'));
});

test('a second device signs in to the same account, and a plain account it lent as is merged in', async () => {
  const github = fakeGitHub({ first: { id: 7, login: 'paddy' }, second: { id: 7, login: 'paddy' }, other: { id: 8, login: 'someone' } });
  const protocol = coordinator(github);
  const first = read((await signIn(protocol, 'first')).claimed);
  assert.equal(first.github, 'paddy');

  // A laptop that has been lending without signing in, with a node at work.
  const laptop = read(await protocol.handle(request('POST', '/api/accounts', { body: {}, address: '10.0.0.2' })));
  const node = read(await protocol.handle(request('POST', '/api/nodes', { body: { account: laptop.key, kinds: ['tiny-web'] }, address: '10.0.0.2' })));
  protocol.ledger.earn(laptop.id, 5);
  const second = read((await signIn(protocol, 'second', { key: laptop.key })).claimed);
  assert.equal(second.id, first.id, 'one GitHub user, one account');
  assert.equal(second.earned, 5, "the laptop's credits came along");
  assert.equal(protocol.ledger.get(laptop.id).id, first.id, 'the plain account is now part of the signed-in one');
  assert.deepEqual(Object.keys(protocol.ledger.accounts.get(laptop.id)).sort(), ['createdAt', 'id', 'mergedInto'], 'only a note of where it went is left');
  assert.equal((await me(protocol, laptop.key)).id, first.id, "the laptop's old key still works, for the merged account");
  assert.equal(protocol.swarm.workers.get(node.nodeId).accountId, first.id, 'its node now earns for the merged account');
  assert.equal((await me(protocol, first.key)).earned, 5, 'both keys open the same account');

  // Signing in as someone else from a browser already linked makes a new account rather than taking that one over.
  const other = read((await signIn(protocol, 'other', { key: first.key })).claimed);
  assert.notEqual(other.id, first.id);
  assert.equal((await me(protocol, first.key)).github, 'paddy');
});

test('the front page shows a lender by their GitHub username, and never a node label', async () => {
  const protocol = coordinator(fakeGitHub({ abc: { id: 1, login: 'lynks' } }));
  const signedIn = read((await signIn(protocol, 'abc')).claimed);
  const typed = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: '@lynks' }, address: '10.0.0.2' })));
  assert.equal(typed.name, 'lynks', 'only a proved username may start with "@"');
  for (const [key, label, address] of [
    [signedIn.key, 'Paddys-MacBook-Pro', '10.0.0.3'],
    [typed.key, 'browser tab', '10.0.0.4'],
    [undefined, 'my secret hostname', '10.0.0.5'],
  ]) {
    await protocol.handle(request('POST', '/api/nodes', { body: { account: key, label, kinds: ['tiny-web'] }, address }));
  }
  const names = read(await protocol.handle(request('GET', '/api/live'))).machines.map((machine) => machine.name).sort();
  assert.deepEqual(names, ['@lynks', 'a lender', 'lynks']);

  await protocol.handle(request('POST', '/api/accounts/me', { body: { github: null }, headers: { 'x-account-key': signedIn.key } }));
  assert.equal((await me(protocol, signedIn.key)).github, null, 'the GitHub name can be taken off');
  const after = read(await protocol.handle(request('GET', '/api/live'))).machines.map((machine) => machine.name);
  assert.ok(!after.includes('@lynks'));
});

test('sign-in only returns to the swarm’s own pages, and only the tab that started it can finish it', async () => {
  const protocol = coordinator(fakeGitHub({ abc: { id: 1, login: 'lynks' } }));
  for (const page of ['https://evil.example/steal', 'javascript:alert(1)', 'not a url', 'https://honestweights.github.io.evil.example/']) {
    const started = await protocol.handle(request('POST', '/api/auth/github', { body: { return: page, nonce: 'n'.repeat(32) } }));
    assert.equal(started.status, 400, page);
  }
  const short = await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce: 'short' } }));
  assert.equal(short.status, 400);
  // The coordinator's own pages may be returned to.
  const own = await protocol.handle(request('POST', '/api/auth/github', { body: { return: `${ORIGIN}/donate`, nonce: 'n'.repeat(32) } }));
  assert.equal(own.status, 200);

  // A ticket without the nonce that started it is worth nothing.
  const { ticket } = await signIn(protocol, 'abc');
  const stolen = await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce: 'x'.repeat(32) } }));
  assert.equal(stolen.status, 401);

  // A state that was changed, or not made here, is turned away.
  const started = new URL(read(await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce: 'n'.repeat(32) } }))).url);
  const [body, mac] = started.searchParams.get('state').split('.');
  const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url')), r: 'https://evil.example/' })).toString('base64url');
  for (const state of [`${altered}.${mac}`, 'nonsense', '']) {
    const back = await protocol.handle(request('GET', `/api/auth/github/callback?code=abc&state=${encodeURIComponent(state)}`));
    assert.equal(back.status, 400);
    assert.equal(back.headers.location, undefined);
  }
});

test('a sign-in someone else started cannot be finished on GitHub by another person to take their name', async () => {
  // Mallory starts a sign-in from her own lending account, and gets Victor,
  // who allowed the app before (so GitHub skips its page), to open the link.
  const protocol = coordinator(fakeGitHub({ victor: { id: 42, login: 'victor' } }));
  const mallory = read(await protocol.handle(request('POST', '/api/accounts', { body: { name: 'mallory' } })));
  const started = new URL(read(await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce: 'm'.repeat(32) }, headers: { 'x-account-key': mallory.key } }))).url);
  const back = await protocol.handle(request('GET', `/api/auth/github/callback?code=victor&state=${encodeURIComponent(started.searchParams.get('state'))}`, { address: '10.0.0.9' }));
  assert.equal(back.status, 302);
  // Nothing was linked: Mallory's account is still plain, and nobody is @victor.
  assert.equal((await me(protocol, mallory.key)).github, null);
  assert.equal(protocol.ledger.findGitHub(42), null);
  // The ticket landed in Victor's browser, which does not hold Mallory's nonce.
  const ticket = new URLSearchParams(new URL(back.headers.location).hash.slice(1)).get('signin');
  const claimed = await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce: 'v'.repeat(32) } }));
  assert.equal(claimed.status, 401);
  assert.equal(protocol.ledger.findGitHub(42), null);
});

test('a cancelled or failed sign-in goes back to the page saying so, and changes nothing', async () => {
  for (const [github, query, reason] of [
    [fakeGitHub(), 'error=access_denied', 'cancelled'],
    [fakeGitHub({}, { down: true }), 'code=abc', 'github'],
    [fakeGitHub({}), 'code=unknown', 'github'],
  ]) {
    const protocol = coordinator(github);
    const started = new URL(read(await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce: 'n'.repeat(32) } }))).url);
    const back = await protocol.handle(request('GET', `/api/auth/github/callback?${query}&state=${encodeURIComponent(started.searchParams.get('state'))}`));
    assert.equal(back.status, 302);
    assert.equal(new URL(back.headers.location).hash, `#signin-error=${reason}`);
    assert.equal(protocol.ledger.accounts.size, 0);
  }
});

test('links and tickets expire', async () => {
  let now = 1_000_000;
  const github = fakeGitHub({ abc: { id: 1, login: 'lynks' } });
  const ledger = new Ledger();
  const auth = createGitHubAuth({ ...GITHUB, ledger, fetch: github.fetch, now: () => now });
  const callback = `${ORIGIN}/api/auth/github/callback`;
  const nonce = 'n'.repeat(32);
  const stateOf = () => new URL(auth.start({ returnTo: `${ORIGIN}/donate`, nonce, callback, ownOrigin: ORIGIN })).searchParams.get('state');

  const late = stateOf();
  now += 11 * 60_000;
  await assert.rejects(auth.callback({ code: 'abc', state: late, callback }), { status: 400 });

  const next = await auth.callback({ code: 'abc', state: stateOf(), callback });
  const ticket = new URLSearchParams(new URL(next.location).hash.slice(1)).get('signin');
  now += 61_000;
  assert.throws(() => auth.claim({ ticket, nonce }), { status: 401 });
});

test('an account kept only for its GitHub link is saved, and a browser may hold only so many keys', () => {
  const saved = [];
  const ledger = new Ledger({ store: { loadAccounts: () => [], loadTreasury: () => null, saveAccounts: (accounts) => saved.push(accounts), saveTreasury() {} } });
  const { account } = ledger.signInWithGitHub({ id: 5, login: 'someone' });
  ledger.create(); // never earns anything: not worth keeping
  ledger.flush();
  assert.deepEqual(saved.at(-1).map((each) => each.id), [account.id]);

  const keys = Array.from({ length: 11 }, () => ledger.addKey(account));
  assert.throws(() => ledger.auth(keys[0]), { status: 401 }, 'the oldest key stops working');
  assert.equal(ledger.auth(keys.at(-1)), account);
});

test('a sign-in asked for under another address than the coordinator’s own is refused when it comes back', async () => {
  // The Node coordinator knows its address from the Host header, which a
  // client sets. Someone asks for a sign-in under their own site's name...
  const protocol = coordinator(fakeGitHub({ victim: { id: 42, login: 'victim' } }), { returnOrigins: ['https://honestweights.github.io', 'http://evil.example'] });
  const forged = { ...request('POST', '/api/auth/github', { body: { return: 'http://evil.example/grab', nonce: 'a'.repeat(32) } }), url: new URL('http://evil.example/api/auth/github') };
  const started = await protocol.handle(forged);
  const state = new URL(read(started).url).searchParams.get('state');
  // ...and a victim who allowed the app before is sent through GitHub to the real callback with it.
  const back = await protocol.handle(request('GET', `/api/auth/github/callback?code=victim&state=${encodeURIComponent(state)}`));
  assert.equal(back.status, 400);
  assert.equal(back.headers.location, undefined, 'no ticket goes anywhere');
  assert.equal(protocol.ledger.findGitHub(42), null);
});

test('each sign-in link and each ticket works once', async () => {
  const protocol = coordinator(fakeGitHub({ abc: { id: 1, login: 'lynks' } }));
  const nonce = 'n'.repeat(32);
  const started = new URL(read(await protocol.handle(request('POST', '/api/auth/github', { body: { return: PAGE, nonce } }))).url);
  const callback = `/api/auth/github/callback?code=abc&state=${encodeURIComponent(started.searchParams.get('state'))}`;
  const back = await protocol.handle(request('GET', callback));
  assert.equal(back.status, 302);
  assert.equal((await protocol.handle(request('GET', callback))).status, 400, 'the same link again');

  const ticket = new URLSearchParams(new URL(back.headers.location).hash.slice(1)).get('signin');
  // A wrong nonce does not use the ticket up.
  assert.equal((await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce: 'x'.repeat(32) } }))).status, 401);
  assert.equal((await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce } }))).status, 200);
  assert.equal((await protocol.handle(request('POST', '/api/auth/claim', { body: { ticket, nonce } }))).status, 401, 'the same ticket again');
  assert.equal(protocol.ledger.findGitHub(1).keys.length, 1, 'one key handed out');
});

test('an account merged at sign-in still gets what was on its way to it, and its other browsers carry on', async () => {
  const github = fakeGitHub({ first: { id: 7, login: 'paddy' }, second: { id: 7, login: 'paddy' } });
  const protocol = coordinator(github);
  const signedIn = read((await signIn(protocol, 'first')).claimed);
  const laptop = read(await protocol.handle(request('POST', '/api/accounts', { body: {}, address: '10.0.0.2' })));
  protocol.ledger.earn(laptop.id, 30);
  await signIn(protocol, 'second', { key: laptop.key });

  // Credits and refunds addressed to the old id, from nodes, jobs or questions in flight, arrive.
  protocol.ledger.earn(laptop.id, 4);
  protocol.ledger.refund(laptop.id, 8, 0);
  const merged = await me(protocol, signedIn.key);
  assert.equal(merged.earned, 34);
  assert.equal(merged.spent, -8);
  // Another browser that lent as the laptop's account keeps its key.
  assert.equal((await me(protocol, laptop.key)).id, signedIn.id);
  // Nobody signs in as the forwarding note.
  assert.equal(protocol.ledger.top().length, 1);
});

test('account and sign-in routes answer a body that is not an object with 400', async () => {
  const protocol = coordinator(fakeGitHub());
  for (const path of ['/api/accounts', '/api/auth/github', '/api/auth/claim']) {
    for (const body of [null, [], 'text', 5]) {
      const answer = await protocol.handle(request('POST', path, { body }));
      assert.equal(answer.status, 400, `${path} with ${JSON.stringify(body)}`);
    }
  }
});

test('a typed name cannot pass for a GitHub username proved by signing in', () => {
  const ledger = new Ledger();
  for (const name of ['@torvalds', '@ @torvalds', '  @@torvalds', '​@torvalds', '＠torvalds', '‮@torvalds', '⁠@torvalds', '@​torvalds']) {
    const shown = displayName(ledger.create({ name }).account);
    assert.ok(!shown.startsWith('@') && !shown.startsWith('＠'), `${JSON.stringify(name)} showed as ${JSON.stringify(shown)}`);
    assert.ok(!/[​‮⁠]/.test(shown));
  }
  assert.equal(displayName(ledger.create({ name: 'Ada Lovelace' }).account), 'Ada Lovelace');
});
