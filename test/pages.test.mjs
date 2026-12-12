// What the pages decide without a browser: how often they ask the
// coordinator, which devices the lending page holds back, and how it words
// what went wrong. The pages themselves are tried by hand in a browser.
// Run with: node --test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ACCOUNT_EVERY_MS, BOARD_EVERY_MS, JOBS_EVERY_MS, pollWhileVisible, stillRunning } from '../public/polling.js';
import { LEND_PAGE, lendGate, sendLink, shortReason } from '../public/lend-page.js';

const HOUR = 3_600_000;
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Timers that fire only when the test moves the clock on.
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const waiting = new Map();
  return {
    setTimeout(fn, ms) {
      waiting.set(nextId, { at: now + ms, fn });
      return nextId++;
    },
    clearTimeout: (id) => waiting.delete(id),
    get timers() {
      return waiting.size;
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...waiting].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        waiting.delete(due[0]);
        now = due[1].at;
        due[1].fn();
        await settle();
      }
      now = end;
    },
  };
}

// As much of a document as the polling needs: in view or not, and saying when that changes.
function fakePage(hidden = false) {
  const listeners = new Set();
  return {
    hidden,
    listeners,
    addEventListener: (type, fn) => type === 'visibilitychange' && listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
    async show(visible) {
      this.hidden = !visible;
      for (const fn of listeners) fn();
      await settle();
    },
  };
}

test('a page in view asks at its own pace, and a hidden page asks nothing', async () => {
  for (const [everyMs, perHour] of [[BOARD_EVERY_MS, 120], [ACCOUNT_EVERY_MS, 60], [JOBS_EVERY_MS, 720]]) {
    const timers = fakeClock();
    const page = fakePage();
    let asked = 0;
    pollWhileVisible({ run: () => void asked++, everyMs, page, timers }).start();
    await timers.advance(HOUR);
    assert.equal(asked, perHour, `${everyMs} ms between requests`);

    await page.show(false);
    assert.equal(timers.timers, 0, 'a hidden page keeps no timer');
    await timers.advance(HOUR);
    assert.equal(asked, perHour, 'and asks nothing, however long it stays hidden');

    await page.show(true);
    assert.equal(asked, perHour + 1, 'back in view, it asks straight away');
    await timers.advance(everyMs);
    assert.equal(asked, perHour + 2, 'and then carries on at its pace');
  }
});

test('a page opened in a background tab asks nothing until it is looked at', async () => {
  const timers = fakeClock();
  const page = fakePage(true);
  let asked = 0;
  pollWhileVisible({ run: () => void asked++, everyMs: BOARD_EVERY_MS, page, timers }).start({ now: true });
  await timers.advance(HOUR);
  assert.equal(asked, 0);
  await page.show(true);
  assert.equal(asked, 1);
});

test('the job page asks only while one of the visitor’s jobs is running', async () => {
  const timers = fakeClock();
  const page = fakePage();
  const calls = [];
  let jobs = [{ status: 'complete' }, { status: 'failed' }];
  const following = pollWhileVisible({
    run: () => void calls.push('jobs'),
    everyMs: JOBS_EVERY_MS,
    wanted: () => stillRunning(jobs),
    onReturn: () => void calls.push('whole page'),
    page,
    timers,
  });
  following.start();
  await timers.advance(HOUR);
  assert.deepEqual(calls, [], 'nothing is running, so nothing is asked');

  // A job is queued: the page says so, and the asking begins.
  jobs = [{ status: 'running' }, ...jobs];
  following.check();
  await timers.advance(JOBS_EVERY_MS * 3);
  assert.deepEqual(calls, ['jobs', 'jobs', 'jobs']);

  // Hidden while the job runs: nothing. Back in view: the whole page, once, then the job again.
  await page.show(false);
  await timers.advance(HOUR);
  assert.equal(calls.length, 3);
  await page.show(true);
  assert.deepEqual(calls.slice(3), ['whole page']);
  await timers.advance(JOBS_EVERY_MS);
  assert.deepEqual(calls.slice(3), ['whole page', 'jobs']);

  // The job finishes: the asking stops by itself.
  jobs = [{ status: 'complete' }];
  following.check();
  assert.equal(timers.timers, 0);
  await timers.advance(HOUR);
  assert.equal(calls.length, 5);

  // Coming back into view still reads the page once, with no job running.
  await page.show(false);
  await page.show(true);
  assert.deepEqual(calls.slice(5), ['whole page']);
  assert.equal(timers.timers, 0);
});

test('a coordinator that is slow or failing is never asked twice at once', async () => {
  const timers = fakeClock();
  const page = fakePage();
  let asked = 0;
  let answer;
  const poll = pollWhileVisible({
    run: () => {
      asked++;
      return new Promise((resolve, reject) => (answer = { resolve, reject }));
    },
    everyMs: BOARD_EVERY_MS,
    page,
    timers,
  });
  poll.start({ now: true });
  assert.equal(asked, 1);
  // No answer yet. Time passing, and the tab being hidden and shown, ask nothing more.
  await timers.advance(HOUR);
  await page.show(false);
  await page.show(true);
  assert.equal(asked, 1);
  // The request fails. The next one waits its turn like any other.
  answer.reject(new Error('no answer'));
  await settle();
  assert.equal(asked, 1);
  await timers.advance(BOARD_EVERY_MS);
  assert.equal(asked, 2);

  poll.stop();
  answer.resolve();
  await settle();
  await timers.advance(HOUR);
  assert.equal(asked, 2, 'stopped: nothing more is asked');
  assert.equal(page.listeners.size, 0);
});

// ---- the lending page on a phone ---------------------------------------------

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/142.0 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/18.7 Mobile/15E148 Safari/604.1';
const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.7 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/142.0 Mobile Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142.0 Safari/537.36';

test('an iPhone is not offered lending, another phone is advised, and a computer is left alone', () => {
  assert.equal(lendGate({ userAgent: IPHONE }), 'iphone');
  assert.equal(lendGate({ userAgent: IPHONE_CHROME }), 'iphone', 'every browser on an iPhone runs on the same engine');
  assert.equal(lendGate({ userAgent: IPHONE, tryAnyway: true }), 'phone', 'a tester may try, and is still advised');
  assert.equal(lendGate({ userAgent: ANDROID }), 'phone');
  assert.equal(lendGate({ userAgent: ANDROID, mobile: true }), 'phone');
  assert.equal(lendGate({ userAgent: IPAD }), 'phone', 'an iPad is let through, with the advice');
  assert.equal(lendGate({ userAgent: IPAD_AS_MAC }), '', 'an iPad presenting itself as a Mac, or a Mac');
  assert.equal(lendGate({ userAgent: WINDOWS, mobile: false }), '');
  assert.equal(lendGate({ userAgent: ANDROID, mobile: false }), '', 'the browser’s own answer is taken over the guess: an Android tablet in desktop mode');
  assert.equal(lendGate(), '');
});

test('the lending page’s head marks a phone the same way its script decides', () => {
  // The first script in the page runs before anything is drawn. It cannot
  // import the shared detection, so this holds the two to the same answers.
  const html = readFileSync(new URL('../public/donate.html', import.meta.url), 'utf8');
  const head = html.slice(html.indexOf('<script>') + '<script>'.length, html.indexOf('</script>'));
  const marked = ({ userAgent, mobile, search = '' }) => {
    const classes = new Set();
    vm.runInNewContext(head, {
      document: { documentElement: { classList: { add: (name) => classes.add(name) }, dataset: {} } },
      navigator: { userAgent, ...(mobile === undefined ? {} : { userAgentData: { mobile } }) },
      location: { search },
      localStorage: { getItem: () => null },
      URLSearchParams,
    });
    classes.delete('js');
    return [...classes].join(' ');
  };
  for (const userAgent of [IPHONE, IPHONE_CHROME, IPAD, IPAD_AS_MAC, ANDROID, WINDOWS]) {
    for (const mobile of [undefined, true, false]) {
      for (const search of ['', '?try=1', '?llm=0&try', '?trying=1']) {
        const tryAnyway = new URLSearchParams(search).has('try');
        assert.equal(marked({ userAgent, mobile, search }), lendGate({ userAgent, mobile, tryAnyway }), `${userAgent} ${mobile} ${search}`);
      }
    }
  }
});

test('the page’s address goes to the share sheet, is copied where there is none, and is shown if neither works', async () => {
  const named = (name) => Object.assign(new Error(name), { name });
  const shared = [];
  const copied = [];
  const share = async (data) => void shared.push(data);
  const copy = async (text) => void copied.push(text);

  assert.equal(await sendLink({ title: 'Lend this computer', share, copy }), '', 'the share sheet says what happened itself');
  assert.deepEqual(shared, [{ title: 'Lend this computer', url: LEND_PAGE }]);
  assert.deepEqual(copied, []);

  // Closing the sheet is a choice, not a failure: nothing is copied behind the person's back.
  assert.equal(await sendLink({ title: 't', share: () => Promise.reject(named('AbortError')), copy }), '');
  assert.deepEqual(copied, []);

  // A share sheet that refuses, or a browser with none, copies the address.
  assert.match(await sendLink({ title: 't', share: () => Promise.reject(named('NotAllowedError')), copy }), /^Link copied\./);
  assert.match(await sendLink({ title: 't', copy }), /^Link copied\./);
  assert.deepEqual(copied, [LEND_PAGE, LEND_PAGE]);

  // Neither: the address is shown, to copy by hand.
  assert.equal(await sendLink({ title: 't', copy: () => Promise.reject(named('NotAllowedError')) }), `Open this address on a computer: ${LEND_PAGE}`);
  assert.equal(await sendLink({ title: 't' }), `Open this address on a computer: ${LEND_PAGE}`);
  assert.equal(LEND_PAGE, 'https://honestweights.github.io/honest-weights/donate.html');
});

test('a long error from the model runtime is cut to one short line for the status', () => {
  assert.equal(shortReason('Device is lost.'), 'Device is lost');
  assert.equal(shortReason('\n  failed to compile shader \n at line 3\n at line 4'), 'failed to compile shader');
  assert.equal(shortReason(''), 'no reason was given');
  assert.equal(shortReason(undefined), 'no reason was given');
  const long = shortReason('x'.repeat(500));
  assert.equal(long.length, 140);
  assert.ok(long.endsWith('…'));
});

// ---- the coordinator's settings ------------------------------------------------

test('a page asks for the coordinator’s settings once, however many of its scripts want them', async (t) => {
  // site.js is written for a page. This is as much of one as it touches.
  const before = { document: globalThis.document, location: globalThis.location, getComputedStyle: globalThis.getComputedStyle, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, before));
  const notice = { hidden: true };
  let asked = 0;
  let reachable = false;
  Object.assign(globalThis, {
    document: {
      title: 'Lend this computer',
      documentElement: { dataset: {} },
      body: { dataset: { needs: 'swarm' } },
      querySelector: () => null,
      getElementById: (id) => (id === 'no-swarm' ? notice : null),
    },
    location: { search: '', href: 'http://localhost:8787/donate' },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    fetch: async (url) => {
      asked++;
      assert.equal(url, 'http://localhost:8787/api/config');
      if (!reachable) throw new TypeError('Failed to fetch');
      return { ok: true, json: async () => ({ model: 'small', asked }) };
    },
  });
  const { swarmConfig } = await import('../public/site.js');

  // With no coordinator behind the page, the page says so. Its other scripts
  // share that one failure instead of each asking in turn.
  await settle();
  assert.equal(asked, 1);
  assert.equal(notice.hidden, false);
  await assert.rejects(swarmConfig(), /Failed to fetch/);
  await assert.rejects(swarmConfig(), /Failed to fetch/);
  assert.equal(asked, 1);

  // Asking afresh, as a button press does after a failure, tries again.
  // Once the coordinator answers, every script shares the one answer.
  reachable = true;
  const [first, second] = await Promise.all([swarmConfig({ fresh: true }), swarmConfig()]);
  assert.equal(asked, 2);
  assert.equal(first, second);
  assert.equal((await swarmConfig()).asked, 2);
  assert.equal(asked, 2);

  // A page that shows moving figures can ask afresh too, and the others then share that.
  assert.equal((await swarmConfig({ fresh: true })).asked, 3);
  assert.equal((await swarmConfig()).asked, 3);
  assert.equal(asked, 3);
});
